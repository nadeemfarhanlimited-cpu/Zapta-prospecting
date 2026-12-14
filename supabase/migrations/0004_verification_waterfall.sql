-- Verification waterfall: free built-in check → MillionVerifier → Email Awesome (async, for catch-all / unknown).
-- Email Awesome answers later through a webhook (or by polling), so its requests are tracked here.
create table if not exists public.email_verification_jobs (
  id               uuid primary key default gen_random_uuid(),
  provider         text not null,                 -- emailawesome
  provider_job_id  text not null,
  email_normalized text not null,
  status           text not null default 'pending' check (status in ('pending','complete','failed','expired')),
  result           text,                          -- valid | invalid | catch_all | unknown
  created_at       timestamptz not null default now(),
  checked_at       timestamptz,
  completed_at     timestamptz,
  unique (provider, provider_job_id)
);
create index if not exists email_verification_jobs_pending_idx on public.email_verification_jobs(status, created_at) where status = 'pending';
create index if not exists email_verification_jobs_email_idx on public.email_verification_jobs(email_normalized, created_at desc);

alter table public.email_verification_jobs enable row level security;
drop policy if exists read_authenticated on public.email_verification_jobs;
create policy read_authenticated on public.email_verification_jobs for select to authenticated using (true);
