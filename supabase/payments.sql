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
