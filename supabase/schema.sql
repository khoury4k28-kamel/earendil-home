-- Earendil Home: database structure and access rules.
-- Paste this whole file into the Supabase SQL editor and run it once.
-- It holds no data. Safe to run again: nothing is dropped.

-- ---------------------------------------------------------------- team list
-- Only people whose sign-in email is in this table can read or change anything.
create table if not exists public.members (
  email    text primary key,
  role     text not null default 'member',
  added_at timestamptz not null default now()
);

-- True only when the signed-in ACCOUNT (not just an address in a token) has a
-- verified email that is on the team list.
create or replace function public.is_member()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from auth.users u
    join public.members m on lower(m.email) = lower(u.email)
    where u.id = (select auth.uid())
      and u.email_confirmed_at is not null
      and m.role not in ('robot', 'slack')
  );
$$;
-- Members with role 'reader' can see everything and change nothing. The vault's
-- daily export signs in as one, so no all-powerful key is needed anywhere.
create or replace function public.can_write()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from auth.users u
    join public.members m on lower(m.email) = lower(u.email)
    where u.id = (select auth.uid())
      and u.email_confirmed_at is not null
      and m.role not in ('reader', 'robot', 'slack')
  );
$$;

-- Role 'robot' is the upload account for the Radar and Documents files. It can
-- write those files and nothing else: it is not a member, so it reads no table.
create or replace function public.is_robot()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from auth.users u
    join public.members m on lower(m.email) = lower(u.email)
    where u.id = (select auth.uid())
      and u.email_confirmed_at is not null
      and m.role = 'robot'
  );
$$;
revoke execute on function public.is_robot() from public, anon;
grant execute on function public.is_robot() to authenticated;

revoke execute on function public.is_member() from public, anon;
grant execute on function public.is_member() to authenticated;
revoke execute on function public.can_write() from public, anon;
grant execute on function public.can_write() to authenticated;

-- ---------------------------------------------------------------- tables
create table if not exists public.settings (
  key text primary key,
  value jsonb,
  updated_at timestamptz not null default now(),
  updated_by text
);

create table if not exists public.people (
  id text primary key default gen_random_uuid()::text,
  name text not null,
  title text, team_id text, reports_to text,
  responsibilities text, focus text,
  email text, location text, note text, source text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by text
);

-- Where each person last opened the hub from: their device's time zone, and when.
alter table public.people add column if not exists tz text;
alter table public.people add column if not exists seen_at timestamptz;
-- The documents this person has pinned (ids from the Documents tab). Theirs alone.
alter table public.people add column if not exists pinned_docs text[];
-- The deals, projects and tasks this person has pinned, as "kind:id" keys. Theirs alone.
alter table public.people add column if not exists pins text[];

create table if not exists public.teams (
  id text primary key default gen_random_uuid()::text,
  name text not null,
  lead_id text, strategy text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by text
);

create table if not exists public.goals (
  id text primary key default gen_random_uuid()::text,
  title text not null,
  team_id text, target numeric, "current" numeric, unit text, due date, note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by text
);

create table if not exists public.milestones (
  id text primary key default gen_random_uuid()::text,
  title text not null,
  team_id text, date date, date_label text,
  status text not null default 'upcoming',
  kind text not null default 'company',
  source text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by text
);

create table if not exists public.tasks (
  id text primary key default gen_random_uuid()::text,
  title text not null,
  owner_id text, team_id text, deal_id text, project_id text,
  status text not null default 'todo',
  due date,
  company_wide boolean not null default false,
  source text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by text
);

-- A task belongs to a project, or to none (a quick to-do).
alter table public.tasks add column if not exists project_id text;
-- A subtask sits under another task and goes when that task is deleted.
alter table public.tasks add column if not exists parent_id text references public.tasks(id) on delete cascade;

-- Longer pieces of work, each with its own tasks. A project may be about a deal.
create table if not exists public.projects (
  id text primary key default gen_random_uuid()::text,
  name text not null,
  summary text,
  owner_id text,
  people_ids text[] not null default '{}',
  deal_id text,
  status text not null default 'active',
  due date,
  source text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by text
);

create table if not exists public.deals (
  id text primary key default gen_random_uuid()::text,
  name text not null,
  organisation text, region text,
  kind text not null default 'customer',
  stage text not null default 'lead',
  size_low numeric, size_high numeric, size_note text,
  owner_id text,
  people_ids text[] not null default '{}',
  contact_ids text[] not null default '{}',
  next_step text, last_touch date, summary text, to_confirm text, source text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by text
);

-- Documents linked to a deal by hand (the deal page also finds some by name).
alter table public.deals add column if not exists document_ids text[] not null default '{}';

create table if not exists public.contacts (
  id text primary key default gen_random_uuid()::text,
  name text not null,
  kind text not null default 'person',
  organisation text, title text,
  category text not null default 'partner',
  status text not null default 'In contact',
  email text, phone text, country text,
  owner_id text, last_touch date, notes text, source text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by text
);

create table if not exists public.activity (
  id text primary key default gen_random_uuid()::text,
  entity_type text not null,
  entity_id text not null,
  body text not null,
  author text,        -- display name at the time of writing
  author_email text,  -- the verified sign-in email: the record of who wrote it
  source text default 'manual',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by text
);

