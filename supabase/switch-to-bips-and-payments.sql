-- Run once in your existing Supabase project: restores BIPS numbering and adds payments.
create or replace function public.set_reference_number() returns trigger
language plpgsql as $$
begin
  if new.reference_number is null then
    new.reference_number := 'BIPS-' || to_char(now(), 'YYYY') || '-' ||
                            lpad(nextval('public.application_seq')::text, 5, '0');
  end if;
  return new;
end $$;

create or replace function public.next_reg_no(p_year int) returns text
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  insert into public.reg_counters (year, last_no) values (p_year, 1)
  on conflict (year) do update set last_no = public.reg_counters.last_no + 1
  returning last_no into n;
  return 'BIPS' || p_year::text || lpad(n::text, 4, '0');
end $$;

-- Payments (Paystack). Run once in Supabase -> SQL Editor (safe to run again).
create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  purpose text not null check (purpose in ('application','tuition')),
  method text not null check (method in ('mpesa','card','bank')),
  amount int not null check (amount > 0),          -- whole Kenya shillings
  status text not null default 'pending' check (status in ('pending','success','failed','review')),
  application_id uuid references public.applications(id) on delete set null,
  student_id uuid references public.students(id) on delete set null,
  payer_name text,
  email text,
  phone text,
  channel text,
  message text,
  paid_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists payments_app_idx on public.payments (application_id, purpose, status);
alter table public.payments enable row level security;
drop policy if exists "payments_admin_read" on public.payments;
create policy "payments_admin_read" on public.payments for select to authenticated using (public.is_admin());
revoke insert, update, delete on public.payments from anon, authenticated;
