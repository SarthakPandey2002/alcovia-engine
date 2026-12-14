-- Alcovia engine schema.
-- Design rules:
--  1. Idempotency lives in UNIQUE constraints, not in application checks.
--  2. A student's stage is DERIVED from the append-only `events` table (view below),
--     never stored, so the admin panel cannot drift from reality.
--  3. All "now" values come from the application Clock (fast-forwardable); we never use now() in SQL logic.

create table cros (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  phone text not null,
  email text not null
);

create table students (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  student_phone text,
  student_email text,
  parent_name text not null,
  parent_phone text not null,
  parent_email text,
  cro_id uuid references cros(id),
  trigger_source text not null check (trigger_source in ('payment','trial')),
  trigger_ref text not null,
  -- one onboarding per real-world student: same parent phone + same student name = same student
  natural_key text not null unique,
  paused boolean not null default false,
  question_tree_version int,
  created_at timestamptz not null
);

-- Every inbound trigger (webhook delivery, admin click) is recorded here first.
-- PRIMARY KEY (source, external_id) is what makes duplicate webhooks / double clicks a no-op.
create table inbound_events (
  source text not null,
  external_id text not null,
  status text not null check (status in ('processed','duplicate','ignored','invalid')),
  student_id uuid references students(id),
  error text,
  payload jsonb,
  deliveries int not null default 1,   -- how many times this same event was delivered (retries/duplicates)
  received_at timestamptz not null,
  primary key (source, external_id)
);

-- Append-only fact log. Stage = f(events).
create table events (
  id serial primary key,
  student_id uuid not null references students(id),
  type text not null,
  data jsonb not null default '{}'::jsonb,
  at timestamptz not null
);
create index events_student_idx on events(student_id, at);
-- Milestones can happen at most once per student (double submit / double login = no-op).
create unique index events_milestone_uniq on events(student_id, type)
  where type in ('student_entered','form_submitted','first_login','onboarding_completed');

-- Secure links. Only a SHA-256 hash is stored; the raw token exists only inside the sent message.
create table link_tokens (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references students(id),
  purpose text not null check (purpose in ('parent_form','apk','student_session')),
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null
);
create index link_tokens_student_idx on link_tokens(student_id, purpose);

create table parent_forms (
  student_id uuid primary key references students(id),
  answers jsonb not null,
  submitted_at timestamptz not null
);

-- Durable scheduler. dedupe_key makes scheduling idempotent; lease makes crashes recoverable.
create table jobs (
  id serial primary key,
  kind text not null,
  student_id uuid references students(id),
  run_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','running','done','cancelled','dead')),
  attempts int not null default 0,
  dedupe_key text not null unique,
  payload jsonb not null default '{}'::jsonb,
  lease_until timestamptz,
  last_error text,
  created_at timestamptz not null,
  finished_at timestamptz
);
create index jobs_due_idx on jobs(status, run_at);

-- Outbox: every message we intend to send is a row BEFORE it is sent.
create table notifications (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references students(id),
  group_id uuid not null,                 -- rows of one logical message (primary channel + its fallbacks)
  recipient_role text not null check (recipient_role in ('parent','student','cro')),
  template_key text not null,
  kind text not null check (kind in ('transactional','reminder','nudge','manual','escalation')),
  step text,                              -- onboarding step this message belongs to (for cancel-on-complete)
  channel text not null check (channel in ('whatsapp','sms','email')),
  to_address text not null,
  subject text,
  body text not null,
  fallback_channels text[] not null default '{}',
  status text not null default 'queued'
    check (status in ('queued','sending','sent','delivered','failed','bounced','cancelled')),
  attempts int not null default 0,
  bypass_quiet boolean not null default false,
  scheduled_for timestamptz not null,     -- first moment it is allowed to go out (quiet hours applied)
  next_attempt_at timestamptz not null,
  lease_until timestamptz,
  sent_at timestamptz,
  delivered_at timestamptz,
  provider_id text,
  error text,
  fell_back boolean not null default false,
  resolved_at timestamptz,                -- admin acknowledged a failure
  dedupe_key text not null unique,
  created_at timestamptz not null
);
create index notifications_due_idx on notifications(status, next_attempt_at);
create index notifications_student_idx on notifications(student_id, created_at);

-- The "provider side" of the mock gateway: what was really sent. Keyed by idempotency key,
-- exactly like a real provider that honours an idempotency header.
create table provider_log (
  idempotency_key text primary key,
  channel text not null,
  to_address text not null,
  subject text,
  body text not null,
  provider_id text not null,
  sent_at timestamptz not null
);

create table settings (key text primary key, value jsonb not null);

create table templates (
  key text primary key,
  description text not null default '',
  text text not null,            -- SMS / WhatsApp body
  email_subject text not null,
  email_body text not null
);

create table question_trees (
  version serial primary key,
  tree jsonb not null,
  created_at timestamptz not null
);

create table onboarding_answers (
  student_id uuid not null references students(id),
  question_id text not null,
  value jsonb not null,
  tree_version int not null,
  answered_at timestamptz not null,
  primary key (student_id, question_id)
);

-- Stage 6
create table study_logs (
  id serial primary key,
  student_id uuid not null references students(id),
  log_date text not null,         -- IST calendar date, YYYY-MM-DD
  hours numeric not null,
  note text,
  created_at timestamptz not null,
  unique (student_id, log_date)
);

create table mentor_sessions (
  id serial primary key,
  student_id uuid not null references students(id),
  mentor_name text not null,
  starts_at timestamptz not null,
  status text not null default 'scheduled' check (status in ('scheduled','completed','missed')),
  created_at timestamptz not null
);

create table clock (id int primary key check (id = 1), offset_ms double precision not null default 0);
insert into clock (id, offset_ms) values (1, 0);

-- Stage is derived. Nothing writes it.
create view student_pipeline as
select
  s.*,
  case
    when oc.at is not null then 'active'
    when fl.at is not null then 'onboarding'
    when fs.at is not null then 'awaiting_app_install'
    else 'awaiting_parent_form'
  end as stage,
  coalesce(oc.at, fl.at, fs.at, en.at, s.created_at) as stage_since
from students s
left join events en on en.student_id = s.id and en.type = 'student_entered'
left join events fs on fs.student_id = s.id and fs.type = 'form_submitted'
left join events fl on fl.student_id = s.id and fl.type = 'first_login'
left join events oc on oc.student_id = s.id and oc.type = 'onboarding_completed';
