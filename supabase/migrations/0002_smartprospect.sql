-- SmartProspect returns headcount as a range ("25 - 100"); keep both ends instead of guessing a single number.
alter table public.companies add column if not exists employee_min integer;
alter table public.companies add column if not exists employee_max integer;
