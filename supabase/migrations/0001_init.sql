-- Zapta Prospector — initial schema
-- Run in Supabase SQL editor or via `supabase db push`.
-- All application writes go through server routes using DATABASE_URL (service connection).
-- RLS is enabled everywhere; authenticated users get read access to operational data only.

create extension if not exists pgcrypto;
create extension if not exists pg_trgm;

-- ───────────────────────── users / roles ─────────────────────────
create table if not exists public.users (
  id          uuid primary key references auth.users(id) on delete cascade,
  email       text not null,
  full_name   text,
  role        text not null default 'operator' check (role in ('admin','operator','viewer')),
  created_at  timestamptz not null default now()
);

-- First user to sign up becomes admin; everyone after is operator.
create or replace function public.handle_new_auth_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.users (id, email, role)
  values (new.id, new.email,
          case when not exists (select 1 from public.users) then 'admin' else 'operator' end)
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_auth_user();

-- ───────────────────────── integrations ─────────────────────────
create table if not exists public.integrations (
  provider          text primary key,             -- apollo | growme | salesnav | smartlead | millionverifier | anthropic
  enabled           boolean not null default false,
  config            jsonb not null default '{}',  -- non-secret settings
  secret_ciphertext text,                         -- AES-256-GCM, key = APP_ENCRYPTION_KEY (server only)
  status            text not null default 'not_configured'
                    check (status in ('not_configured','configured','ok','error','disabled')),
  last_tested_at    timestamptz,
  last_error        text,
  updated_by        uuid references public.users(id),
  updated_at        timestamptz not null default now()
);

create table if not exists public.api_usage (
  provider   text not null,
  day        date not null default current_date,
  calls      integer not null default 0,
  errors     integer not null default 0,
  credits    numeric not null default 0,
  primary key (provider, day)
);

-- Sliding one-minute windows for cross-worker rate limiting.
create table if not exists public.rate_windows (
  provider     text not null,
  window_start timestamptz not null,
  count        integer not null default 0,
  primary key (provider, window_start)
);