-- Decks, brochures and pictures on the Documents tab. The files themselves are
-- in the private 'documents' storage bucket; file and thumb are paths in it.
create table if not exists public.documents (
  id text primary key default gen_random_uuid()::text,
  title text not null,
  category text not null default 'Other',
  audience text not null default 'internal',
  kind text,
  file text not null,
  thumb text not null,
  w integer, h integer,
  date date, size bigint, pages integer,
  note text, live text, top integer,
  archive boolean not null default false,
  source text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by text
);

-- ---------------------------------------------------------------- who changed what, and when
create or replace function public.touch_row()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  new.updated_by := coalesce((select auth.jwt() ->> 'email'), new.updated_by);
  return new;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['settings','people','teams','goals','milestones','tasks','projects','deals','contacts','activity','documents'] loop
    execute format('drop trigger if exists touch on public.%I', t);
    execute format('create trigger touch before insert or update on public.%I for each row execute function public.touch_row()', t);
  end loop;
end $$;

-- Notes are signed by the database, not the browser. author_email is the
-- verified sign-in email and is the record of who wrote a note; author is only
-- a display name looked up at the time. Neither can be edited afterwards.
alter table public.activity add column if not exists author_email text;
create or replace function public.stamp_note()
returns trigger language plpgsql security definer set search_path = '' as $$
declare who text := (select u.email from auth.users u where u.id = (select auth.uid()));
begin
  if tg_op = 'UPDATE' then
    new.author := old.author;
    new.author_email := old.author_email;
    new.created_at := old.created_at;
  elsif who is not null then
    new.created_at := now();
    new.author_email := who;
    -- A note taken from Slack keeps the name of whoever said it there.
    if exists (select 1 from public.members m where lower(m.email) = lower(who) and m.role = 'slack') then
      new.author := coalesce(nullif(new.author, ''), 'Slack');
    else
      new.author := coalesce((select p.name from public.people p where lower(p.email) = lower(who) limit 1), who);
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists stamp on public.activity;
create trigger stamp before insert or update on public.activity
  for each row execute function public.stamp_note();

-- ---------------------------------------------------------------- access rules
-- Nobody who isn't signed in gets anything. Signed-in people get rows only if
-- they are on the team list.
alter table public.members enable row level security;
revoke all on public.members from anon;
grant select on public.members to authenticated;
drop policy if exists "members can see the team list" on public.members;
create policy "members can see the team list" on public.members
  for select to authenticated using ((select public.is_member()));

