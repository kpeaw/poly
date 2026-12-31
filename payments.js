// Paystack payments: application fee + course fees (M-Pesa STK push, card, PesaLink bank transfer).
// The browser never decides that something is paid: every payment is confirmed with Paystack here.
module.exports = (c) => {
  const { sbRest, first, json, readToken, crypto, env, esc } = c;
  const SECRET = () => env("PAYSTACK_SECRET_KEY");
  const APP_FEE = () => Math.max(1, parseInt(env("APPLICATION_FEE", "800"), 10) || 800);
  const STK_WINDOW = 180_000;               // Paystack gives the customer 180s to answer the prompt
  const MIN_TUITION = 100;

  async function paystack(path, body) {
    const r = await fetch("https://api.paystack.co" + path, {
      method: body ? "POST" : "GET",
      headers: { Authorization: "Bearer " + SECRET(), "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    return r.json().catch(() => ({ status: false, message: "Payment provider error (" + r.status + ")" }));
  }

  const kePhone = (v) => {
    const m = String(v || "").replace(/[\s-]/g, "").match(/^(?:\+?254|0)?([17]\d{8})$/);
    return m ? "+254" + m[1] : null;
  };
  const patch = (q, body) => sbRest("payments?" + q, { method: "PATCH", body: JSON.stringify(body), headers: { Prefer: "return=representation" } });

  // Ask Paystack what really happened and record it. Safe to call any number of times.
  async function settle(reference) {
    const p = first(await sbRest(`payments?select=*&reference=eq.${encodeURIComponent(reference)}`));
    if (!p || p.status === "success") return p;
    const r = await paystack("/transaction/verify/" + encodeURIComponent(reference));
    const d = r && r.data;
    if (!r.status || !d) return p;
    if (d.status === "success") {
      const ok = d.currency === "KES" && Number(d.amount) >= p.amount * 100;
      const rows = await patch(`id=eq.${p.id}&status=neq.success`, {
        status: ok ? "success" : "review", channel: d.channel || null, paid_at: d.paid_at || new Date().toISOString(),
        message: ok ? null : `Paystack reported ${d.currency} ${Number(d.amount) / 100}`,
      });
      if (ok && rows && rows.length) await receipt(rows[0]).catch((e) => console.warn("receipt email:", e.message));
      return rows && rows[0] ? rows[0] : { ...p, status: "success" };
    }
    if (d.status === "failed" || d.status === "reversed") {
      const rows = await patch(`id=eq.${p.id}&status=eq.pending`, { status: "failed", message: d.gateway_response || d.status });
      return rows && rows[0] ? rows[0] : p;
    }
    return p;                                // still waiting
  }

  async function receipt(p) {
    if (!p.email) return;
    const s = await c.getSettings();
    const what = p.purpose === "application" ? "Application fee" : "Course fees";
    let note = "";
    if (p.purpose === "application" && p.application_id) {
      const a = first(await sbRest(`applications?select=reference_number,course_name&id=eq.${p.application_id}`));
      if (a) note = `<p>Your application for <b>${esc(a.course_name)}</b> is now submitted. Application reference: <b>${esc(a.reference_number)}</b></p>`;
    }
    const html = c.layout("Payment received",
      `<p>Dear ${esc(p.payer_name || "applicant")},</p><p>We have received your payment.</p>
       <p>${what}: <b>KES ${p.amount.toLocaleString("en-KE")}</b><br>Receipt reference: <b>${esc(p.reference)}</b></p>${note}`, s);
    await c.sendMail(p.email, `BIPS payment received – ${p.reference}`, html, s.email);
  }

  // Start one payment. owner = { application_id, student_id?, email, name }
  async function start(req, res, owner, purpose, amount, body) {
    const method = String(body.method || "");
    if (!["mpesa", "card", "bank"].includes(method)) return json(res, 400, { error: "Choose a payment method." });
    const phone = method === "mpesa" ? kePhone(body.phone) : null;
    if (method === "mpesa" && !phone) return json(res, 400, { error: "Enter a valid Safaricom number, e.g. 0712345678." });

    // re-check anything still open, so nobody is charged twice for the same thing
    const open = (await sbRest(`payments?select=*&application_id=eq.${owner.application_id}&purpose=eq.${purpose}&status=eq.pending&order=created_at.desc&limit=3`)) || [];
    for (const o of open) {
      const now = await settle(o.reference);
      if (now.status === "success") return json(res, 409, { error: "Your earlier payment has just been confirmed. Refresh this page.", paid: true });
      if (now.status === "pending" && now.method === "mpesa" && Date.now() - Date.parse(now.created_at) < STK_WINDOW)
        return json(res, 409, { error: "An M-Pesa prompt is already waiting on the phone. Complete it, or try again in 3 minutes." });
    }

    const reference = `${purpose === "application" ? "APP" : "FEE"}-${crypto.randomBytes(10).toString("hex")}`;
    await sbRest("payments", { method: "POST", headers: { Prefer: "return=minimal" }, body: JSON.stringify({
      reference, purpose, method, amount, phone, application_id: owner.application_id, student_id: owner.student_id || null,
      email: owner.email, payer_name: owner.name,
    }) });
    const base = { email: owner.email, amount: amount * 100, currency: "KES", reference, metadata: { purpose, application_id: owner.application_id } };
    const r = method === "mpesa"
      ? await paystack("/charge", { ...base, mobile_money: { phone, provider: "mpesa" } })
      : await paystack("/transaction/initialize", { ...base, channels: [method === "card" ? "card" : "bank_transfer"], callback_url: c.siteUrl(req) + "/pay.html" });
    if (!r.status || (r.data && r.data.status === "failed")) {
      const why = (r.data && (r.data.message || r.data.gateway_response)) || r.message || "Payment could not be started.";
      await patch(`reference=eq.${reference}`, { status: "failed", message: why });
      return json(res, 502, { error: why });
    }
    if (method === "mpesa") return json(res, 200, { reference, message: r.data.display_text || "Enter your M-Pesa PIN on your phone." });
    return json(res, 200, { reference, redirect: r.data.authorization_url });
  }

  async function applicationFor(body) {
    const ref = String(body.reference_number || "").trim().toUpperCase();
    const email = String(body.email || "").trim().toLowerCase();
    if (!/^[A-Z0-9-]{4,40}$/.test(ref) || !/^[^\s@,()]+@[^\s@,()]+\.[^\s@,()]+$/.test(email)) return null;
    return first(await sbRest(`applications?select=id,full_name,email,reference_number,course_name,status&reference_number=eq.${encodeURIComponent(ref)}&email=eq.${encodeURIComponent(email)}`));
  }
  const appPaid = async (id) => first(await sbRest(`payments?select=reference,paid_at&application_id=eq.${id}&purpose=eq.application&status=eq.success&limit=1`));

  async function fees(ctx) {
    const { st, a } = ctx;
    const course = a.course_id ? first(await sbRest(`courses?select=fee&id=eq.${a.course_id}`)) : null;
    const fee = course && course.fee != null ? Math.round(Number(course.fee)) : null;
    const all = (await sbRest(`payments?select=reference,method,amount,status,created_at,paid_at&application_id=eq.${st.application_id}&purpose=eq.tuition&order=created_at.desc&limit=200`)) || [];
    const paid = all.filter((x) => x.status === "success").reduce((n, x) => n + x.amount, 0);
    return { course_fee: fee, paid, balance: fee == null ? null : Math.max(0, fee - paid), payments: all.filter((x) => x.status !== "failed").slice(0, 20) };
  }

  function rawBody(req, limit = 200_000) {
    return new Promise((resolve, reject) => {
      let n = 0; const chunks = [];
      req.on("data", (x) => { n += x.length; if (n > limit) { reject(new Error("too large")); req.destroy(); } else chunks.push(x); });
      req.on("end", () => resolve(Buffer.concat(chunks)));
      req.on("error", reject);
    });
  }

  async function handle(req, res, p) {
    const mine = p.startsWith("/api/pay/") || p === "/api/student/pay" || p === "/api/student/fees" || p === "/api/paystack/webhook";
    if (!mine) return false;
    if (!SECRET() || !c.SUPABASE_URL() || !c.SERVICE()) {
      console.warn("Payments off. Missing:", [!SECRET() && "PAYSTACK_SECRET_KEY", !c.SUPABASE_URL() && "SUPABASE_URL", !c.SERVICE() && "SUPABASE_SERVICE_ROLE_KEY"].filter(Boolean).join(", ")); json(res, 503, { error: "Online payments are not set up yet." }); return true; }
    const ip = (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();

    if (p === "/api/paystack/webhook" && req.method === "POST") {
      const raw = await rawBody(req);
      const sig = Buffer.from(String(req.headers["x-paystack-signature"] || ""));
      const want = Buffer.from(crypto.createHmac("sha512", SECRET()).update(raw).digest("hex"));
      if (sig.length !== want.length || !crypto.timingSafeEqual(sig, want)) { json(res, 401, { error: "Bad signature" }); return true; }
      let ev = {}; try { ev = JSON.parse(raw.toString()); } catch { /* ignore */ }
      if (ev.event === "charge.success" && ev.data && ev.data.reference) await settle(String(ev.data.reference));
      json(res, 200, { ok: true }); return true;
    }

    if (c.limited("pay:" + ip, 40)) { json(res, 429, { error: "Too many requests, wait a minute and try again." }); return true; }
    if (req.method === "POST" && req.headers.origin) {
      let same = false; try { same = new URL(req.headers.origin).host === req.headers.host; } catch { /* bad origin */ }
      if (!same) { json(res, 403, { error: "Forbidden" }); return true; }
    }

    if (p === "/api/pay/verify" && req.method === "GET") {
      const ref = new URL(req.url, "http://x").searchParams.get("reference") || "";
      const x = /^(APP|FEE)-[0-9a-f]{20}$/.test(ref) ? await settle(ref) : null;
      if (!x) json(res, 404, { error: "Payment not found." });
      else json(res, 200, { status: x.status, purpose: x.purpose, amount: x.amount, reference: x.reference, message: x.status === "failed" ? x.message : null });
      return true;
    }

    let body = {};
    if (req.method === "POST") { try { body = await c.readBody(req, 5_000); } catch (e) { json(res, 400, { error: String(e.message) }); return true; } }

    if ((p === "/api/pay/application" || p === "/api/pay/application/status") && req.method === "POST") {
      const a = await applicationFor(body);
      if (!a) { json(res, 404, { error: "No application found with that reference number and email." }); return true; }
      const paid = await appPaid(a.id);
      if (p.endsWith("/status")) json(res, 200, { paid: !!paid, fee: APP_FEE(), name: a.full_name, course: a.course_name });
      else if (paid) json(res, 409, { error: "The application fee is already paid.", paid: true });
      else await start(req, res, { application_id: a.id, email: a.email, name: a.full_name }, "application", APP_FEE(), body);
      return true;
    }

    if (p.startsWith("/api/student/")) {
      const sid = readToken(req, "student");
      const ctx = sid ? await c.studentContext(sid) : null;
      if (!ctx) { json(res, 401, { error: "Please log in." }); return true; }
      if (p === "/api/student/fees" && req.method === "GET") { json(res, 200, await fees(ctx)); return true; }
      if (p === "/api/student/pay" && req.method === "POST") {
        const f = await fees(ctx);
        const amount = Number(body.amount);
        if (f.balance == null) json(res, 400, { error: "Your course fee has not been set yet. Contact the admissions office." });
        else if (!f.balance) json(res, 400, { error: "Your fees are fully paid." });
        else if (!Number.isInteger(amount) || amount < Math.min(MIN_TUITION, f.balance) || amount > f.balance)
          json(res, 400, { error: `Enter a whole amount from KES ${Math.min(MIN_TUITION, f.balance)} to KES ${f.balance}.` });
        else await start(req, res, { application_id: ctx.st.application_id, student_id: ctx.st.id, email: ctx.a.email, name: ctx.a.full_name }, "tuition", amount, body);
        return true;
      }
    }
    json(res, 404, { error: "Not found" }); return true;
  }
  return { handle };
};