-- ───────────────────────── ICP + jobs ─────────────────────────
create table if not exists public.icp_profiles (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  raw_text    text not null,
  filters     jsonb not null,
  version     integer not null default 1,
  history     jsonb not null default '[]',   -- [{version, at, by, instruction, changes}]
  created_by  uuid references public.users(id),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.search_jobs (
  id               uuid primary key default gen_random_uuid(),
  icp_profile_id   uuid references public.icp_profiles(id) on delete set null,
  name             text not null,
  filters_snapshot jsonb not null,            -- frozen copy of ICP filters at launch
  providers        text[] not null default '{apollo}',
  options          jsonb not null default '{}', -- limits, tier label, verification policy
  status           text not null default 'queued'
                   check (status in ('queued','running','paused','cancelled','completed','failed')),
  current_stage    text,
  error            text,
  attempts         integer not null default 0,
  locked_by        text,
  locked_until     timestamptz,
  created_by       uuid references public.users(id),
  created_at       timestamptz not null default now(),
  started_at       timestamptz,
  finished_at      timestamptz,
  updated_at       timestamptz not null default now()
);
create index if not exists search_jobs_status_idx on public.search_jobs(status, created_at);

create table if not exists public.job_steps (
  id          uuid primary key default gen_random_uuid(),
  job_id      uuid not null references public.search_jobs(id) on delete cascade,
  stage       text not null,
  ordinal     integer not null,
  status      text not null default 'pending'
              check (status in ('pending','running','completed','skipped','failed')),
  cursor      jsonb not null default '{}',    -- checkpoint for resumable processing
  processed   integer not null default 0,
  passed      integer not null default 0,
  rejected    integer not null default 0,
  errors      integer not null default 0,
  reasons     jsonb not null default '{}',    -- {reason: count}
  note        text,
  started_at  timestamptz,
  finished_at timestamptz,
  updated_at  timestamptz not null default now(),
  unique (job_id, stage)
);

create table if not exists public.job_logs (
  id         bigserial primary key,
  job_id     uuid not null references public.search_jobs(id) on delete cascade,
  stage      text,
  level      text not null default 'info' check (level in ('info','warn','error')),
  message    text not null,
  data       jsonb,
  created_at timestamptz not null default now()
);
create index if not exists job_logs_job_idx on public.job_logs(job_id, id desc);

-- ───────────────────────── companies ─────────────────────────
create table if not exists public.companies (
  id                uuid primary key default gen_random_uuid(),
  name              text,
  normalized_name   text,
  domain            text,                    -- normalized bare domain
  website           text,
  phone             text,
  linkedin_url      text,
  industry          text,
  subindustry       text,
  keywords          text[] not null default '{}',
  description       text,
  employee_count    integer,
  hq_city           text,
  hq_state          text,
  hq_country        text,
  apollo_id         text,
  field_provenance  jsonb not null default '{}',  -- {field: {source, at}}
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create unique index if not exists companies_domain_uq on public.companies(domain) where domain is not null;
create unique index if not exists companies_apollo_uq on public.companies(apollo_id) where apollo_id is not null;
create index if not exists companies_name_trgm on public.companies using gin (normalized_name gin_trgm_ops);
create index if not exists companies_state_idx on public.companies(hq_country, hq_state);

create table if not exists public.company_sources (
  id                 uuid primary key default gen_random_uuid(),
  company_id         uuid not null references public.companies(id) on delete cascade,
  provider           text not null,
  provider_record_id text not null,
  job_id             uuid references public.search_jobs(id) on delete set null,
  raw                jsonb not null,
  fetched_at         timestamptz not null default now(),
  unique (provider, provider_record_id)
);
create index if not exists company_sources_company_idx on public.company_sources(company_id);

-- Per-job company outcomes
create table if not exists public.job_companies (
  job_id      uuid not null references public.search_jobs(id) on delete cascade,
  company_id  uuid not null references public.companies(id) on delete cascade,
  state       text not null default 'discovered'
              check (state in ('discovered','qualified','review','rejected','people_searched')),
  evaluation  jsonb,                       -- per-criterion pass/fail/unknown
  score       numeric not null default 0,
  people_page integer not null default 0,  -- checkpoint for people search
  created_at  timestamptz not null default now(),
  primary key (job_id, company_id)
);
create index if not exists job_companies_state_idx on public.job_companies(job_id, state);

-- ───────────────────────── hiring signals ─────────────────────────
create table if not exists public.hiring_signals (
  id                  uuid primary key default gen_random_uuid(),
  company_id          uuid not null references public.companies(id) on delete cascade,
  provider            text not null,
  provider_posting_id text not null,
  title               text,
  location            text,
  posted_at           timestamptz,
  is_active           boolean,             -- null = unknown
  source_url          text,
  last_checked_at     timestamptz not null default now(),
  job_id              uuid references public.search_jobs(id) on delete set null,
  unique (provider, provider_posting_id)
);
create index if not exists hiring_signals_company_idx on public.hiring_signals(company_id);

-- ───────────────────────── contacts ─────────────────────────
create table if not exists public.contacts (
  id                    uuid primary key default gen_random_uuid(),
  company_id            uuid references public.companies(id) on delete set null,
  first_name            text,
  last_name             text,
  title                 text,
  seniority             text,
  job_level             text,
  department            text,
  headline              text,
  summary               text,
  email                 text,
  email_normalized      text,
  phone                 text,
  linkedin_url          text,
  linkedin_normalized   text,
  city                  text,
  state                 text,
  country               text,
  apollo_id             text,
  name_domain_key       text,               -- lower(first)|lower(last)|domain
  data_source           text not null,      -- first provider that supplied the record
  tier                  text,               -- segment label carried over from imported lists (export "Tier")
  email_status          text not null default 'unverified'
                        check (email_status in ('unverified','valid','invalid','catch_all','unknown','disposable','error','no_email')),
  email_verified_at     timestamptz,
  review_status         text not null default 'pending'
                        check (review_status in ('pending','approved','rejected')),
  usage_status          text not null default 'Unused' check (usage_status in ('Unused','Used')),
  field_provenance      jsonb not null default '{}',
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create unique index if not exists contacts_email_uq on public.contacts(email_normalized) where email_normalized is not null;
create unique index if not exists contacts_linkedin_uq on public.contacts(linkedin_normalized) where linkedin_normalized is not null;
create unique index if not exists contacts_apollo_uq on public.contacts(apollo_id) where apollo_id is not null;
create index if not exists contacts_name_domain_idx on public.contacts(name_domain_key);
create index if not exists contacts_company_idx on public.contacts(company_id);
create index if not exists contacts_review_idx on public.contacts(review_status, email_status);

create table if not exists public.contact_sources (
  id                 uuid primary key default gen_random_uuid(),
  contact_id         uuid not null references public.contacts(id) on delete cascade,
  provider           text not null,
  provider_record_id text not null,
  job_id             uuid references public.search_jobs(id) on delete set null,
  raw                jsonb not null,
  fetched_at         timestamptz not null default now(),
  unique (provider, provider_record_id)
);
create index if not exists contact_sources_contact_idx on public.contact_sources(contact_id);

-- Per-job people pipeline (state machine that every contact stage advances)
create table if not exists public.job_people (
  id                 uuid primary key default gen_random_uuid(),
  job_id             uuid not null references public.search_jobs(id) on delete cascade,
  company_id         uuid references public.companies(id) on delete set null,
  provider           text not null,
  provider_person_id text not null,
  state              text not null default 'found'
                     check (state in ('found','enriched','normalized','stored','verified','qualified','review','rejected')),
  raw_search         jsonb,
  raw_enriched       jsonb,
  normalized         jsonb,
  contact_id         uuid references public.contacts(id) on delete set null,
  dedupe_outcome     text check (dedupe_outcome in ('new','merged','duplicate_review')),
  evaluation         jsonb,
  reject_reason      text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (job_id, provider, provider_person_id)
);
create index if not exists job_people_state_idx on public.job_people(job_id, state);

-- ───────────────────────── verification / suppression / review ─────────────────────────
create table if not exists public.email_verifications (
  id               uuid primary key default gen_random_uuid(),
  email_normalized text not null,
  provider         text not null,
  result           text not null check (result in ('valid','invalid','catch_all','unknown','disposable','error')),
  provider_result  text,
  provider_code    integer,
  raw              jsonb,
  verified_at      timestamptz not null default now()
);
create index if not exists email_verifications_email_idx on public.email_verifications(email_normalized, verified_at desc);

create table if not exists public.suppression_list (
  id         uuid primary key default gen_random_uuid(),
  type       text not null check (type in ('email','domain','company','linkedin')),
  value      text not null,              -- normalized
  reason     text,
  source     text,
  created_by uuid references public.users(id),
  created_at timestamptz not null default now(),
  unique (type, value)
);

create table if not exists public.duplicate_reviews (
  id           uuid primary key default gen_random_uuid(),
  entity_type  text not null check (entity_type in ('contact','company')),
  existing_id  uuid not null,
  candidate    jsonb not null,
  match_key    text not null,            -- email | linkedin | name_domain | apollo_id
  match_value  text,
  job_id       uuid references public.search_jobs(id) on delete set null,
  status       text not null default 'open' check (status in ('open','merged','kept_existing','dismissed')),
  resolved_by  uuid references public.users(id),
  resolved_at  timestamptz,
  created_at   timestamptz not null default now()
);
create index if not exists duplicate_reviews_status_idx on public.duplicate_reviews(status, created_at desc);

-- ───────────────────────── handoff / exports / audit ─────────────────────────
create table if not exists public.campaign_handoffs (
  id               uuid primary key default gen_random_uuid(),
  contact_id       uuid not null references public.contacts(id) on delete cascade,
  provider         text not null default 'smartlead',
  campaign_id      text not null,
  campaign_name    text,
  batch_id         uuid not null,
  status           text not null default 'pending'
                   check (status in ('pending','sent','failed','rejected_by_provider')),
  error            text,
  provider_response jsonb,
  created_by       uuid references public.users(id),
  created_at       timestamptz not null default now(),
  sent_at          timestamptz,
  unique (contact_id, provider, campaign_id)
);
create index if not exists campaign_handoffs_batch_idx on public.campaign_handoffs(batch_id);

create table if not exists public.exports (
  id          uuid primary key default gen_random_uuid(),
  filters     jsonb not null,
  row_count   integer not null,
  created_by  uuid references public.users(id),
  created_at  timestamptz not null default now()
);

create table if not exists public.audit_logs (
  id          bigserial primary key,
  actor_id    uuid references public.users(id) on delete set null,
  action      text not null,
  entity_type text,
  entity_id   text,
  details     jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists audit_logs_created_idx on public.audit_logs(created_at desc);

-- ───────────────────────── RLS ─────────────────────────
do $$
declare t text;
begin
  foreach t in array array['users','integrations','api_usage','rate_windows','icp_profiles','search_jobs','job_steps',
    'job_logs','companies','company_sources','job_companies','hiring_signals','contacts','contact_sources','job_people',
    'email_verifications','suppression_list','duplicate_reviews','campaign_handoffs','exports','audit_logs']
  loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
  -- read-only access for signed-in users to operational tables (secrets table excluded)
  foreach t in array array['icp_profiles','search_jobs','job_steps','job_logs','companies','company_sources',
    'job_companies','hiring_signals','contacts','contact_sources','job_people','email_verifications',
    'suppression_list','duplicate_reviews','campaign_handoffs','exports','api_usage']
  loop
    execute format('drop policy if exists read_authenticated on public.%I', t);
    execute format('create policy read_authenticated on public.%I for select to authenticated using (true)', t);
  end loop;
end $$;

drop policy if exists users_self on public.users;
create policy users_self on public.users for select to authenticated using (id = auth.uid());