do $$
declare t text;
begin
  foreach t in array array['settings','people','teams','goals','milestones','tasks','projects','deals','contacts','activity','documents'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('drop policy if exists "team reads" on public.%I', t);
    execute format('drop policy if exists "team adds" on public.%I', t);
    execute format('drop policy if exists "team edits" on public.%I', t);
    execute format('drop policy if exists "team deletes" on public.%I', t);
    execute format('create policy "team reads" on public.%I for select to authenticated using ((select public.is_member()))', t);
    execute format('create policy "team adds" on public.%I for insert to authenticated with check ((select public.can_write()))', t);
    execute format('create policy "team edits" on public.%I for update to authenticated using ((select public.can_write())) with check ((select public.can_write()))', t);
    execute format('create policy "team deletes" on public.%I for delete to authenticated using ((select public.can_write()))', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- live updates
-- Lets every open hub see a teammate's change without reloading.
do $$
declare t text;
begin
  foreach t in array array['settings','people','teams','goals','milestones','tasks','projects','deals','contacts','activity','documents'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;

-- ---------------------------------------------------------------- files
-- The news Radar and the Documents tab are files, kept in two private storage
-- buckets. Team members can read both. The upload account fills the Radar;
-- team members add, replace and remove documents from the hub itself.
-- Documents are PDFs and pictures, 50 MB at most.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('radar', 'radar', false, 5242880, array['application/json', 'image/jpeg', 'image/png', 'image/webp']),
       ('documents', 'documents', false, 52428800, array['application/json', 'application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "hub files: team reads" on storage.objects;
drop policy if exists "hub files: robot adds" on storage.objects;
drop policy if exists "hub files: robot replaces" on storage.objects;
drop policy if exists "hub files: robot removes" on storage.objects;
create policy "hub files: team reads" on storage.objects for select to authenticated
  using (bucket_id in ('radar', 'documents') and ((select public.is_member()) or (select public.is_robot())));
create policy "hub files: robot adds" on storage.objects for insert to authenticated
  with check (bucket_id in ('radar', 'documents') and (select public.is_robot()));
create policy "hub files: robot replaces" on storage.objects for update to authenticated
  using (bucket_id in ('radar', 'documents') and (select public.is_robot()))
  with check (bucket_id in ('radar', 'documents') and (select public.is_robot()));
create policy "hub files: robot removes" on storage.objects for delete to authenticated
  using (bucket_id in ('radar', 'documents') and (select public.is_robot()));

-- Team members add and remove document files, in the two folders the hub uses
-- and nowhere else. They never overwrite: a replaced file gets a new name.
drop policy if exists "documents: team adds" on storage.objects;
drop policy if exists "documents: team replaces" on storage.objects;
drop policy if exists "documents: team removes" on storage.objects;
create policy "documents: team adds" on storage.objects for insert to authenticated
  with check (bucket_id = 'documents' and (storage.foldername(name))[1] in ('files', 'thumbs') and (select public.can_write()));
create policy "documents: team removes" on storage.objects for delete to authenticated
  using (bucket_id = 'documents' and (storage.foldername(name))[1] in ('files', 'thumbs') and (select public.can_write()));

-- Who is online: the hub's presence channel ("online") is private. Only people
-- on the team list may join it, see who else is there and announce themselves.
drop policy if exists "hub online: team sees" on realtime.messages;
drop policy if exists "hub online: team announces" on realtime.messages;
create policy "hub online: team sees" on realtime.messages for select to authenticated
  using ((select public.is_member()) and (select realtime.topic()) = 'online' and extension = 'presence');
create policy "hub online: team announces" on realtime.messages for insert to authenticated
  with check ((select public.is_member()) and (select realtime.topic()) = 'online' and extension = 'presence');

-- ---------------------------------------------------------------- the Log
-- A person's own account of their day, in their own words. Unlike every other
-- table, a log entry can be read by its author and nobody else on the team:
-- people should feel free to write informally. What teammates see are the
-- ideas taken from it, saved as ordinary notes (activity rows, source 'log')
-- on the deal, project, contact or person they are about.
alter table public.activity add column if not exists log_id text;

create table if not exists public.logs (
  id text primary key default gen_random_uuid()::text,
  person_id text,
  author_email text,            -- the verified sign-in email: set by the database, never by the browser
  body text not null,           -- the entry, word for word
  source text not null default 'typed',   -- typed | voice
  device text not null default 'hub',     -- hub | phone
  status text not null default 'new',     -- new | read | applied | failed
  proposal jsonb,               -- what the reader suggested: ideas and updates, waiting for the author's OK
  applied jsonb,                -- what the author applied, so the entry can show what it changed
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- The signed-in person's verified address.
create or replace function public.my_email()
returns text language sql stable security definer set search_path = '' as $$
  select lower(u.email) from auth.users u where u.id = (select auth.uid()) and u.email_confirmed_at is not null;
$$;
revoke execute on function public.my_email() from public, anon;
grant execute on function public.my_email() to authenticated;

create or replace function public.stamp_log()
returns trigger language plpgsql security definer set search_path = '' as $$
declare who text := (select public.my_email());
begin
  new.updated_at := now();
  if tg_op = 'UPDATE' then
    new.author_email := old.author_email;
    new.created_at := old.created_at;
    new.body := old.body;       -- an entry is kept as it was written
  elsif who is not null then
    new.created_at := now();
    new.author_email := who;
  end if;
  return new;
end;
$$;
drop trigger if exists stamp on public.logs;
create trigger stamp before insert or update on public.logs
  for each row execute function public.stamp_log();

alter table public.logs enable row level security;
revoke all on public.logs from anon;
grant select, insert, update, delete on public.logs to authenticated;
drop policy if exists "log: author reads" on public.logs;
drop policy if exists "log: author adds" on public.logs;
drop policy if exists "log: author edits" on public.logs;
drop policy if exists "log: author deletes" on public.logs;
create policy "log: author reads" on public.logs for select to authenticated
  using ((select public.is_member()) and author_email = (select public.my_email()));
create policy "log: author adds" on public.logs for insert to authenticated
  with check ((select public.can_write()) and author_email = (select public.my_email()));
create policy "log: author edits" on public.logs for update to authenticated
  using ((select public.can_write()) and author_email = (select public.my_email()))
  with check ((select public.can_write()) and author_email = (select public.my_email()));
create policy "log: author deletes" on public.logs for delete to authenticated
  using ((select public.can_write()) and author_email = (select public.my_email()));

-- Live updates, so an entry made on the phone shows on the desktop. The rules
-- above still apply: nobody is sent another person's entries.
do $$
begin
  alter publication supabase_realtime add table public.logs;
exception when duplicate_object then null;
end $$;

-- ---------------------------------------------------------------- Slack
-- Messages from the Slack channels the hub's app has been invited to are read
-- by the "slack-events" function. What a message reports becomes a note on the
-- deal, project or contact it is about (an activity row, source 'slack', with
-- a link back to the message), and a contact it reports moves that record's
-- last-contact date forward. Anything that would change a record (a task done
-- or added, a stage moved, a new contact) is only suggested: it waits in
-- slack_suggestions until someone on the team applies or dismisses it.
--
-- The function signs in as its own account, role 'slack' in the team list.
-- That account is not a member: it can read and write no table. All it can do
-- is call the two functions below.
create or replace function public.is_slack()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from auth.users u
    join public.members m on lower(m.email) = lower(u.email)
    where u.id = (select auth.uid())
      and u.email_confirmed_at is not null
      and m.role = 'slack'
  );
$$;
revoke execute on function public.is_slack() from public, anon;
grant execute on function public.is_slack() to authenticated;

-- Where a note came from, when it has an address (a Slack message).
alter table public.activity add column if not exists link text;

-- The messages already read, so one that Slack sends twice is read once.
-- The text of a message is never stored.
create table if not exists public.slack_seen (
  key text primary key,
  at timestamptz not null default now()
);
alter table public.slack_seen enable row level security;
revoke all on public.slack_seen from anon, authenticated;

create table if not exists public.slack_suggestions (
  id text primary key default gen_random_uuid()::text,
  type text not null,                       -- complete_task | add_task | move_stage | new_contact
  target_type text not null default 'none', -- deal | project | task | none
  target_id text,
  title text, stage text, name text, organisation text, date date,
  why text,                                 -- a few words on what in the message supports it
  author text,                              -- who said it in Slack
  person_id text,                           -- that person on the team, when the hub knows them
  channel text, link text,
  status text not null default 'open',      -- open | applied | dismissed
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by text
);
drop trigger if exists touch on public.slack_suggestions;
create trigger touch before insert or update on public.slack_suggestions
  for each row execute function public.touch_row();

-- The team reads, decides and clears suggestions. Only the function adds them.
alter table public.slack_suggestions enable row level security;
revoke all on public.slack_suggestions from anon, authenticated;
grant select, update, delete on public.slack_suggestions to authenticated;
drop policy if exists "slack: team reads" on public.slack_suggestions;
drop policy if exists "slack: team decides" on public.slack_suggestions;
drop policy if exists "slack: team clears" on public.slack_suggestions;
create policy "slack: team reads" on public.slack_suggestions for select to authenticated
  using ((select public.is_member()));
create policy "slack: team decides" on public.slack_suggestions for update to authenticated
  using ((select public.can_write())) with check ((select public.can_write()));
create policy "slack: team clears" on public.slack_suggestions for delete to authenticated
  using ((select public.can_write()));
do $$
begin
  alter publication supabase_realtime add table public.slack_suggestions;
exception when duplicate_object then null;
end $$;

-- Step one for a new message: claim it, and get the names it may be about.
-- Returns null when the message was already claimed.
create or replace function public.slack_open(p_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if not (select public.is_slack()) then raise exception 'not allowed' using errcode = '42501'; end if;
  delete from public.slack_seen where at < now() - interval '30 days';
  insert into public.slack_seen (key) values (left(p_key, 200)) on conflict do nothing;
  get diagnostics n = row_count;
  if n = 0 then return null; end if;
  return jsonb_build_object(
    'people', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'email', p.email)), '[]'::jsonb) from public.people p),
    'deals', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name, 'organisation', d.organisation, 'stage', d.stage,
      'owner_id', d.owner_id, 'people_ids', d.people_ids, 'contact_ids', d.contact_ids)), '[]'::jsonb) from public.deals d),
    'projects', (select coalesce(jsonb_agg(jsonb_build_object('id', j.id, 'name', j.name, 'status', j.status, 'deal_id', j.deal_id)), '[]'::jsonb) from public.projects j),
    'tasks', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'title', t.title, 'deal_id', t.deal_id, 'project_id', t.project_id, 'owner_id', t.owner_id)), '[]'::jsonb)
      from public.tasks t where t.status <> 'done'),
    'contacts', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'organisation', c.organisation)), '[]'::jsonb) from public.contacts c)
  );
