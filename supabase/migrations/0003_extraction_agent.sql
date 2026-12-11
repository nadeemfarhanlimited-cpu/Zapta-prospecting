-- Extraction Agent: one run = one ICP pulled from one recommended source, page by page, with cross-run dedupe.
create table if not exists public.extraction_runs (
  id              uuid primary key default gen_random_uuid(),
  icp_profile_id  uuid references public.icp_profiles(id) on delete set null,
  name            text not null,
  filters         jsonb not null,
  source          text not null check (source in ('smartprospect','apollo','instantly','database')),
  mode            text not null default 'free' check (mode in ('free','credits')),
  verify          boolean not null default false,   -- MillionVerifier on new emails
  growme_fill     boolean not null default false,   -- Growme API fills missing domain/phone/industry
  max_new         integer,                          -- null = extract everything that matches
  status          text not null default 'running' check (status in ('running','paused','completed','failed','cancelled')),
  cursor          jsonb not null default '{}',
  stats           jsonb not null default '{}',
  error           text,
  locked_until    timestamptz,
  created_by      uuid references public.users(id),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  finished_at     timestamptz
);
create index if not exists extraction_runs_status_idx on public.extraction_runs(status, created_at desc);

create table if not exists public.extraction_run_contacts (
  run_id      uuid not null references public.extraction_runs(id) on delete cascade,
  contact_id  uuid not null references public.contacts(id) on delete cascade,
  outcome     text not null,          -- new | merged
  stage       text not null default 'stored', -- stored | email_found | verified
  created_at  timestamptz not null default now(),
  primary key (run_id, contact_id)
);

alter table public.icp_profiles add column if not exists recommended_source text;
alter table public.icp_profiles add column if not exists source_scores jsonb;
alter table public.icp_profiles add column if not exists scored_at timestamptz;

alter table public.extraction_runs enable row level security;
alter table public.extraction_run_contacts enable row level security;
drop policy if exists read_authenticated on public.extraction_runs;
create policy read_authenticated on public.extraction_runs for select to authenticated using (true);
drop policy if exists read_authenticated on public.extraction_run_contacts;
create policy read_authenticated on public.extraction_run_contacts for select to authenticated using (true);
