-- Run once in Supabase > SQL Editor if the database was already set up under the old name.
-- New reference and registration numbers start with TNNP; existing ones stay valid.
create or replace function public.set_reference_number() returns trigger
language plpgsql as $$
begin
  if new.reference_number is null then
    new.reference_number := 'TNNP-' || to_char(now(), 'YYYY') || '-' ||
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
  return 'TNNP' || p_year::text || lpad(n::text, 4, '0');
end $$;

update public.site_settings
set value = replace(replace(value, 'Bingwa Institute of Professional Studies', 'The Nakuru National Polytechnic'), 'BIPS', 'TNNP')
where value like '%Bingwa%' or value like '%BIPS%';
update public.announcements
set title = replace(replace(title, 'Bingwa Institute of Professional Studies', 'The Nakuru National Polytechnic'), 'BIPS', 'TNNP'),
    body  = replace(replace(body,  'Bingwa Institute of Professional Studies', 'The Nakuru National Polytechnic'), 'BIPS', 'TNNP');