end;
$$;

-- Step two: save what the message meant. Every id is checked again here, and
-- nothing but notes, contact dates and suggestions can be written.
create or replace function public.slack_save(p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_author text := left(coalesce(nullif(p->>'author', ''), 'Slack'), 120);
  v_person text := p->>'person_id';
  v_channel text := left(p->>'channel', 120);
  v_link text := left(p->>'link', 500);
  r jsonb;
  v_type text;
  v_id text;
  v_kind text;
  v_date date;
begin
  if not (select public.is_slack()) then raise exception 'not allowed' using errcode = '42501'; end if;
  if v_link is not null and v_link !~ '^https://[a-z0-9-]+\.slack\.com/' then v_link := null; end if;
  if v_person is not null and not exists (select 1 from public.people where id = v_person) then v_person := null; end if;

  for r in select value from jsonb_array_elements(coalesce(p->'notes', '[]'::jsonb)) limit 4 loop
    v_type := r->>'about_type'; v_id := r->>'about_id';
    if coalesce(btrim(r->>'text'), '') = '' then continue; end if;
    if not ((v_type = 'deal' and exists (select 1 from public.deals where id = v_id))
         or (v_type = 'project' and exists (select 1 from public.projects where id = v_id))
         or (v_type = 'contact' and exists (select 1 from public.contacts where id = v_id))) then continue; end if;
    insert into public.activity (entity_type, entity_id, body, author, source, link)
      values (v_type, v_id, left(btrim(r->>'text'), 600), v_author, 'slack', v_link);
  end loop;

  -- A contact date only ever moves forward, and never past today (where the author is).
  for r in select value from jsonb_array_elements(coalesce(p->'touches', '[]'::jsonb)) limit 12 loop
    v_type := r->>'target_type'; v_id := r->>'target_id';
    begin
      v_date := least((r->>'date')::date, current_date + 1);   -- +1: the author may be a time zone ahead of this clock
    exception when others then v_date := current_date;
    end;
    v_date := coalesce(v_date, current_date);
    if v_type = 'deal' then
      update public.deals set last_touch = v_date where id = v_id and (last_touch is null or last_touch < v_date);
    elsif v_type = 'contact' then
      update public.contacts set last_touch = v_date where id = v_id and (last_touch is null or last_touch < v_date);
    end if;
  end loop;

  for r in select value from jsonb_array_elements(coalesce(p->'suggestions', '[]'::jsonb)) limit 6 loop
    v_kind := r->>'type'; v_type := coalesce(r->>'target_type', 'none'); v_id := r->>'target_id';
    if v_kind not in ('complete_task', 'add_task', 'move_stage', 'new_contact') then continue; end if;
    if v_kind = 'complete_task' and not exists (select 1 from public.tasks where id = v_id and status <> 'done') then continue; end if;
    if v_kind = 'move_stage' and (r->>'stage' not in ('lead', 'conversation', 'negotiating', 'signed', 'closed')
      or not exists (select 1 from public.deals where id = v_id and stage <> r->>'stage')) then continue; end if;
    if v_kind = 'add_task' and coalesce(btrim(r->>'title'), '') = '' then continue; end if;
    if v_kind = 'new_contact' and coalesce(btrim(r->>'name'), '') = '' then continue; end if;
    if v_kind = 'complete_task' then v_type := 'task';
    elsif v_kind = 'move_stage' then v_type := 'deal';
    elsif v_kind = 'add_task' and ((v_type = 'deal' and exists (select 1 from public.deals where id = v_id))
                                or (v_type = 'project' and exists (select 1 from public.projects where id = v_id))) then null;
    else v_type := 'none'; v_id := null;
    end if;
    begin
      v_date := (r->>'date')::date;
    exception when others then v_date := null;
    end;
    -- The same suggestion is not asked twice while the first is still waiting.
    if exists (select 1 from public.slack_suggestions s where s.status = 'open' and s.type = v_kind
      and coalesce(s.target_id, '') = coalesce(v_id, '') and coalesce(s.stage, '') = coalesce(r->>'stage', '')
      and lower(coalesce(s.title, '')) = lower(coalesce(btrim(r->>'title'), ''))
      and lower(coalesce(s.name, '')) = lower(coalesce(btrim(r->>'name'), ''))) then continue; end if;
    insert into public.slack_suggestions (type, target_type, target_id, title, stage, name, organisation, date, why, author, person_id, channel, link)
      values (v_kind, v_type, v_id, left(btrim(r->>'title'), 160), r->>'stage', left(btrim(r->>'name'), 120), left(btrim(r->>'organisation'), 120),
        v_date, left(r->>'why', 160), v_author, v_person, v_channel, v_link);
  end loop;
end;
$$;

revoke execute on function public.slack_open(text) from public, anon;
grant execute on function public.slack_open(text) to authenticated;
revoke execute on function public.slack_save(jsonb) from public, anon;
grant execute on function public.slack_save(jsonb) to authenticated;

-- ---------------------------------------------------------------- AI connector
-- Lets a person connect an AI tool to the hub, to read it. Each connection has
-- its own key. The key is shown once, when it is made; only its fingerprint is
-- kept here, so nobody can read a key back out of this table. A key reads what
-- the team can read, never the Log's private entries, and can change nothing.
-- It stops working when it expires, when its owner removes it, or when its
-- owner leaves the team list.
create table if not exists public.mcp_keys (
  id text primary key default gen_random_uuid()::text,
  email text not null,                 -- whose key: their verified sign-in address
  label text not null default 'AI tool',
  key_hash text not null unique,       -- SHA-256 of the key
  hint text,                           -- its last four characters, to tell keys apart
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  expires_at timestamptz not null default (now() + interval '90 days')
);

alter table public.mcp_keys enable row level security;
revoke all on public.mcp_keys from anon, authenticated;
grant select (id, email, label, hint, created_at, last_used_at, expires_at) on public.mcp_keys to authenticated;
grant delete on public.mcp_keys to authenticated;
drop policy if exists "connector: owner reads" on public.mcp_keys;
drop policy if exists "connector: owner removes" on public.mcp_keys;
create policy "connector: owner reads" on public.mcp_keys for select to authenticated
  using ((select public.is_member()) and email = (select public.my_email()));
create policy "connector: owner removes" on public.mcp_keys for delete to authenticated
  using ((select public.is_member()) and email = (select public.my_email()));

-- Makes a new key for the signed-in person and returns it, this once.
create or replace function public.mcp_new_key(p_label text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  who text := (select public.my_email());
  v_key text;
  v_id text;
begin
  if who is null or not (select public.can_write()) then raise exception 'not allowed' using errcode = '42501'; end if;
  delete from public.mcp_keys where expires_at < now() - interval '30 days';
  if (select count(*) from public.mcp_keys where email = who) >= 10 then
    raise exception 'too many connections: remove one first' using errcode = 'P0001';
  end if;
  v_key := 'ehk_' || replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into public.mcp_keys (email, label, key_hash, hint)
    values (who, left(coalesce(nullif(btrim(p_label), ''), 'AI tool'), 60), encode(sha256(convert_to(v_key, 'UTF8')), 'hex'), right(v_key, 4))
    returning id into v_id;
  return jsonb_build_object('id', v_id, 'key', v_key);
end;
$$;
revoke execute on function public.mcp_new_key(text) from public, anon;
grant execute on function public.mcp_new_key(text) to authenticated;

-- What a connected AI tool may read, handed over in one piece. Called by the
-- connector function with the key it was given; an unknown, expired or
-- orphaned key gets nothing. Left out on purpose: the Log's entries, the team
-- list, contacts' email addresses and phone numbers, and where files are kept.
create or replace function public.mcp_open(p_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_id text;
  v_email text;
begin
  if p_key is null or length(p_key) < 40 or length(p_key) > 200 then return null; end if;
  select k.id, k.email into v_id, v_email
    from public.mcp_keys k
    join public.members m on lower(m.email) = lower(k.email) and m.role not in ('robot', 'slack')
    where k.key_hash = encode(sha256(convert_to(p_key, 'UTF8')), 'hex') and k.expires_at > now();
  if v_id is null then return null; end if;
  update public.mcp_keys set last_used_at = now() where id = v_id and (last_used_at is null or last_used_at < now() - interval '1 minute');
  return jsonb_build_object(
    'me', (select to_jsonb(p) - 'pinned_docs' - 'pins' - 'updated_by' from public.people p where lower(p.email) = lower(v_email) limit 1),
    'settings', (select coalesce(jsonb_object_agg(s.key, s.value), '{}'::jsonb) from public.settings s),
    'people', (select coalesce(jsonb_agg(to_jsonb(p) - 'pinned_docs' - 'pins' - 'updated_by' - 'source'), '[]'::jsonb) from public.people p),
    'teams', (select coalesce(jsonb_agg(to_jsonb(t) - 'updated_by'), '[]'::jsonb) from public.teams t),
    'goals', (select coalesce(jsonb_agg(to_jsonb(g) - 'updated_by'), '[]'::jsonb) from public.goals g),
    'milestones', (select coalesce(jsonb_agg(to_jsonb(m) - 'updated_by' - 'source'), '[]'::jsonb) from public.milestones m),
    'tasks', (select coalesce(jsonb_agg(to_jsonb(t) - 'updated_by' - 'source'), '[]'::jsonb) from public.tasks t),
    'projects', (select coalesce(jsonb_agg(to_jsonb(j) - 'updated_by' - 'source'), '[]'::jsonb) from public.projects j),
    'deals', (select coalesce(jsonb_agg(to_jsonb(d) - 'updated_by' - 'source' - 'next_step'), '[]'::jsonb) from public.deals d),
    'contacts', (select coalesce(jsonb_agg(to_jsonb(c) - 'email' - 'phone' - 'updated_by' - 'source'), '[]'::jsonb) from public.contacts c),
    'activity', (select coalesce(jsonb_agg(to_jsonb(a) - 'author_email' - 'log_id' - 'updated_by'), '[]'::jsonb)
      from (select * from public.activity order by created_at desc limit 500) a),
    'documents', (select coalesce(jsonb_agg(to_jsonb(d) - 'file' - 'thumb' - 'updated_by' - 'source' - 'w' - 'h' - 'top'), '[]'::jsonb)
      from public.documents d where not d.archive)
  );
end;
$$;
revoke execute on function public.mcp_open(text) from public;
grant execute on function public.mcp_open(text) to anon, authenticated;

-- ---------------------------------------------------------------- meetings
-- Meetings on the hub's calendar. A meeting with a time keeps one exact
-- moment (starts_at, ends_at), so each person sees it on their own clock;
-- one without a time is an all-day entry on `day`. The whole team reads and
-- edits them, like tasks. Running this part switches "Add meeting" on.
create table if not exists public.meetings (
  id text primary key default gen_random_uuid()::text,
  title text not null,
  day date not null,                 -- the day it is on (for a timed meeting, as its organiser saw it)
  starts_at timestamptz,             -- empty: all day
  ends_at timestamptz,
  location text,                     -- where: a room, an address, a city
  link text,                         -- the call link, if there is one
  owner_id text,                     -- who set it up
  people_ids text[] not null default '{}',     -- teammates in it
  contact_ids text[] not null default '{}',    -- outside contacts in it
  team_id text,                      -- a team's meeting shows for everyone on that team
  deal_id text, project_id text,     -- what it is about
  company_wide boolean not null default false, -- shows on everyone's calendar
  notes text,
  source text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by text
);
-- A meeting that repeats: 'weekly' or empty. Its first occurrence is the row's
-- own day and time; tz is the time zone that time was set in (e.g.
-- America/New_York), so it keeps to that clock when the clocks change.
alter table public.meetings add column if not exists repeat text;
alter table public.meetings add column if not exists tz text;
create index if not exists meetings_day on public.meetings (day);

drop trigger if exists touch on public.meetings;
create trigger touch before insert or update on public.meetings
  for each row execute function public.touch_row();

alter table public.meetings enable row level security;
revoke all on public.meetings from anon;
grant select, insert, update, delete on public.meetings to authenticated;
drop policy if exists "team reads" on public.meetings;
drop policy if exists "team adds" on public.meetings;
drop policy if exists "team edits" on public.meetings;
drop policy if exists "team deletes" on public.meetings;
create policy "team reads" on public.meetings for select to authenticated using ((select public.is_member()));
create policy "team adds" on public.meetings for insert to authenticated with check ((select public.can_write()));
create policy "team edits" on public.meetings for update to authenticated using ((select public.can_write())) with check ((select public.can_write()));
create policy "team deletes" on public.meetings for delete to authenticated using ((select public.can_write()));

do $$
begin
  alter publication supabase_realtime add table public.meetings;
exception when duplicate_object then null;
end $$;

-- ---------------------------------------------------------------- meetings: who sees and changes what
-- Replaces the four team-wide rules above. A person sees three calendars:
-- their own, their team's and the company's. Anyone puts a meeting on their
-- own; a team's lead on the team's; the company's leads on the company's.
-- The structure is the one on the hub's Teams tab: teams (lead, members) and
-- reporting lines (people.reports_to). These functions mirror hub/js/structure.js.

-- The signed-in person's row in people: by the email on their profile, else
-- by a name that fits the address (initials, first name, first.last and so
-- on) when exactly one person fits, as the hub itself works it out.
create or replace function public.my_person_id()
returns text language sql stable security definer set search_path = '' as $$
  with me as (select public.my_email() as email),
  named as (
    select p.id,
           lower(split_part(btrim(p.name), ' ', 1)) as f,
           case when position(' ' in btrim(p.name)) > 0 then lower(regexp_replace(btrim(p.name), '^.*\s', '')) else '' end as l
    from public.people p
  ),
  guess as (
    select n.id from named n, me
    where me.email is not null
      and regexp_replace(split_part(me.email, '@', 1), '[^a-z.]', '', 'g') = any (array_remove(array[
        nullif(left(n.f, 1) || left(n.l, 1), ''), nullif(n.f, ''), nullif(n.l, ''),
        case when n.l <> '' then n.f || '.' || n.l end, case when n.l <> '' then n.f || n.l end,
        case when n.l <> '' then left(n.f, 1) || n.l end, case when n.l <> '' then left(n.f, 1) || '.' || n.l end,
        case when n.l <> '' then n.f || left(n.l, 1) end, case when n.l <> '' then n.f || '.' || left(n.l, 1) end], null))
  )
  select coalesce(
    (select p.id from public.people p, me where me.email is not null and lower(p.email) = me.email limit 1),
    (select min(g.id) from guess g having count(*) = 1));
$$;

-- A team's key is its id on the Teams tab, or 'line:<person id>' for the team
-- made of a person and the people who report to them.
create or replace function public.team_lead(p_key text)
returns text language sql stable security definer set search_path = '' as $$
  select case when p_key like 'line:%'
    then (select p.id from public.people p where p.id = substr(p_key, 6)
            and exists (select 1 from public.people r where r.reports_to = p.id and r.id <> p.id))
    else (select t.lead_id from public.teams t where t.id = p_key and exists (select 1 from public.people p where p.id = t.lead_id)) end;
$$;
create or replace function public.in_team(p_person text, p_key text)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_person is not null and p_key is not null and (
    coalesce(p_person = (select public.team_lead(p_key)), false)
    or case when p_key like 'line:%'
      then exists (select 1 from public.people p where p.id = p_person and p.reports_to = substr(p_key, 6))
      else exists (select 1 from public.people p join public.teams t on t.id = p.team_id where p.id = p_person and t.id = p_key) end);
$$;
-- The company's leads report to nobody. Until any reporting line is set,
-- everyone counts.
create or replace function public.is_company_lead(p_person text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.people p where p.id = p_person
    and (not exists (select 1 from public.people a join public.people b on b.id = a.reports_to)
      or p.reports_to is null or not exists (select 1 from public.people b where b.id = p.reports_to)));
$$;

-- May the signed-in person see this meeting, and may they put it where it is?
create or replace function public.meeting_visible(p_owner text, p_people text[], p_team text, p_company boolean)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(p_company
    or (p_team is not null and public.in_team((select public.my_person_id()), p_team))
    or (p_team is null and (p_owner = (select public.my_person_id()) or (select public.my_person_id()) = any (coalesce(p_people, '{}')))), false);
$$;
create or replace function public.meeting_placeable(p_owner text, p_team text, p_company boolean)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select public.my_person_id()) is not null and case
    when p_company then public.is_company_lead((select public.my_person_id()))
    when p_team is not null then public.team_lead(p_team) = (select public.my_person_id())
    else p_owner = (select public.my_person_id()) end, false);
$$;
revoke execute on function public.my_person_id() from public, anon;
revoke execute on function public.team_lead(text) from public, anon;
revoke execute on function public.in_team(text, text) from public, anon;
revoke execute on function public.is_company_lead(text) from public, anon;
revoke execute on function public.meeting_visible(text, text[], text, boolean) from public, anon;
revoke execute on function public.meeting_placeable(text, text, boolean) from public, anon;
grant execute on function public.my_person_id() to authenticated;
grant execute on function public.team_lead(text) to authenticated;
grant execute on function public.in_team(text, text) to authenticated;
grant execute on function public.is_company_lead(text) to authenticated;
grant execute on function public.meeting_visible(text, text[], text, boolean) to authenticated;
grant execute on function public.meeting_placeable(text, text, boolean) to authenticated;

drop policy if exists "team reads" on public.meetings;
drop policy if exists "team adds" on public.meetings;
drop policy if exists "team edits" on public.meetings;
drop policy if exists "team deletes" on public.meetings;
drop policy if exists "meetings: on my calendars" on public.meetings;
drop policy if exists "meetings: add where I may" on public.meetings;
drop policy if exists "meetings: change mine or my calendar's" on public.meetings;
drop policy if exists "meetings: delete mine or my calendar's" on public.meetings;
create policy "meetings: on my calendars" on public.meetings for select to authenticated
  using ((select public.is_member()) and public.meeting_visible(owner_id, people_ids, team_id, company_wide));
create policy "meetings: add where I may" on public.meetings for insert to authenticated
  with check ((select public.can_write()) and public.meeting_placeable(owner_id, team_id, company_wide));
-- Changed by whoever set it up, or by the lead of the calendar it is on; and
-- it must end up somewhere that person may put it.
create policy "meetings: change mine or my calendar's" on public.meetings for update to authenticated
  using ((select public.can_write()) and (owner_id = (select public.my_person_id()) or public.meeting_placeable(owner_id, team_id, company_wide)))
  with check ((select public.can_write()) and public.meeting_placeable(owner_id, team_id, company_wide));
create policy "meetings: delete mine or my calendar's" on public.meetings for delete to authenticated
  using ((select public.can_write()) and (owner_id = (select public.my_person_id()) or public.meeting_placeable(owner_id, team_id, company_wide)));

-- ---------------------------------------------------------------- meetings: private or public, and asking to join
-- A meeting on a person's own calendar is private (only they and the people
-- in it see it) or public: the whole company sees that it is on, and anyone
-- may ask to join. Whoever set it up says yes or no. `asks` holds who is
-- waiting. Someone outside a public meeting never reads its row: they get
-- public_meetings(), which leaves out the call link, the notes, the outside
-- contacts and who else has asked.
alter table public.meetings add column if not exists open boolean not null default false;
alter table public.meetings add column if not exists asks text[] not null default '{}';

