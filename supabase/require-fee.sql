-- Run once in Supabase -> SQL Editor (safe to run again). Needs the payments table.
-- Applications can only move to Under Review or Approved once the fee is paid.
create or replace function public.require_application_fee() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status and new.status in ('Under Review','Approved')
     and not exists (select 1 from public.payments where application_id = new.id and purpose = 'application' and status = 'success') then
    raise exception 'The application fee has not been paid.';
  end if;
  return new;
end $$;
drop trigger if exists trg_require_fee on public.applications;
create trigger trg_require_fee before update on public.applications
  for each row execute function public.require_application_fee();
