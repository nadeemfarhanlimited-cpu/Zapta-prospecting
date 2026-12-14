-- Extraction Center: per-run duplicate handling, a per-record decision feed, and phone numbers on the suppression / DNC list.

-- skip = records already in the database are left out of the run; keep = they are added to the run's results
-- (never paid for again). Records on the suppression / DNC list are always left out and never paid for.
alter table public.extraction_runs add column if not exists duplicates text not null default 'skip';
alter table public.extraction_runs drop constraint if exists extraction_runs_duplicates_check;
alter table public.extraction_runs add constraint extraction_runs_duplicates_check check (duplicates in ('skip','keep'));
-- with "keep": leave out duplicates that were already used in a campaign (usage_status = 'Used')
alter table public.extraction_runs add column if not exists skip_used boolean not null default true;

-- What happened to each record a run looked at (the live feed). Older events are trimmed when a run ends.
create table if not exists public.extraction_run_events (
  id        bigserial primary key,
  run_id    uuid not null references public.extraction_runs(id) on delete cascade,
  at        timestamptz not null default now(),
  outcome   text not null,   -- saved | duplicate_skipped | duplicate_kept | outside_icp | suppressed | merged | email_found | email_not_found
  name      text,
  title     text,
  company   text,
  email     text,
  reason    text,
  contact_id uuid
);
create index if not exists extraction_run_events_run_idx on public.extraction_run_events(run_id, id desc);

alter table public.extraction_run_events enable row level security;
drop policy if exists read_authenticated on public.extraction_run_events;
create policy read_authenticated on public.extraction_run_events for select to authenticated using (true);

-- Do-not-contact phone numbers (digits only, as stored by normPhone)
alter table public.suppression_list drop constraint if exists suppression_list_type_check;
alter table public.suppression_list add constraint suppression_list_type_check check (type in ('email','domain','company','linkedin','phone'));