create or replace function public.public_meetings()
returns table (id text, title text, day date, starts_at timestamptz, ends_at timestamptz, location text,
               owner_id text, people_ids text[], repeat text, tz text, asked boolean)
language sql stable security definer set search_path = '' as $$
  select m.id, m.title, m.day, m.starts_at, m.ends_at, m.location, m.owner_id, m.people_ids, m.repeat, m.tz,
         coalesce((select public.my_person_id()) = any (m.asks), false)
  from public.meetings m
  where (select public.is_member()) and m.open and m.team_id is null and not m.company_wide;
$$;
revoke execute on function public.public_meetings() from public, anon;
grant execute on function public.public_meetings() to authenticated;

-- Ask to join a public meeting, or take the ask back. The only thing someone
-- outside a meeting can change on it is their own name on its list.
create or replace function public.meeting_ask(p_meeting text, p_on boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
declare me text := public.my_person_id();
begin
  if me is null or not public.can_write() then return false; end if;
  update public.meetings m
     set asks = case when p_on then array_append(array_remove(m.asks, me), me) else array_remove(m.asks, me) end
   where m.id = p_meeting and m.open and m.team_id is null and not m.company_wide
     and m.owner_id is distinct from me and not (me = any (m.people_ids));
  return found;
end $$;
revoke execute on function public.meeting_ask(text, boolean) from public, anon;
grant execute on function public.meeting_ask(text, boolean) to authenticated;

-- ---------------------------------------------------------------- meetings: brought in from Outlook
-- A person can put a meeting from their own Outlook calendar on the hub. The
-- hub reads Outlook in their browser and stores nothing but what they add.
-- outlook_id is Outlook's own id for the meeting (the same for everyone
-- invited), so the hub can tell a teammate it is here already. Knowing the id
-- means being invited: the answer names who put it on the hub, nothing more
-- (not the hub's own id for the meeting, and nothing from inside it).
alter table public.meetings add column if not exists outlook_id text;
create index if not exists meetings_outlook on public.meetings (outlook_id) where outlook_id is not null;

drop function if exists public.outlook_known(text[]);
create function public.outlook_known(p_ids text[])
returns table (outlook_id text, owner_id text)
language sql stable security definer set search_path = '' as $$
  select m.outlook_id, m.owner_id
  from public.meetings m
  where (select public.is_member()) and m.outlook_id = any ((coalesce(p_ids, '{}'::text[]))[1:200]);
$$;
revoke execute on function public.outlook_known(text[]) from public, anon;
grant execute on function public.outlook_known(text[]) to authenticated;
