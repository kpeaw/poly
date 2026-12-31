/* BIPS payment form (M-Pesa STK push, card, bank transfer) */
(() => {
  const call = async (path, body) => {
    const r = await fetch(path, body ? { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { credentials: "same-origin" });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || "Something went wrong. Try again.");
    return d;
  };
  const kes = (n) => "KES " + Number(n).toLocaleString("en-KE");
  const alertIn = (el, cls, text) => { el.innerHTML = `<div class="alert ${cls}">${esc(text)}</div>`; };

  // Polls until the payment succeeds, fails, or about 3 minutes pass.
  async function watch(reference, msg, onDone) {
    for (let i = 0; i < 40; i++) {
      await new Promise((ok) => setTimeout(ok, 5000));
      let d; try { d = await call("/api/pay/verify?reference=" + encodeURIComponent(reference)); } catch { continue; }
      if (d.status === "success") { alertIn(msg, "alert-ok", `Payment of ${kes(d.amount)} received. Receipt: ${d.reference}`); if (onDone) onDone(d); return "success"; }
      if (d.status === "failed") { alertIn(msg, "alert-err", "Payment failed" + (d.message ? ": " + d.message : ".")); return "failed"; }
      if (d.status === "review") { alertIn(msg, "alert-err", "Your payment needs a manual check. Contact the office with reference " + d.reference); return "review"; }
    }
    alertIn(msg, "alert-err", "Not confirmed yet. If money left your account, do not pay again. Check back shortly or contact the office with reference " + reference);
    return "pending";
  }

  // opts: { url, extra, amount (fixed) | max (student chooses), onDone }
  function form(el, opts) {
    const editable = opts.amount == null;
    el.innerHTML = `<div data-msg></div><form novalidate>
      <div class="fld"><label>Pay with</label><select name="method">
        <option value="mpesa">M-Pesa (prompt on your phone)</option><option value="card">Visa / Mastercard</option><option value="bank">Bank transfer (PesaLink)</option></select></div>
      <div class="fld" data-phone><label>M-Pesa phone number</label><input type="tel" name="phone" placeholder="07XX XXX XXX" maxlength="15"></div>
      ${editable ? `<div class="fld"><label>Amount (KES) <span class="hint">you can pay in instalments</span></label><input type="number" name="amount" min="1" max="${opts.max}" step="1" value="${opts.max}"></div>` : ""}
      <button class="btn btn-gold" style="width:100%">${editable ? "Pay now" : "Pay " + kes(opts.amount)}</button></form>`;
    const f = $("form", el), msg = $("[data-msg]", el), btn = $("button", el);
    f.method.onchange = () => { $("[data-phone]", el).style.display = f.method.value === "mpesa" ? "" : "none"; };
    f.onsubmit = async (e) => {
      e.preventDefault(); btn.disabled = true; msg.innerHTML = "";
      try {
        const body = { ...(opts.extra || {}), method: f.method.value, phone: f.phone.value };
        if (editable) body.amount = Number(f.amount.value);
        const d = await call(opts.url, body);
        if (d.redirect) { location.href = d.redirect; return; }
        alertIn(msg, "alert-info", d.message + " Waiting for confirmation…");
        if ((await watch(d.reference, msg, opts.onDone)) === "success") { f.style.display = "none"; return; }
      } catch (err) { alertIn(msg, "alert-err", err.message); }
      btn.disabled = false;
    };
  }
  window.Pay = { form, watch, call, kes };
})();
