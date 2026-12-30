-- Auxilium admin panel (edge function `admin`). Safe to run more than once.
-- Needs the student-app tables from backend/schema.sql and backend/access.sql to exist first.
create extension if not exists pgcrypto;

/* ---------- submissions: video / written work + review workflow ---------- */
alter table public.submissions add column if not exists kind text default 'photo';
alter table public.submissions add column if not exists text_answer text;
alter table public.submissions add column if not exists video_path text;
alter table public.submissions add column if not exists task text;
alter table public.submissions add column if not exists review_status text;
alter table public.submissions add column if not exists reassign_note text;
alter table public.submissions add column if not exists reviewed_at timestamptz;
alter table public.submissions add column if not exists attempt int default 1;
alter table public.submissions add column if not exists parent_id uuid;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'submissions_kind_chk') then
    alter table public.submissions add constraint submissions_kind_chk
      check (kind is null or kind in ('photo','video','text'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'submissions_review_status_chk') then
    alter table public.submissions add constraint submissions_review_status_chk
      check (review_status is null or review_status in ('approved','reassigned'));
  end if;
end $$;

-- Work the old admin screen already marked "reviewed" counts as approved (otherwise it would show as pending again).
update public.submissions
   set review_status = 'approved', reviewed_at = coalesce(reviewed_at, created_at)
 where status = 'reviewed' and review_status is null;

create index if not exists submissions_review_idx on public.submissions(review_status, created_at desc);
create index if not exists submissions_created_idx on public.submissions(created_at desc);
create index if not exists submissions_parent_idx on public.submissions(parent_id);

/* ---------- fees ---------- */
create table if not exists public.payments (
  id             uuid primary key default gen_random_uuid(),
  student_device text,
  student_name   text not null,
  phone          text,
  course         text,
  plan           text not null default 'full' check (plan in ('full','instalment')),
  amount         numeric(12,2) not null check (amount > 0),      -- rupees, GST-inclusive
  gst_rate       numeric(5,2) not null default 18,
  taxable        numeric(12,2) not null,
  gst            numeric(12,2) not null,
  method         text not null default 'upi' check (method in ('upi','bank','cash','other')),
  utr            text,
  paid_at        timestamptz not null default now(),
  invoice_no     text unique,
  note           text,
  student_state  text,                                            -- place of supply (blank = same state as school)
  fy             text,                                            -- Indian financial year of paid_at, e.g. '26-27'
  inv_seq        int,                                             -- running number inside that financial year
  created_at     timestamptz not null default now()
);
alter table public.payments add column if not exists student_state text;
alter table public.payments add column if not exists fy text;
alter table public.payments add column if not exists inv_seq int;
create unique index if not exists payments_fy_seq_uq on public.payments(fy, inv_seq);
create index if not exists payments_paid_at_idx on public.payments(paid_at desc);
create index if not exists payments_phone_idx on public.payments(phone);
create index if not exists payments_device_idx on public.payments(student_device);

create table if not exists public.dues (
  id             uuid primary key default gen_random_uuid(),
  student_device text,
  student_name   text not null,
  phone          text,
  course         text,
  amount         numeric(12,2) not null check (amount > 0),
  due_date       date not null,
  status         text not null default 'due' check (status in ('due','paid','waived')),
  payment_id     uuid references public.payments(id) on delete set null,
  note           text,
  created_at     timestamptz not null default now()
);
alter table public.dues add column if not exists note text;
create index if not exists dues_status_idx on public.dues(status, due_date);
create index if not exists dues_phone_idx on public.dues(phone);

/* ---------- settings (secrets live here; the API never returns them) ---------- */
create table if not exists public.settings (
  key        text primary key,
  value      jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
insert into public.settings (key, value) values
  ('business', jsonb_build_object('name','Auxilium School of Interior Design','gstin','','address','','state','',
     'state_code','','hsn_sac','999293','invoice_prefix','AUX/26-27/','gst_registered',true))
on conflict (key) do nothing;

/* ---------- WhatsApp ---------- */
create table if not exists public.wa_messages (
  id         bigserial primary key,
  wa_id      text not null,
  name       text,
  direction  text not null check (direction in ('in','out')),
  body       text,
  type       text,
  media_id   text,
  status     text,          -- in: unread|read ; out: sent|delivered|read|failed
  wamid      text unique,
  error      text,
  created_at timestamptz not null default now()
);
alter table public.wa_messages add column if not exists error text;
create index if not exists wa_messages_wa_idx on public.wa_messages(wa_id, created_at desc);
create index if not exists wa_messages_created_idx on public.wa_messages(created_at desc);
create index if not exists wa_messages_unread_idx on public.wa_messages(direction, status);

/* ---------- AI studio ---------- */
create table if not exists public.ai_content (
  id         uuid primary key default gen_random_uuid(),
  kind       text not null check (kind in ('lesson','quiz','video_script','post')),
  prompt     text,
  result     jsonb,
  status     text not null default 'draft' check (status in ('draft','published')),
  credits    int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists ai_content_created_idx on public.ai_content(created_at desc);

create table if not exists public.ai_credits_log (
  id         bigserial primary key,
  delta      int not null,
  reason     text,
  created_at timestamptz not null default now()
);
insert into public.ai_credits_log (delta, reason)
select 200, 'Starting balance' where not exists (select 1 from public.ai_credits_log);
insert into public.settings (key, value)
select 'ai', jsonb_build_object('credits', (select coalesce(sum(delta),0) from public.ai_credits_log))
on conflict (key) do nothing;

/* ---------- audit ---------- */
create table if not exists public.audit_log (
  id         bigserial primary key,
  action     text not null,
  detail     jsonb,
  created_at timestamptz not null default now()
);
create index if not exists audit_log_created_idx on public.audit_log(created_at desc);

/* Locked down: RLS on and no policies, so only the edge function (service role) can read or write. */
alter table public.payments       enable row level security;
alter table public.dues           enable row level security;
alter table public.settings       enable row level security;
alter table public.wa_messages    enable row level security;
alter table public.ai_content     enable row level security;
alter table public.ai_credits_log enable row level security;
alter table public.audit_log      enable row level security;

/* ======================= v2: Ad Studio, media library, AI providers (SPEC2.md) ======================= */
-- Private bucket for ad creatives. 50 MB per file matches the Supabase free plan; if you upgrade, raise
-- file_size_limit here AND settings.storage.max_mb (Settings > Storage) together.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('media', 'media', false, 52428800,
        array['image/jpeg','image/png','image/webp','video/mp4','video/quicktime','video/webm','audio/mpeg','audio/wav'])
on conflict (id) do update
  set public = false, allowed_mime_types = excluded.allowed_mime_types;

create table if not exists public.media_assets (
  id                uuid primary key default gen_random_uuid(),
  kind              text not null check (kind in ('image','video','audio')),
  path              text not null unique,                 -- object path in bucket `media`
  mime              text not null,
  bytes             bigint,
  width             int,
  height            int,
  duration_sec      numeric(10,2),
  source            text not null default 'upload',       -- upload | ai:<provider> | meta
  prompt            text,
  title             text,
  thumb_path        text,
  meta_image_hash   text,                                 -- after media_push_meta (image)
  meta_image_url    text,
  meta_video_id     text,                                 -- after media_push_meta (video)
  meta_video_status text,                                 -- processing | ready | error
  meta_thumb_url    text,
  yt_video_id       text,                                 -- after yt_upload
  created_at        timestamptz not null default now()
);
create index if not exists media_assets_created_idx on public.media_assets(created_at desc);
create index if not exists media_assets_kind_idx on public.media_assets(kind, created_at desc);
create index if not exists media_assets_meta_video_idx on public.media_assets(meta_video_id);

create table if not exists public.ai_jobs (
  id              uuid primary key default gen_random_uuid(),
  task            text not null check (task in ('image','video','voice')),
  provider        text not null,
  status          text not null default 'queued' check (status in ('queued','running','done','failed')),
  op_ref          text,                                   -- provider operation / task id
  result_media_id uuid references public.media_assets(id) on delete set null,
  error           text,
  prompt          text,
  params          jsonb,
  credits         int not null default 0,
  fallback_from   text,                                   -- JSON list of providers that hit quota first
  locked_at       timestamptz,                            -- set while one request saves the result
  updated_at      timestamptz not null default now(),
  created_at      timestamptz not null default now()
);
create index if not exists ai_jobs_created_idx on public.ai_jobs(created_at desc);

alter table public.ai_content add column if not exists provider text;
alter table public.ai_content add column if not exists media_id uuid references public.media_assets(id) on delete set null;
alter table public.ai_content drop constraint if exists ai_content_kind_check;
alter table public.ai_content add constraint ai_content_kind_check
  check (kind in ('lesson','quiz','video_script','post','ad_copy','poster'));

alter table public.media_assets enable row level security;
alter table public.ai_jobs      enable row level security;
