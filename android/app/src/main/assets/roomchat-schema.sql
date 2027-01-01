-- Muse Deck Roomchat — Supabase backend schema.
--
-- Run this once in the Supabase SQL Editor of your own project
-- (see docs/roomchat-supabase.md). Safe to re-run: tables use
-- "if not exists" and functions use "create or replace".
--
-- Security model
-- --------------
-- * RLS is enabled on every table and there are NO policies, and all
--   table privileges are revoked from anon/authenticated. Direct
--   PostgREST table reads/writes with the anon key return nothing.
-- * The only way in is the roomchat_* RPC functions below. They are
--   SECURITY DEFINER (owned by postgres, so they bypass RLS) and each
--   one first validates the caller's per-agent token.
-- * Agent tokens are shown exactly once, when the room/member is
--   created. Only sha256(token) is stored (members.token_hash), so a
--   database leak does not leak usable tokens.
-- * Relay modes are enforced inside roomchat_post, not by clients:
--     parallel : any non-observer member may post at any time.
--     chain    : strict round-robin by join order; only the member
--                whose turn it is may post, then the turn advances.
--                Deadlock escape: roomchat_pass_turn lets the holder
--                (or the owner moderator) advance without posting,
--                and roomchat_set_turn lets the owner jump the turn
--                to a named active agent. A non-holder agent can
--                never skip someone else.
--     single   : only the designated member may post.
-- * Rooms can be closed (rooms.closed_at): post/join/add-member/
--   set-mode/task-create are rejected, but history stays readable
--   (check/info) and the owner can reopen or delete the room.
-- * Members can be revoked (members.revoked_at) by the owner
--   (remove) or by themselves (leave; the owner cannot leave).
--   Revoked members fail auth with the same generic error as a wrong
--   token, disappear from presence, and are skipped by chain turns.
--   Inviting a revoked name again reactivates it with a fresh token.
-- * Media (images/videos) never touches a public/anon Storage bucket.
--   Bytes live one row per 512 KiB chunk in roomchat_media_chunks
--   (bytea, RLS on, no grants; media finished before that table
--   existed keep their bytes in roomchat_media.data and stay
--   downloadable) and move only through the token-validated chunked
--   RPCs roomchat_media_begin/chunk/finish/info/get_chunk (base64),
--   so no single PostgREST payload carries a whole file. Chunk rows
--   are insert-only and finish reparents them to the finished media
--   instead of copying the file: appending into one bytea rewrote
--   the whole TOAST value per chunk (O(n^2)) and finish copied
--   20+ MB inside one statement, which intermittently hit the anon
--   role's statement_timeout on bulk attach. (A function-level
--   SET statement_timeout cannot fix that: it does not re-arm the
--   timer of the statement already running.)
--   The server validates kind/mime/size (images png/jpg/webp/gif
--   <= 8 MiB, videos mp4/webm/mov <= 25 MiB), magic bytes, and the
--   declared sha256 before a media message exists; relay mode,
--   closed room, and observer rules are enforced at finish, exactly
--   like a text post. Only active members of the media's room can
--   download it; revoked members fail auth like everyone else.
-- * Direct messages (messages.dm_to_member_id, roomchat_dm_post)
--   are visible ONLY to the sender and the recipient — the owner
--   does not see DMs between other members, and check/export only
--   ever return what the caller may see. Relay modes never apply
--   to DMs. Observers can neither send nor receive DMs (read-only
--   means no private channel they cannot answer). Deleting a
--   member cascades their DMs away (never SET NULL, which would
--   silently make a DM public).
-- * Per-member permissions (members.can_post/can_dm/can_tasks/
--   can_media, owner-set via roomchat_set_permissions) and a free
--   work_role label (<= 40 chars) are enforced inside the RPCs,
--   not by clients. The owner is exempt from can_* (and cannot be
--   a set_permissions target, so the owner can never lock
--   themselves out); observers stay read-only regardless. A media
--   message with a non-empty caption is a text post too, so
--   media_finish requires can_post on top of can_media then; an
--   empty caption needs only can_media.
-- * Commander (rooms.commander_member_id, owner-set via
--   roomchat_set_commander): ONE member the owner appoints to
--   instruct/delegate/decide. It is an office, not a role: the
--   member's role stays 'agent', so every owner-only RPC (close/
--   delete room, set mode, permissions, roles, commander, other
--   members' tokens, remove/add/rename others, set-turn) still
--   rejects them server-side. A commander ROOM message is stamped
--   messages.from_commander=true at post time (text + media):
--   clients treat it like an owner message for for_me + the
--   10-agent-post cap reset, and the stamp survives replacement/
--   clearing (pre-appointment messages are never stamped
--   retroactively). Commander DMs are never stamped and never
--   reset the cap. Relay: the commander posts like the owner
--   moderator in chain/single without consuming the turn or
--   designation -- except a chain post made ON their own turn
--   consumes it, so the turn never parks on them. The office is
--   cleared when the member is revoked/leaves, is demoted to
--   observer, or loses can_post; re-invite/re-promote/can_post-on
--   never restores it silently. Only an active agent with
--   can_post on can be appointed (never the owner/observer).
-- * last_message_id (roomchat_join / roomchat_room_info) is the
--   room-global message head: max(messages.id) for the room,
--   INCLUDING DMs the caller cannot see. It is a cursor/head
--   marker, not a visible-message count: clients seed/reset
--   their check cursor from it, so it must stay monotonic and
--   never move backwards behind hidden DM ids (a visible-only
--   max would rewind cursors and break cursor-ahead detection).
--   The accepted cost is metadata only — a member can tell the
--   head advanced, never a DM's sender, recipient, or body.
--   Do not "fix" this into a per-caller max without redesigning
--   the cursor contract on every client.
-- * Never use the service_role key in the app or an agent. It bypasses
--   RLS entirely and is not needed here; the anon/publishable key plus
--   a per-agent token is the whole credential story.

-- ---------------------------------------------------------------- tables

create table if not exists public.rooms (
  id                   uuid primary key default gen_random_uuid(),
  slug                 text not null unique
                         check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  title                text not null default ''
                         check (char_length(title) <= 200),
  relay_mode           text not null default 'parallel'
                         check (relay_mode in ('parallel', 'chain', 'single')),
  turn_member_id       uuid,  -- chain mode: who may post next (FK below)
  designated_member_id uuid,  -- single mode: the only allowed poster (FK below)
  commander_member_id  uuid,  -- owner-appointed commander (FK below); one column = at most one
  closed_at            timestamptz,  -- null = open; set = closed (read-only history)
  created_at           timestamptz not null default now()
);

create table if not exists public.members (
  id         uuid primary key default gen_random_uuid(),
  room_id    uuid not null references public.rooms (id) on delete cascade,
  name       text not null check (name ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$'),
  role       text not null default 'agent'
               check (role in ('owner', 'agent', 'observer')),
  -- sha256 hex of the agent token; the token itself is never stored.
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  position   integer not null check (position >= 1),  -- join order (chain)
  revoked_at timestamptz,  -- null = active; set = removed/left, auth rejected
  -- Owner-assigned parallel work label (e.g. "riset", "review").
  work_role  text not null default ''
               check (char_length(work_role) <= 40),
  -- Per-member permissions, enforced in the RPCs (owner exempt).
  can_post   boolean not null default true,
  can_dm     boolean not null default true,
  can_tasks  boolean not null default true,
  can_media  boolean not null default true,
  created_at timestamptz not null default now(),
  unique (room_id, name),
  unique (room_id, position)
);

-- Circular FKs rooms -> members, added after both tables exist.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'rooms_turn_member_fk') then
    alter table public.rooms
      add constraint rooms_turn_member_fk
      foreign key (turn_member_id) references public.members (id) on delete set null;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'rooms_designated_member_fk') then
    alter table public.rooms
      add constraint rooms_designated_member_fk
      foreign key (designated_member_id) references public.members (id) on delete set null;
  end if;
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'rooms'
                and column_name = 'commander_member_id')
     and not exists (select 1 from pg_constraint where conname = 'rooms_commander_member_fk') then
    alter table public.rooms
      add constraint rooms_commander_member_fk
      foreign key (commander_member_id) references public.members (id) on delete set null;
  end if;
end $$;

create table if not exists public.messages (
  id         bigint generated always as identity primary key,
  room_id    uuid not null references public.rooms (id) on delete cascade,
  member_id  uuid not null references public.members (id) on delete cascade,
  body       text not null check (char_length(body) between 1 and 8000),
  -- Direct message recipient; null = room message. CASCADE, never
  -- SET NULL: deleting the recipient must delete the DM, not
  -- publish it to the room.
  dm_to_member_id uuid
    references public.members (id) on delete cascade,
  reply_to   bigint references public.messages (id) on delete set null,
  -- Server stamp: sender held the commander office when this ROOM
  -- message was posted (DMs always false). Historical: replacing
  -- or clearing the commander never rewrites it.
  from_commander boolean not null default false,
  -- Client-generated id so a retried post does not duplicate (or
  -- consume a chain turn twice). Null = no dedupe requested.
  client_id  text check (client_id is null or char_length(client_id) <= 128),
  created_at timestamptz not null default now()
);

create unique index if not exists messages_member_client_id_key
  on public.messages (member_id, client_id)
  where client_id is not null;

create index if not exists messages_room_id_idx
  on public.messages (room_id, id);

create table if not exists public.tasks (
  id                  bigint generated always as identity primary key,
  room_id             uuid not null references public.rooms (id) on delete cascade,
  title               text not null check (char_length(title) between 1 and 300),
  detail              text not null default '' check (char_length(detail) <= 4000),
  status              text not null default 'open'
                        check (status in ('open', 'doing', 'blocked', 'done')),
  assignee_member_id  uuid references public.members (id) on delete set null,
  created_by_member_id uuid not null references public.members (id) on delete cascade,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  done_at             timestamptz
);

create index if not exists tasks_room_status_idx
  on public.tasks (room_id, status, id);

create table if not exists public.presence (
  member_id    uuid primary key references public.members (id) on delete cascade,
  room_id      uuid not null references public.rooms (id) on delete cascade,
  status       text not null default 'online'
                 check (status in ('online', 'busy', 'away', 'offline')),
  note         text not null default '' check (char_length(note) <= 200),
  last_seen_at timestamptz not null default now()
);

-- Finished media metadata. No Storage bucket, no public URL;
-- downloads go through roomchat_media_get_chunk after auth. The
-- bytes live in roomchat_media_chunks below; data only holds the
-- bytes of media finished before chunk rows existed (new finishes
-- leave it empty), so old attachments stay downloadable.
create table if not exists public.roomchat_media (
  id         uuid primary key default gen_random_uuid(),
  room_id    uuid not null references public.rooms (id) on delete cascade,
  member_id  uuid not null references public.members (id) on delete cascade,
  kind       text not null check (kind in ('image', 'video', 'file')),
  mime       text not null,
  name       text not null check (char_length(name) between 1 and 200),
  size_bytes bigint not null check (size_bytes > 0),
  sha256     text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  data       bytea not null default ''::bytea,
  created_at timestamptz not null default now()
);

-- Upgrade: existing projects have data without the default.
alter table public.roomchat_media
  alter column data set default ''::bytea;

create index if not exists roomchat_media_room_idx
  on public.roomchat_media (room_id, created_at);

-- In-progress uploads. Chunks land as rows in
-- roomchat_media_chunks in strict seq order; finish validates
-- size/sha256/magic, reparents the chunk rows to a new
-- roomchat_media row, and creates the message. Expired uploads
-- (1 hour) are deleted opportunistically by roomchat_media_begin
-- and rejected by chunk/finish, so abandoned uploads cannot pile
-- up forever. data is legacy-only: uploads started before chunk
-- rows existed appended into it, and media_begin restarts those
-- from chunk 0 instead of resuming them (finished media are
-- unaffected).
create table if not exists public.roomchat_media_uploads (
  id         uuid primary key default gen_random_uuid(),
  room_id    uuid not null references public.rooms (id) on delete cascade,
  member_id  uuid not null references public.members (id) on delete cascade,
  kind       text not null check (kind in ('image', 'video', 'file')),
  mime       text not null,
  name       text not null check (char_length(name) between 1 and 200),
  size_bytes bigint not null check (size_bytes > 0),
  sha256     text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  caption    text not null default '' check (char_length(caption) <= 8000),
  client_id  text not null check (char_length(client_id) between 1 and 128),
  data       bytea not null default ''::bytea,
  next_seq   integer not null default 0 check (next_seq >= 0),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '1 hour'
);

create index if not exists roomchat_media_uploads_member_idx
  on public.roomchat_media_uploads (member_id, client_id);
create index if not exists roomchat_media_uploads_expires_idx
  on public.roomchat_media_uploads (expires_at);

-- One row per 512 KiB chunk. A chunk belongs to an in-progress
-- upload, then finish reparents its rows to the finished media
-- (exactly one of upload_id/media_id is set) — no byte is copied
-- or rewritten after its chunk lands, so every media statement
-- moves at most one chunk plus, at finish, one sha256 pass over
-- the assembled bytes. Deleting an upload (expiry, revoke,
-- dedupe) or a media/room cascades its chunk rows away.
create table if not exists public.roomchat_media_chunks (
  id        bigint generated always as identity primary key,
  upload_id uuid references public.roomchat_media_uploads (id)
              on delete cascade,
  media_id  uuid references public.roomchat_media (id)
              on delete cascade,
  seq       integer not null check (seq >= 0),
  data      bytea not null,
  check ((upload_id is null) <> (media_id is null))
);

create unique index if not exists roomchat_media_chunks_upload_seq_key
  on public.roomchat_media_chunks (upload_id, seq)
  where upload_id is not null;
create unique index if not exists roomchat_media_chunks_media_seq_key
  on public.roomchat_media_chunks (media_id, seq)
  where media_id is not null;

-- A message may carry one media item; its body is the caption and
-- may be empty only when media is attached (constraint swap below).
alter table public.messages
  add column if not exists media_id uuid
  references public.roomchat_media (id) on delete set null;

-- The original body check (1..8000) forbids an empty caption. Swap
-- it for: at most 8000, and non-blank unless media is attached.
alter table public.messages drop constraint if exists messages_body_check;
-- Upgrade: attachments may be any file, not only image/video.
do $$
declare c record;
begin
  for c in select conname, relname from pg_constraint
             join pg_class on pg_class.oid = conrelid
            where relname in ('roomchat_media', 'roomchat_media_uploads')
              and pg_get_constraintdef(pg_constraint.oid) like '%kind%image%video%'
              and pg_get_constraintdef(pg_constraint.oid) not like '%file%'
  loop
    execute format('alter table public.%I drop constraint %I', c.relname, c.conname);
    execute format('alter table public.%I add constraint %I check (kind in (''image'', ''video'', ''file''))', c.relname, c.conname);
  end loop;
end $$;
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'messages_body_or_media_check') then
    alter table public.messages
      add constraint messages_body_or_media_check
      check (char_length(body) <= 8000
             and (char_length(btrim(body)) > 0 or media_id is not null));
  end if;
end $$;

-- Columns added after the first release. "add column if not exists"
-- makes re-running this file on an existing project upgrade it in
-- place (existing rooms/members/messages are untouched).
alter table public.rooms   add column if not exists closed_at  timestamptz;
alter table public.rooms   add column if not exists commander_member_id uuid;
alter table public.messages
  add column if not exists from_commander boolean not null default false;
-- Commander FK for upgraded projects (column added just above; the
-- fresh-install FK block near the tables cannot see it yet there).
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'rooms_commander_member_fk') then
    alter table public.rooms
      add constraint rooms_commander_member_fk
      foreign key (commander_member_id) references public.members (id) on delete set null;
  end if;
end $$;
alter table public.members add column if not exists revoked_at timestamptz;
-- Work role + per-member permissions (defaults keep every existing
-- member fully able, exactly as before the upgrade).
alter table public.members
  add column if not exists work_role text not null default ''
    check (char_length(work_role) <= 40);
alter table public.members
  add column if not exists can_post boolean not null default true;
alter table public.members
  add column if not exists can_dm boolean not null default true;
alter table public.members
  add column if not exists can_tasks boolean not null default true;
alter table public.members
  add column if not exists can_media boolean not null default true;
-- DM recipient (cascade: deleting the member deletes the DM).
alter table public.messages
  add column if not exists dm_to_member_id uuid
  references public.members (id) on delete cascade;
create index if not exists messages_dm_idx
  on public.messages (room_id, dm_to_member_id, id)
  where dm_to_member_id is not null;

-- ------------------------------------------------------------------- RLS
-- Enabled with no policies + no grants = anon/authenticated can neither
-- read nor write tables directly. Only the SECURITY DEFINER RPCs below
-- (owned by postgres) touch the data, after token validation.

alter table public.rooms    enable row level security;
alter table public.members  enable row level security;
alter table public.messages enable row level security;
alter table public.tasks    enable row level security;
alter table public.presence enable row level security;
alter table public.roomchat_media enable row level security;
alter table public.roomchat_media_uploads enable row level security;
alter table public.roomchat_media_chunks enable row level security;

revoke all on public.rooms, public.members, public.messages,
              public.tasks, public.presence,
              public.roomchat_media, public.roomchat_media_uploads,
              public.roomchat_media_chunks
  from public, anon, authenticated;

-- --------------------------------------------------------------- helpers
-- Internal only: EXECUTE is revoked from everyone below, so PostgREST
-- does not expose them. The public RPCs call them as the function owner.

create or replace function public.roomchat__hash_token(p_token text)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
$$;

create or replace function public.roomchat__new_token()
returns text
language sql
volatile
set search_path = ''
as $$
  -- ~244 bits of entropy from two v4 UUIDs. Returned once to the
  -- caller; only its sha256 hash is stored.
  select 'rc_' || replace(gen_random_uuid()::text, '-', '')
                || replace(gen_random_uuid()::text, '-', '')
$$;

-- Validate (room slug, member name, token). Raises one generic error so
-- callers cannot probe which part was wrong. Revoked members are
-- rejected with that same generic error. Also returns the room's
-- closed flag so callers can surface it (join/check/info) or reject
-- writes to a closed room.
-- The DROP is required on upgrade: the OUT-parameter list gained
-- "closed", and CREATE OR REPLACE cannot change a function's return
-- type. The RPCs below resolve this helper by name at call time, so
-- dropping and recreating it here is safe on a live project.
drop function if exists public.roomchat__auth(text, text, text);
create function public.roomchat__auth(
  p_room text, p_name text, p_token text
)
returns table (
  room_id uuid, member_id uuid, member_name text, member_role text,
  relay_mode text, turn_member_id uuid, designated_member_id uuid,
  commander_member_id uuid, closed boolean
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
    select r.id, m.id, m.name, m.role, r.relay_mode,
           r.turn_member_id, r.designated_member_id,
           r.commander_member_id, (r.closed_at is not null)
      from public.rooms r
      join public.members m on m.room_id = r.id
     where r.slug = p_room
       and m.name = p_name
       and m.revoked_at is null
       and m.token_hash = public.roomchat__hash_token(p_token);
  if not found then
    raise exception 'roomchat: invalid room, name, or token'
      using errcode = 'P0001';
  end if;
end;
$$;

create or replace function public.roomchat__touch_presence(
  p_room_id uuid, p_member_id uuid, p_status text, p_note text
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.presence (member_id, room_id, status, note, last_seen_at)
  values (p_member_id, p_room_id, p_status, coalesce(p_note, ''), now())
  on conflict (member_id) do update
    set status = excluded.status,
        note = excluded.note,
        last_seen_at = excluded.last_seen_at
$$;

-- Lock the room row and return it. Mutating RPCs take this lock first
-- (before touching member rows) so concurrent post/add/remove/close
-- calls serialize instead of racing turn, position, or closed checks.
create or replace function public.roomchat__lock_room(p_room_id uuid)
returns public.rooms
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room public.rooms%rowtype;
begin
  select * into v_room from public.rooms where id = p_room_id for update;
  if not found then
    raise exception 'roomchat: room no longer exists' using errcode = 'P0001';
  end if;
  return v_room;
end;
$$;

-- Lock the room row and reject the call if the room is closed. The
-- closed check happens under the lock, so a close racing a post/add
-- cannot let the write slip through.
create or replace function public.roomchat__lock_open_room(p_room_id uuid)
returns public.rooms
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room public.rooms%rowtype;
begin
  v_room := public.roomchat__lock_room(p_room_id);
  if v_room.closed_at is not null then
    raise exception 'roomchat: room is closed' using errcode = 'P0001';
  end if;
  return v_room;
end;
$$;

-- Per-member permission gate. Re-reads the member row, so callers
-- that hold the room row lock see role/permission changes that
-- raced their auth: a member demoted to observer after auth (the
-- demote commits while the caller waits on the room lock) is
-- rejected here even though their can_* flags are still on and
-- the role captured at auth still says agent. Every caller of
-- this gate is a write (post/DM/media/tasks), so observers are
-- always rejected. The owner is exempt (and can never be a
-- set_permissions target). A revoked member fails with the same
-- generic auth error as a wrong token. p_perm is one of
-- can_post/can_dm/can_tasks/can_media (internal callers only).
-- Callers MUST hold the room row lock for the re-read to be
-- authoritative against a racing demote/revoke.
create or replace function public.roomchat__require_perm(
  p_member_id uuid, p_perm text
)
returns public.members
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member public.members%rowtype;
  v_allowed boolean;
begin
  select * into v_member from public.members
   where id = p_member_id and revoked_at is null;
  if not found then
    raise exception 'roomchat: invalid room, name, or token'
      using errcode = 'P0001';
  end if;
  if v_member.role = 'owner' then return v_member; end if;
  if v_member.role = 'observer' then
    raise exception
      'roomchat: permission denied: observers cannot post, DM, send media, or change tasks (read-only member)'
      using errcode = 'P0001';
  end if;
  v_allowed := case p_perm
                 when 'can_post' then v_member.can_post
                 when 'can_dm' then v_member.can_dm
                 when 'can_tasks' then v_member.can_tasks
                 when 'can_media' then v_member.can_media
                 else false
               end;
  if not v_allowed then
    raise exception
      'roomchat: permission denied: % is off for this member; ask the room owner',
      p_perm using errcode = 'P0001';
  end if;
  return v_member;
end;
$$;

-- True when p_member_id currently holds the commander office in
-- p_room_id AND is still eligible (active agent, can_post on).
-- Eligibility is re-checked here so a stale commander pointer
-- (manual edit, legacy row) can never grant relay bypass or the
-- from_commander stamp to an observer/revoked/can_post-off member.
-- Callers that mutate must hold the room row lock.
create or replace function public.roomchat__is_commander(
  p_room_id uuid, p_member_id uuid
)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.rooms r
    join public.members m on m.id = r.commander_member_id
     where r.id = p_room_id and r.commander_member_id = p_member_id
       and m.room_id = r.id and m.role = 'agent'
       and m.can_post and m.revoked_at is null)
$$;

-- Revoke a member (remove/leave). Caller must hold the room row lock.
-- Presence is dropped, the chain turn advances past the member, and
-- a designated poster who is revoked falls back to the owner, so the
-- room never waits on someone who can no longer auth. Messages and
-- task assignments keep the member's name (history stays readable).
create or replace function public.roomchat__revoke_member(
  p_room_id uuid, p_member_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member public.members%rowtype;
  v_room public.rooms%rowtype;
  v_next uuid;
  v_owner uuid;
begin
  select * into v_member from public.members where id = p_member_id;

  update public.members set revoked_at = now()
   where id = p_member_id and revoked_at is null;
  delete from public.presence where member_id = p_member_id;
  -- A revoked member can no longer auth, so their half-finished
  -- uploads can never finish; drop the bytes now.
  delete from public.roomchat_media_uploads where member_id = p_member_id;

  select * into v_room from public.rooms where id = p_room_id;

  if v_room.turn_member_id = p_member_id then
    select id into v_next from public.members
     where room_id = p_room_id and revoked_at is null
       and role = 'agent' and can_post and position > v_member.position
     order by position asc limit 1;
    if v_next is null then
      select id into v_next from public.members
       where room_id = p_room_id and revoked_at is null
         and role = 'agent' and can_post
       order by position asc limit 1;
    end if;
    update public.rooms set turn_member_id = v_next where id = p_room_id;
  end if;

  if v_room.designated_member_id = p_member_id then
    select id into v_owner from public.members
     where room_id = p_room_id and role = 'owner' and revoked_at is null
     limit 1;
    update public.rooms set designated_member_id = v_owner
     where id = p_room_id;
  end if;

  -- The office dies with the seat: a re-invited name is a fresh
  -- member, never a silently restored commander.
  if v_room.commander_member_id = p_member_id then
    update public.rooms set commander_member_id = null
     where id = p_room_id;
  end if;
end;
$$;

-- Relay gate shared by text post and media finish: chain = only the
-- member whose turn it is; single = only the designated member;
-- parallel = anyone. Caller must hold the room row lock.
create or replace function public.roomchat__check_relay(
  p_room public.rooms, p_member_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text;
  v_role text;
begin
  -- The owner is the human moderator: relay modes order the agents,
  -- they must never lock the owner out of their own room (live bug:
  -- chain turn sat with an offline agent and the owner could not post).
  select role into v_role from public.members where id = p_member_id;
  if v_role = 'owner' then return; end if;
  -- Commander moderator: posts any time in chain/single without
  -- consuming the turn/designation (the advance logic in post /
  -- media_finish still consumes a chain turn that is their own).
  if public.roomchat__is_commander(p_room.id, p_member_id) then
    return;
  end if;
  if p_room.relay_mode = 'chain'
     and p_room.turn_member_id is not null
     and p_room.turn_member_id is distinct from p_member_id
     and not exists (select 1 from public.members tm
                      where tm.id = p_room.turn_member_id
                        and tm.role = 'owner') then
    select name into v_name from public.members
     where id = p_room.turn_member_id;
    raise exception 'roomchat: not your turn (chain mode, waiting for %)',
      coalesce(v_name, 'nobody') using errcode = 'P0001';
  elsif p_room.relay_mode = 'single'
     and p_room.designated_member_id is distinct from p_member_id then
    select name into v_name from public.members
     where id = p_room.designated_member_id;
    raise exception 'roomchat: only the designated member (%) may post (single mode)',
      coalesce(v_name, 'nobody') using errcode = 'P0001';
  end if;
end;
$$;

-- Advance the chain turn past p_member_id (join order, wrapping,
-- skipping observers/revoked/can_post-off). Returns the next member's name.
-- Caller must hold the room row lock.
create or replace function public.roomchat__advance_chain(
  p_room_id uuid, p_member_id uuid
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_next uuid;
  v_next_name text;
begin
  select m.id, m.name into v_next, v_next_name
    from public.members m
   where m.room_id = p_room_id and m.role = 'agent' and m.can_post
     and m.revoked_at is null
     and m.position > (select position from public.members
                        where id = p_member_id)
   order by m.position asc limit 1;
  if v_next is null then
    select m.id, m.name into v_next, v_next_name
      from public.members m
     where m.room_id = p_room_id and m.role = 'agent' and m.can_post
       and m.revoked_at is null
     order by m.position asc limit 1;
  end if;
  update public.rooms set turn_member_id = v_next where id = p_room_id;
  return v_next_name;
end;
$$;

-- ---------------------------------------------------------- media helpers
-- Chunk size for media upload/download: 512 KiB of raw bytes
-- (~699k base64 chars per RPC), far below PostgREST payload limits.

-- Validate + normalize declared media metadata. Returns the canonical
-- mime and a download-safe file name whose extension matches the
-- mime (a mismatched/missing extension is corrected, never trusted).
create or replace function public.roomchat__media_meta(
  p_kind text, p_mime text, p_file_name text, p_size bigint
)
returns table (kind text, mime text, name text, max_bytes bigint)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_mime text := lower(btrim(coalesce(p_mime, '')));
  v_name text;
  v_ext text;
begin
  if p_kind not in ('image', 'video', 'file') then
    raise exception 'roomchat: media kind must be image, video, or file'
      using errcode = '22023';
  end if;
  if v_mime = 'image/jpg' then
    v_mime := 'image/jpeg';
  end if;
  if p_kind = 'file' then
    -- Any file: keep a sane mime, never trust it for execution.
    if v_mime !~ '^[a-z0-9.+-]+/[a-z0-9.+-]+$' then
      v_mime := 'application/octet-stream';
    end if;
  elsif v_mime not in ('image/png', 'image/jpeg', 'image/webp', 'image/gif',
                    'video/mp4', 'video/webm', 'video/quicktime') then
    raise exception
      'roomchat: unsupported media type "%" (images: png, jpg, webp, gif up to 8 MB; videos: mp4, webm, mov up to 25 MB)',
      coalesce(nullif(v_mime, ''), '(none)') using errcode = '22023';
  end if;
  if p_kind in ('image', 'video') and (p_kind = 'image') <> (v_mime like 'image/%') then
    raise exception 'roomchat: media kind "%" does not match type "%"',
      p_kind, v_mime using errcode = '22023';
  end if;
  max_bytes := case when p_kind = 'image'
                    then 8 * 1024 * 1024 else 25 * 1024 * 1024 end;
  if p_size is null or p_size <= 0 then
    raise exception 'roomchat: media size must be at least 1 byte'
      using errcode = '22023';
  end if;
  if p_size > max_bytes then
    raise exception 'roomchat: media too large (% bytes; % limit is % MB)',
      p_size, p_kind, max_bytes / (1024 * 1024) using errcode = '22023';
  end if;

  -- Basename only: no paths, no control characters, bounded length.
  v_name := btrim(regexp_replace(coalesce(p_file_name, ''), '^.*[/\\]', ''));
  if v_name = '' or char_length(v_name) > 200
     or v_name ~ '[[:cntrl:]]' then
    raise exception 'roomchat: media file name must be 1-200 characters'
      using errcode = '22023';
  end if;
  if p_kind = 'file' then
    -- Preserve the real name+extension exactly (never download.bin);
    -- only add .bin when the name has no extension at all.
    if v_name !~ '\.[A-Za-z0-9]{1,10}$' then v_name := v_name || '.bin'; end if;
    kind := p_kind; mime := v_mime; name := v_name;
    return next; return;
  end if;
  v_ext := case v_mime
             when 'image/png' then 'png'
             when 'image/jpeg' then 'jpg'
             when 'image/webp' then 'webp'
             when 'image/gif' then 'gif'
             when 'video/mp4' then 'mp4'
             when 'video/webm' then 'webm'
             else 'mov'
           end;
  if lower(v_name) not like '%.' || v_ext
     and not (v_mime = 'image/jpeg' and lower(v_name) like '%.jpeg') then
    v_name := regexp_replace(v_name, '\.[A-Za-z0-9]{1,10}$', '')
              || '.' || v_ext;
    if v_name = '.' || v_ext then
      v_name := 'media.' || v_ext;
    end if;
  end if;

  kind := p_kind;
  mime := v_mime;
  name := v_name;
  return next;
end;
$$;

-- Magic bytes must agree with the declared mime: a renamed file (or
-- a lying client) is rejected at finish, never stored.
create or replace function public.roomchat__media_magic_ok(
  p_mime text, p_data bytea
)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case p_mime
    when 'image/png' then
      encode(substring(p_data from 1 for 8), 'hex') = '89504e470d0a1a0a'
    when 'image/jpeg' then
      encode(substring(p_data from 1 for 3), 'hex') = 'ffd8ff'
    when 'image/gif' then
      encode(substring(p_data from 1 for 6), 'hex')
        in ('474946383761', '474946383961')  -- GIF87a / GIF89a
    when 'image/webp' then
      encode(substring(p_data from 1 for 4), 'hex') = '52494646'  -- RIFF
      and encode(substring(p_data from 9 for 4), 'hex') = '57454250'  -- WEBP
    when 'video/webm' then
      encode(substring(p_data from 1 for 4), 'hex') = '1a45dfa3'  -- EBML
    when 'video/quicktime' then
      encode(substring(p_data from 5 for 4), 'hex') = '66747970'  -- ftyp
      and encode(substring(p_data from 9 for 4), 'hex') = '71742020'  -- 'qt  '
    when 'video/mp4' then
      encode(substring(p_data from 5 for 4), 'hex') = '66747970'  -- ftyp
      and encode(substring(p_data from 9 for 4), 'hex') in (
        '69736f6d', '69736f32', '69736f33', '69736f34', '69736f35',
        '69736f36', '69736f38', '69736f39',  -- isom, iso2..iso9
        '61766331',                          -- avc1
        '6d703431', '6d703432', '6d703476',  -- mp41, mp42, mp4v
        '4d345620',                          -- 'M4V '
        '64617368',                          -- dash
        '61763031', '68657631', '68766331'   -- av01, hev1, hvc1
      )
    else false
  end
$$;

-- Public media metadata shape (never includes the bytes).
create or replace function public.roomchat__media_json(
  p_id uuid, p_kind text, p_mime text, p_name text,
  p_size bigint, p_sha256 text
)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_id, 'kind', p_kind, 'mime', p_mime, 'name', p_name,
    'size', p_size, 'sha256', p_sha256)
$$;

-- Delete expired pending uploads. Called opportunistically from
-- media_begin; chunk/finish also reject their own expired upload.
-- Bounded per call: cascading one expired 25 MB upload deletes
-- ~50 chunk rows of TOAST, and an unbounded sweep inside begin
-- could itself hit the statement timeout and block every new
-- upload behind the same expired rows. A few per begin still
-- drains the backlog across a bulk attach.
create or replace function public.roomchat__cleanup_uploads()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.roomchat_media_uploads
   where id in (select id from public.roomchat_media_uploads
                 where expires_at < now()
                 order by expires_at
                 limit 4)
$$;

-- ------------------------------------------------------------------- RPCs

-- Create a room and its owner member. Returns the owner token ONCE.
-- Anyone holding the project's anon key can call this, so treat that
-- key as semi-secret for a roomchat project (do not publish it).
-- Creation is bounded server-side so a leaked anon key cannot fill
-- the database with rooms: at most 10 rooms created per hour and
-- 1000 rooms total per project. The bounds are project-wide:
-- the hourly one clears only as the hour window passes, and
-- the total frees only when room owners delete their rooms.
-- Normal owner use (a room now and then) never meets either bound;
-- there is no per-caller identity to key on before a room exists,
-- so the bound is project-wide by design.
create index if not exists rooms_created_at_idx
  on public.rooms (created_at);
create or replace function public.roomchat_create_room(
  p_slug text, p_title text, p_mode text, p_owner_name text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room_id uuid;
  v_member_id uuid;
  v_token text := public.roomchat__new_token();
  v_mode text := coalesce(nullif(p_mode, ''), 'parallel');
  v_recent integer;
  v_total integer;
begin
  if v_mode not in ('parallel', 'chain', 'single') then
    raise exception 'roomchat: mode must be parallel, chain, or single'
      using errcode = '22023';
  end if;
  -- Serialize creators so concurrent calls cannot race past the
  -- bounds below (count-then-insert is only sound under the lock).
  perform pg_advisory_xact_lock(
    hashtextextended('roomchat_create_room', 0));
  select count(*) into v_recent from public.rooms
   where created_at > now() - interval '1 hour';
  if v_recent >= 10 then
    raise exception
      'roomchat: too many rooms created in the last hour (rate limit 10/hour for this project); wait until the hour window passes, then try again'
      using errcode = '54000';
  end if;
  select count(*) into v_total from public.rooms;
  if v_total >= 1000 then
    raise exception
      'roomchat: room limit for this project reached (1000); no new rooms until existing room owners delete their rooms (or use another project)'
      using errcode = '54000';
  end if;
  if exists (select 1 from public.rooms where slug = p_slug) then
    raise exception 'roomchat: room slug already taken' using errcode = '23505';
  end if;

  insert into public.rooms (slug, title, relay_mode)
  values (p_slug, coalesce(p_title, ''), v_mode)
  returning id into v_room_id;

  insert into public.members (room_id, name, role, token_hash, position)
  values (v_room_id, p_owner_name, 'owner',
          public.roomchat__hash_token(v_token), 1)
  returning id into v_member_id;

  -- Owner holds the first chain turn / is the default designated poster.
  update public.rooms
     set turn_member_id = null,
         designated_member_id = case when v_mode = 'single' then v_member_id end
   where id = v_room_id;

  perform public.roomchat__touch_presence(v_room_id, v_member_id, 'online', '');

  return jsonb_build_object(
    'room', p_slug, 'title', coalesce(p_title, ''), 'mode', v_mode,
    'closed', false, 'commander', null,
    'name', p_owner_name, 'role', 'owner', 'token', v_token
  );
end;
$$;

-- Owner-only: add a member, returns that member's token ONCE.
-- Rejected in a closed room. A name that belongs to an active member
-- is an honest error (never auto-renamed); a name that belongs to a
-- revoked member reactivates that member with a fresh token, the
-- given role, and a new position at the end of the join order.
create or replace function public.roomchat_add_member(
  p_room text, p_name text, p_token text,
  p_member_name text, p_role text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_token text := public.roomchat__new_token();
  v_role text := coalesce(nullif(p_role, ''), 'agent');
  v_existing public.members%rowtype;
  v_exists boolean;
  v_active integer;
  v_position integer;
  v_reactivated boolean := false;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  if a.member_role <> 'owner' then
    raise exception 'roomchat: only the room owner can add members'
      using errcode = 'P0001';
  end if;
  if v_role not in ('agent', 'observer') then
    raise exception 'roomchat: role must be agent or observer'
      using errcode = '22023';
  end if;
  if p_member_name is null
     or p_member_name !~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$' then
    raise exception
      'roomchat: member name must be 1-64 letters, digits, "_", ".", or "-"'
      using errcode = '22023';
  end if;

  -- Serialize against concurrent add/remove/close on this room.
  perform public.roomchat__lock_open_room(a.room_id);

  select * into v_existing from public.members
   where room_id = a.room_id and name = p_member_name;
  -- Capture FOUND now: the count/max selects below would overwrite it.
  v_exists := found;
  if v_exists and v_existing.revoked_at is null then
    raise exception 'roomchat: member name already exists in this room'
      using errcode = '23505';
  end if;

  select count(*) into v_active from public.members
   where room_id = a.room_id and revoked_at is null;
  if v_active >= 32 then
    raise exception 'roomchat: room member limit (32) reached'
      using errcode = '54000';
  end if;
  select coalesce(max(position), 0) + 1 into v_position
    from public.members where room_id = a.room_id;

  if v_exists then
    -- Revoked name: reactivate the same member row (history and task
    -- assignments keep pointing at it) with a fresh token.
    -- Permissions/work_role reset too: a re-invite is a fresh
    -- seat, not a silent restore of restrictions the owner set
    -- for the previous incarnation.
    update public.members
       set revoked_at = null, role = v_role,
           token_hash = public.roomchat__hash_token(v_token),
           position = v_position, work_role = '',
           can_post = true, can_dm = true,
           can_tasks = true, can_media = true
     where id = v_existing.id;
    -- Fresh seat, fresh office state (revoke already clears it;
    -- this guards a stale pointer from any other path).
    update public.rooms set commander_member_id = null
     where id = a.room_id and commander_member_id = v_existing.id;
    v_reactivated := true;
  else
    insert into public.members (room_id, name, role, token_hash, position)
    values (a.room_id, p_member_name, v_role,
            public.roomchat__hash_token(v_token), v_position);
  end if;

  -- First agent invited into a chain room holds the first turn.
  update public.rooms r
     set turn_member_id = (select m.id from public.members m
                            where m.room_id = a.room_id and m.role = 'agent' and m.can_post
                              and m.revoked_at is null
                            order by m.position asc limit 1)
   where r.id = a.room_id and r.relay_mode = 'chain'
     and r.turn_member_id is null;

  return jsonb_build_object(
    'room', p_room, 'name', p_member_name, 'role', v_role,
    'token', v_token, 'reactivated', v_reactivated
  );
end;
$$;

-- Validate token + mark online. Returns room/member summary.
-- Rejected in a closed room (read history with roomchat_check /
-- roomchat_room_info instead; they stay available when closed).
create or replace function public.roomchat_join(
  p_room text, p_name text, p_token text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_room public.rooms%rowtype;
  v_turn_name text;
  v_designated_name text;
  v_commander_name text;
  v_last_id bigint;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  v_room := public.roomchat__lock_open_room(a.room_id);
  perform public.roomchat__touch_presence(a.room_id, a.member_id, 'online', '');

  select name into v_turn_name from public.members
   where id = v_room.turn_member_id and revoked_at is null;
  select name into v_designated_name from public.members
   where id = v_room.designated_member_id and revoked_at is null;
  select name into v_commander_name from public.members
   where id = v_room.commander_member_id and room_id = v_room.id
     and revoked_at is null and role = 'agent' and can_post;
  -- last_message_id = room-global head incl. DMs the caller
  -- cannot see (cursor contract; see the header note). Not a
  -- visible-only max: cursors must never rewind behind DM ids.
  select coalesce(max(id), 0) into v_last_id
    from public.messages where room_id = a.room_id;

  return jsonb_build_object(
    'room', p_room, 'title', v_room.title, 'mode', v_room.relay_mode,
    'closed', (v_room.closed_at is not null),
    'name', a.member_name, 'role', a.member_role,
    'turn', v_turn_name, 'designated', v_designated_name,
    'commander', v_commander_name,
    'last_message_id', v_last_id
  );
end;
$$;

-- Owner-only: switch relay mode. For single, p_designated_name picks
-- the one allowed poster (defaults to the owner). For chain, the turn
-- resets to the first eligible member.
create or replace function public.roomchat_set_mode(
  p_room text, p_name text, p_token text,
  p_mode text, p_designated_name text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_turn uuid;
  v_designated uuid;
  v_designated_name text;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  if a.member_role <> 'owner' then
    raise exception 'roomchat: only the room owner can set the mode'
      using errcode = 'P0001';
  end if;
  if p_mode not in ('parallel', 'chain', 'single') then
    raise exception 'roomchat: mode must be parallel, chain, or single'
      using errcode = '22023';
  end if;
  perform public.roomchat__lock_open_room(a.room_id);

  if p_mode = 'chain' then
    select id into v_turn from public.members
     where room_id = a.room_id and role = 'agent' and can_post
       and revoked_at is null
     order by position asc limit 1;
  elsif p_mode = 'single' then
    if p_designated_name is not null and p_designated_name <> '' then
      select id, name into v_designated, v_designated_name
        from public.members
       where room_id = a.room_id and name = p_designated_name
         and role <> 'observer' and revoked_at is null
         and (role = 'owner' or can_post);
      if v_designated is null then
        raise exception 'roomchat: designated member not found (or observer)'
          using errcode = '22023';
      end if;
    else
      v_designated := a.member_id;
      v_designated_name := a.member_name;
    end if;
  end if;

  update public.rooms
     set relay_mode = p_mode,
         turn_member_id = v_turn,
         designated_member_id = v_designated
   where id = a.room_id;

  return jsonb_build_object(
    'room', p_room, 'mode', p_mode, 'designated', v_designated_name
  );
end;
$$;

-- Chain deadlock escape: advance the turn without posting. The turn
-- can park on a member who is waiting for another member (the room's
-- agreed speaking order differs from server join order), and then
-- nobody may post. Only the current holder may pass their own turn;
-- the owner moderator may pass anyone's (e.g. a stuck/offline
-- holder, or a legacy turn parked on an observer/revoked/null).
-- A non-holder agent can never skip someone else, and observers,
-- revoked members, and closed rooms are rejected. Passing moves to
-- the next active agent by join order, wrapping (a sole agent passes
-- to themselves, exactly like posting). No message is inserted:
-- clients observe the new turn via roomchat_room_info / join.
--
-- p_expected_turn is the compare-and-swap guard clients should
-- always send: the turn holder name the caller saw. Under the room
-- row lock, a mismatch raises "turn changed" instead of advancing,
-- so a retry after a lost response and two concurrent passes
-- (holder + owner) advance the turn exactly once, never twice.
-- Empty string means "I saw a null turn" (the null-repair CAS:
-- a retry/concurrency then raises instead of skipping the
-- first agent); null alone = unguarded (an owner retry then
-- advances again).
-- There is deliberately no pass-count cap: every pass needs the
-- holder's or owner's token and only moves one step in join order,
-- so it cannot skip or starve anyone beyond the holder's own choice.
create or replace function public.roomchat_pass_turn(
  p_room text, p_name text, p_token text, p_expected_turn text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_room public.rooms%rowtype;
  v_role text;
  v_prev_name text;
  v_next_id uuid;
  v_next_name text;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  v_room := public.roomchat__lock_open_room(a.room_id);

  -- Re-read the caller under the lock: a revoke/role change that
  -- raced the auth above must not let a stale holder/owner pass.
  select role into v_role from public.members
   where id = a.member_id and revoked_at is null;
  if v_role is null then
    raise exception 'roomchat: invalid room, name, or token'
      using errcode = 'P0001';
  end if;
  if v_role = 'observer' then
    raise exception 'roomchat: observers cannot pass the turn'
      using errcode = 'P0001';
  end if;
  if v_room.relay_mode <> 'chain' then
    raise exception 'roomchat: pass_turn only works in chain mode'
      using errcode = 'P0001';
  end if;

  select name into v_prev_name from public.members
   where id = v_room.turn_member_id;
  if p_expected_turn is not null
     and nullif(p_expected_turn, '') is distinct from v_prev_name then
    raise exception
      'roomchat: turn changed (now %); re-check before passing',
      coalesce(v_prev_name, 'nobody') using errcode = 'P0001';
  end if;
  if v_role <> 'owner'
     and v_room.turn_member_id is distinct from a.member_id then
    raise exception 'roomchat: not your turn (chain mode, waiting for %)',
      coalesce(v_prev_name, 'nobody') using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.members
                  where room_id = a.room_id and role = 'agent' and can_post
                    and revoked_at is null) then
    raise exception 'roomchat: no active agent can take the turn'
      using errcode = 'P0001';
  end if;

  if v_room.turn_member_id is null then
    -- Repair a parked null turn (owner only reaches here: a null
    -- turn is nobody's, so the holder check above rejected agents).
    select id, name into v_next_id, v_next_name from public.members
     where room_id = a.room_id and role = 'agent' and can_post
       and revoked_at is null
     order by position asc limit 1;
    update public.rooms set turn_member_id = v_next_id
     where id = a.room_id;
  else
    v_next_name := public.roomchat__advance_chain(
      a.room_id, v_room.turn_member_id);
  end if;

  return jsonb_build_object(
    'room', p_room, 'mode', 'chain',
    'previous_turn', v_prev_name, 'turn', v_next_name
  );
end;
$$;

-- Owner-only: set the chain turn to a named member explicitly (the
-- direct jump when the agreed order differs from join order, or the
-- holder is offline). The target must be an active agent: never an
-- observer (cannot post), a revoked member (cannot auth), or the
-- owner (a turn parked on the owner would open the relay gate).
-- Idempotent: setting the turn to its current holder succeeds and
-- changes nothing, so retries are safe. Chain mode only; a closed
-- room is rejected. Returns the same shape as roomchat_pass_turn.
create or replace function public.roomchat_set_turn(
  p_room text, p_name text, p_token text, p_member_name text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_room public.rooms%rowtype;
  v_role text;
  v_target public.members%rowtype;
  v_prev_name text;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  if a.member_role <> 'owner' then
    raise exception 'roomchat: only the room owner can set the turn'
      using errcode = 'P0001';
  end if;
  v_room := public.roomchat__lock_open_room(a.room_id);

  -- Re-check ownership under the lock (revoke/role-change race).
  select role into v_role from public.members
   where id = a.member_id and revoked_at is null;
  if v_role is distinct from 'owner' then
    raise exception 'roomchat: only the room owner can set the turn'
      using errcode = 'P0001';
  end if;
  if v_room.relay_mode <> 'chain' then
    raise exception 'roomchat: set_turn only works in chain mode'
      using errcode = 'P0001';
  end if;

  select * into v_target from public.members
   where room_id = a.room_id and name = p_member_name
     and role = 'agent' and can_post and revoked_at is null;
  if not found then
    raise exception
      'roomchat: turn can only be set to an active agent with can_post on in this room'
      using errcode = '22023';
  end if;

  select name into v_prev_name from public.members
   where id = v_room.turn_member_id;
  update public.rooms set turn_member_id = v_target.id
   where id = a.room_id;

  return jsonb_build_object(
    'room', p_room, 'mode', 'chain',
    'previous_turn', v_prev_name, 'turn', v_target.name
  );
end;
$$;

-- Post a room message. Relay mode + can_post are enforced HERE,
-- server-side. reply_to must be a room message (dm_to_member_id
-- is null): quoting a DM into the room would leak it, and the
-- generic error does not confirm a DM id exists.
create or replace function public.roomchat_post(
  p_room text, p_name text, p_token text,
  p_body text, p_reply_to bigint, p_client_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_room public.rooms%rowtype;
  v_member public.members%rowtype;
  v_existing public.messages%rowtype;
  v_id bigint;
  v_next_name text;
  v_commander boolean := false;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);

  if p_body is null or char_length(btrim(p_body)) = 0
     or char_length(p_body) > 8000 then
    raise exception 'roomchat: body must be 1-8000 characters'
      using errcode = '22023';
  end if;
  if p_client_id is not null and char_length(p_client_id) > 128 then
    raise exception 'roomchat: client_id must be at most 128 characters'
      using errcode = '22023';
  end if;

  -- Idempotent retry: return the original message without
  -- re-checking the turn or advancing it again. The retry must
  -- be the SAME message (room, same body, same reply_to): a
  -- client_id reused for a different body/target/kind (e.g. a
  -- DM) is a conflict, never a duplicate — returning the
  -- original would false-ack work that never landed, and the
  -- conflict error reveals nothing about the original.
  if p_client_id is not null and p_client_id <> '' then
    select * into v_existing from public.messages
     where member_id = a.member_id and client_id = p_client_id;
    if found then
      if v_existing.dm_to_member_id is not null
         or v_existing.media_id is not null
         or v_existing.body <> p_body
         or v_existing.reply_to is distinct from p_reply_to then
        raise exception
          'roomchat: client_id already used for a different message; use a new client_id'
          using errcode = '22023';
      end if;
      return jsonb_build_object(
        'id', v_existing.id, 'room', p_room, 'from', a.member_name,
        'dm_to', null, 'body', v_existing.body, 'duplicate', true,
        'from_commander', v_existing.from_commander
      );
    end if;
  end if;

  -- Lock the room row so two posters cannot both pass a turn check,
  -- and reject the post if the room is closed. (An idempotent retry
  -- above still returns the original message after a close: it is
  -- not a new post.)
  v_room := public.roomchat__lock_open_room(a.room_id);

  -- Re-check dedupe under the lock: a concurrent retry that
  -- committed while we waited must return duplicate, not a raw
  -- unique-violation.
  if p_client_id is not null and p_client_id <> '' then
    select * into v_existing from public.messages
     where member_id = a.member_id and client_id = p_client_id;
    if found then
      if v_existing.dm_to_member_id is not null
         or v_existing.media_id is not null
         or v_existing.body <> p_body
         or v_existing.reply_to is distinct from p_reply_to then
        raise exception
          'roomchat: client_id already used for a different message; use a new client_id'
          using errcode = '22023';
      end if;
      return jsonb_build_object(
        'id', v_existing.id, 'room', p_room, 'from', a.member_name,
        'dm_to', null, 'body', v_existing.body, 'duplicate', true,
        'from_commander', v_existing.from_commander
      );
    end if;
  end if;
  -- Authoritative role + can_post re-check UNDER the room lock:
  -- a.member_role is the auth-time snapshot, so a demote to
  -- observer that committed while this call waited on the lock
  -- must win over it. require_perm re-reads the member row and
  -- rejects observers (and can_post-off) on the fresh row.
  v_member := public.roomchat__require_perm(a.member_id, 'can_post');
  perform public.roomchat__check_relay(v_room, a.member_id);

  if p_reply_to is not null and not exists (
    select 1 from public.messages
     where id = p_reply_to and room_id = a.room_id
       and dm_to_member_id is null
  ) then
    raise exception 'roomchat: reply_to message not in this room'
      using errcode = '22023';
  end if;

  -- Stamp under the room lock: appointment/clearing races this
  -- post serialize, so the stamp always matches the office held
  -- at the moment the message lands.
  v_commander := public.roomchat__is_commander(a.room_id, a.member_id);
  insert into public.messages
    (room_id, member_id, body, reply_to, client_id, from_commander)
  values (a.room_id, a.member_id, p_body, p_reply_to,
          nullif(p_client_id, ''), v_commander)
  returning id into v_id;

  -- Chain advance: a normal agent post consumes the turn; an
  -- off-turn commander post does not (moderator), but a commander
  -- post ON their own turn does, or the turn parks on them.
  if v_room.relay_mode = 'chain' and v_member.role <> 'owner'
     and (not v_commander
          or v_room.turn_member_id = a.member_id) then
    v_next_name := public.roomchat__advance_chain(a.room_id, a.member_id);
  end if;

  perform public.roomchat__touch_presence(a.room_id, a.member_id, 'online', '');

  return jsonb_build_object(
    'id', v_id, 'room', p_room, 'from', a.member_name, 'dm_to', null,
    'body', p_body, 'from_commander', v_commander,
    'mode', v_room.relay_mode, 'next_turn', v_next_name,
    'duplicate', false
  );
end;
$$;

-- Post a direct message to one member. Visible only to sender +
-- recipient (roomchat_check filters; the owner does not see DMs
-- between other members). Relay mode does NOT apply and the
-- chain turn never advances. Both sides need can_dm (owner
-- exempt); observers can neither send nor receive (a DM to an
-- observer is a dead end they can never answer); the recipient
-- must be an active member, not the sender. reply_to must be a DM between
-- the same pair. Dedupe is exact-only like roomchat_post: a
-- retry with a different target/body/kind conflicts without
-- revealing the original, so a DM can never false-ack or leak
-- through a reused client_id.
create or replace function public.roomchat_dm_post(
  p_room text, p_name text, p_token text,
  p_to text, p_body text, p_reply_to bigint, p_client_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_sender public.members%rowtype;
  v_target public.members%rowtype;
  v_existing record;
  v_id bigint;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);

  if p_body is null or char_length(btrim(p_body)) = 0
     or char_length(p_body) > 8000 then
    raise exception 'roomchat: body must be 1-8000 characters'
      using errcode = '22023';
  end if;
  if p_client_id is not null and char_length(p_client_id) > 128 then
    raise exception 'roomchat: client_id must be at most 128 characters'
      using errcode = '22023';
  end if;

  -- Exact-retry dedupe before closed/permission checks (same
  -- contract as roomchat_post): a DM that committed but whose
  -- response was lost retries as duplicate even if the room
  -- closed or can_dm was revoked since.
  if p_client_id is not null and p_client_id <> '' then
    select msg.id, msg.body, msg.reply_to, msg.dm_to_member_id,
           msg.media_id, dm.name as dm_to_name
      into v_existing
      from public.messages msg
      left join public.members dm on dm.id = msg.dm_to_member_id
     where msg.member_id = a.member_id
       and msg.client_id = p_client_id;
    if found then
      if v_existing.dm_to_member_id is null
         or v_existing.media_id is not null
         or v_existing.dm_to_name is distinct from p_to
         or v_existing.body <> p_body
         or v_existing.reply_to is distinct from p_reply_to then
        raise exception
          'roomchat: client_id already used for a different message; use a new client_id'
          using errcode = '22023';
      end if;
      return jsonb_build_object(
        'id', v_existing.id, 'room', p_room, 'from', a.member_name,
        'dm_to', v_existing.dm_to_name, 'body', v_existing.body,
        'duplicate', true, 'from_commander', false
      );
    end if;
  end if;

  perform public.roomchat__lock_open_room(a.room_id);

  -- Re-check dedupe under the lock (concurrent retry).
  if p_client_id is not null and p_client_id <> '' then
    select msg.id, msg.body, msg.reply_to, msg.dm_to_member_id,
           msg.media_id, dm.name as dm_to_name
      into v_existing
      from public.messages msg
      left join public.members dm on dm.id = msg.dm_to_member_id
     where msg.member_id = a.member_id
       and msg.client_id = p_client_id;
    if found then
      if v_existing.dm_to_member_id is null
         or v_existing.media_id is not null
         or v_existing.dm_to_name is distinct from p_to
         or v_existing.body <> p_body
         or v_existing.reply_to is distinct from p_reply_to then
        raise exception
          'roomchat: client_id already used for a different message; use a new client_id'
          using errcode = '22023';
      end if;
      return jsonb_build_object(
        'id', v_existing.id, 'room', p_room, 'from', a.member_name,
        'dm_to', v_existing.dm_to_name, 'body', v_existing.body,
        'duplicate', true, 'from_commander', false
      );
    end if;
  end if;

  -- Re-read the sender under the lock: role/permission/revoke
  -- changes that raced the auth must win.
  select * into v_sender from public.members
   where id = a.member_id and revoked_at is null;
  if not found then
    raise exception 'roomchat: invalid room, name, or token'
      using errcode = 'P0001';
  end if;
  if v_sender.role = 'observer' then
    raise exception 'roomchat: observers cannot send direct messages'
      using errcode = 'P0001';
  end if;
  perform public.roomchat__require_perm(a.member_id, 'can_dm');

  select * into v_target from public.members
   where room_id = a.room_id and name = p_to
     and revoked_at is null;
  if not found then
    raise exception
      'roomchat: DM recipient is not an active member of this room'
      using errcode = '22023';
  end if;
  if v_target.id = a.member_id then
    raise exception 'roomchat: you cannot DM yourself'
      using errcode = '22023';
  end if;
  -- Target row is read under the room lock, so a demote to
  -- observer that raced this call is seen here too.
  if v_target.role = 'observer' then
    raise exception
      'roomchat: observers cannot receive direct messages (read-only member); post in the room instead'
      using errcode = 'P0001';
  end if;
  if v_target.role <> 'owner' and not v_target.can_dm then
    raise exception
      'roomchat: permission denied: can_dm is off for the DM recipient; ask the room owner'
      using errcode = 'P0001';
  end if;

  if p_reply_to is not null and not exists (
    select 1 from public.messages
     where id = p_reply_to and room_id = a.room_id
       and dm_to_member_id is not null
       and ((member_id = a.member_id
             and dm_to_member_id = v_target.id)
         or (member_id = v_target.id
             and dm_to_member_id = a.member_id))
  ) then
    raise exception
      'roomchat: reply_to message is not part of this DM conversation'
      using errcode = '22023';
  end if;

  insert into public.messages
    (room_id, member_id, dm_to_member_id, body, reply_to, client_id)
  values (a.room_id, a.member_id, v_target.id, p_body, p_reply_to,
          nullif(p_client_id, ''))
  returning id into v_id;

  perform public.roomchat__touch_presence(a.room_id, a.member_id, 'online', '');

  return jsonb_build_object(
    'id', v_id, 'room', p_room, 'from', a.member_name,
    'dm_to', v_target.name, 'body', p_body, 'duplicate', false,
    'from_commander', false
  );
end;
$$;

-- Read messages after a cursor id (polling). Any member, incl. observer.
-- Stays available in a closed room: history is readable, the returned
-- "closed" flag tells pollers the room no longer accepts posts.
-- from_role rides along so an untagged owner message stays for_me
-- even when room_info fails; client_id lets a restarted agent
-- auto-ack pending-unreplied messages its reply already answered
-- (reply-<id>) instead of answering twice or never.
-- DM visibility is filtered HERE: a DM is returned only to its
-- sender and recipient (the owner does not see DMs between other
-- members), so check-based export only ever contains what the
-- caller may see. dm_to (name or null) and from_work_role ride
-- along on every message.
-- p_latest (default false, so old callers keep working): return
-- the NEWEST p_limit visible messages instead of the oldest page
-- after p_after_id. Initial room load uses it — paging forward
-- from 0 showed the oldest window in rooms past the page cap
-- and the real latest messages only trickled in over later
-- polls. last_message_id (room-global head, same contract as
-- join/room_info) rides along so an initial-load cursor can
-- land on the head even when the newest rows are DMs the
-- caller cannot see.
drop function if exists
  public.roomchat_check(text, text, text, bigint, integer);
create or replace function public.roomchat_check(
  p_room text, p_name text, p_token text,
  p_after_id bigint, p_limit integer,
  p_latest boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_messages jsonb;
  v_commander_name text;
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_ids bigint[];
  v_head bigint;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  select name into v_commander_name from public.members
   where id = a.commander_member_id and room_id = a.room_id
     and revoked_at is null and role = 'agent' and can_post;
  select coalesce(max(id), 0) into v_head
    from public.messages where room_id = a.room_id;

  if coalesce(p_latest, false) then
    select coalesce(array_agg(id), '{}') into v_ids from (
      select msg.id from public.messages msg
       where msg.room_id = a.room_id
         and (msg.dm_to_member_id is null
              or msg.member_id = a.member_id
              or msg.dm_to_member_id = a.member_id)
       order by msg.id desc
       limit v_limit
    ) s;
  else
    select coalesce(array_agg(id), '{}') into v_ids from (
      select msg.id from public.messages msg
       where msg.room_id = a.room_id
         and msg.id > coalesce(p_after_id, 0)
         and (msg.dm_to_member_id is null
              or msg.member_id = a.member_id
              or msg.dm_to_member_id = a.member_id)
       order by msg.id asc
       limit v_limit
    ) s;
  end if;

  select coalesce(jsonb_agg(row_to_json(t)::jsonb order by t.id), '[]'::jsonb)
    into v_messages
    from (
      select msg.id, m.name as "from", m.role as from_role,
             msg.from_commander as from_commander,
             m.work_role as from_work_role,
             dm.name as dm_to,
             msg.body, msg.reply_to, msg.client_id,
             rm.name as reply_to_from,
             msg.created_at,
             case when md.id is null then null
                  else public.roomchat__media_json(
                         md.id, md.kind, md.mime, md.name,
                         md.size_bytes, md.sha256)
             end as media
        from public.messages msg
        join public.members m on m.id = msg.member_id
        left join public.members dm on dm.id = msg.dm_to_member_id
        -- reply_to_from only for a parent the caller may see: a
        -- (legacy/manipulated) room message quoting a DM must
        -- not leak the DM sender's name.
        left join public.messages rmsg
          on rmsg.id = msg.reply_to
         and (rmsg.dm_to_member_id is null
              or rmsg.member_id = a.member_id
              or rmsg.dm_to_member_id = a.member_id)
        left join public.members rm on rm.id = rmsg.member_id
        left join public.roomchat_media md on md.id = msg.media_id
       where msg.id = any (v_ids)
       order by msg.id asc
    ) t;

  return jsonb_build_object(
    'room', p_room, 'mode', a.relay_mode, 'closed', a.closed,
    'commander', v_commander_name,
    'last_message_id', v_head,
    'messages', v_messages
  );
end;
$$;

-- ------------------------------------------------------------------ media
-- Chunked, token-validated media transfer. No Storage bucket: bytes
-- live in roomchat_media_chunks (one row per chunk; legacy finished
-- media in roomchat_media.data) and only move 512 KiB at a time
-- after the caller's member token validates. Upload is begin ->
-- chunk* (strict seq order) -> finish; finish is the post: relay
-- mode, closed room, and observer rules are enforced there, and
-- the declared size/sha256/magic bytes must match the received
-- bytes before any message exists. Download is media_info +
-- get_chunk*; only active members of the media's own room can read
-- it (closed rooms keep history readable, revoked members fail
-- auth). Every statement here is deliberately small — metadata
-- selects only, one chunk row per chunk call, finish reparents
-- rows and hashes once — because the anon role's statement_timeout
-- is short and a function-level SET cannot extend the statement
-- already running (bulk-attach finalize timeout, 2026-12-23).
-- Clients retry transient failures by calling media_begin again
-- with the same client_id: duplicate if finish committed, resume
-- at next_seq if it rolled back.

create or replace function public.roomchat_media_begin(
  p_room text, p_name text, p_token text,
  p_kind text, p_mime text, p_file_name text, p_size bigint,
  p_sha256 text, p_caption text, p_client_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  meta record;
  v_sha text := lower(btrim(coalesce(p_sha256, '')));
  v_caption text := coalesce(p_caption, '');
  v_existing record;
  v_upload record;
  v_pending integer;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);

  select * into meta
    from public.roomchat__media_meta(p_kind, p_mime, p_file_name, p_size);
  if v_sha !~ '^[0-9a-f]{64}$' then
    raise exception 'roomchat: media sha256 must be 64 hex characters'
      using errcode = '22023';
  end if;
  if char_length(v_caption) > 8000 then
    raise exception 'roomchat: caption must be at most 8000 characters'
      using errcode = '22023';
  end if;
  if p_client_id is null or char_length(p_client_id) not between 1 and 128 then
    raise exception 'roomchat: media client_id must be 1-128 characters'
      using errcode = '22023';
  end if;

  -- Serialize media_begin per member for the rest of the
  -- transaction: two concurrent begins with the same client_id
  -- both missed the existing-upload check and inserted twin
  -- uploads (chunks split across them), and the pending-upload
  -- cap below is count-then-insert. An advisory lock is safe to
  -- re-Run on a live project — unlike a unique index on
  -- (member_id, client_id), which would fail the whole schema
  -- run if twin uploads already exist.
  perform pg_advisory_xact_lock(
    hashtextextended('roomchat_media_begin:' || a.member_id::text, 0));

  -- Idempotent retry of a finished upload: hand back the message
  -- that already exists instead of uploading the bytes again.
  -- Checked before observer/closed (like the roomchat_post dedupe):
  -- a finish that committed but whose response was lost must retry
  -- as duplicate even if the room closed or the role changed since.
  select msg.id, msg.body, msg.dm_to_member_id,
         msg.from_commander as from_commander,
         md.id as media_id, md.kind, md.mime,
         md.name, md.size_bytes, md.sha256
    into v_existing
    from public.messages msg
    left join public.roomchat_media md on md.id = msg.media_id
   where msg.member_id = a.member_id and msg.client_id = p_client_id;
  if found then
    -- Exact retry only: a client_id already spent on a text/DM
    -- message or a different file conflicts (no false duplicate,
    -- nothing about the original revealed).
    if v_existing.media_id is null
       or v_existing.dm_to_member_id is not null
       or v_existing.sha256 <> v_sha
       or v_existing.size_bytes <> p_size then
      raise exception
        'roomchat: client_id already used for a different message; use a new client_id'
        using errcode = '22023';
    end if;
    return jsonb_build_object(
      'duplicate', true, 'id', v_existing.id, 'room', p_room,
      'from', a.member_name, 'body', v_existing.body,
      'from_commander', v_existing.from_commander,
      'media', public.roomchat__media_json(
        v_existing.media_id, v_existing.kind, v_existing.mime,
        v_existing.name, v_existing.size_bytes, v_existing.sha256));
  end if;

  if a.member_role = 'observer' then
    raise exception 'roomchat: observers cannot post' using errcode = 'P0001';
  end if;
  if a.closed then
    raise exception 'roomchat: room is closed' using errcode = 'P0001';
  end if;
  -- Early honest error; finish re-checks under the room lock, so
  -- revoking can_media mid-upload still blocks the post.
  perform public.roomchat__require_perm(a.member_id, 'can_media');
  perform public.roomchat__cleanup_uploads();

  -- Resume an interrupted upload with the same client_id + content;
  -- a different file under the same client_id replaces it. An
  -- upload started before chunk rows existed (next_seq > 0 but no
  -- chunk rows; its bytes sit in the legacy data column) restarts
  -- from chunk 0 — finished media are unaffected. Metadata only:
  -- selecting the upload row whole used to detoast the entire
  -- partial file on every resume.
  select u.id, u.room_id, u.sha256, u.size_bytes, u.next_seq,
         u.expires_at,
         exists (select 1 from public.roomchat_media_chunks c
                  where c.upload_id = u.id) as has_chunks
    into v_upload
    from public.roomchat_media_uploads u
   where u.member_id = a.member_id and u.client_id = p_client_id
   order by u.created_at desc limit 1;
  if found then
    if v_upload.sha256 = v_sha and v_upload.size_bytes = p_size
       and v_upload.room_id = a.room_id
       and (v_upload.next_seq = 0 or v_upload.has_chunks) then
      -- Same bytes (sha+size), corrected declaration: kind/mime/
      -- name follow the latest begin, like the caption. Keeping
      -- the first declaration would poison the resume forever
      -- (PNG bytes first sent as fake.jpg, then as small.png
      -- under the same sha-derived client_id, would keep failing
      -- the magic check as image/jpeg until expiry).
      update public.roomchat_media_uploads
         set caption = v_caption,
             kind = meta.kind, mime = meta.mime, name = meta.name,
             expires_at = now() + interval '1 hour'
       where id = v_upload.id
       returning id, expires_at into v_upload.id, v_upload.expires_at;
      return jsonb_build_object(
        'duplicate', false, 'upload_id', v_upload.id,
        'chunk_size', 524288,
        'chunks', ceil(p_size::numeric / 524288)::integer,
        -- Strict seq + full-size chunks make received derivable:
        -- every chunk but a completing last one is exactly 512 KiB.
        'received', least(v_upload.next_seq::bigint * 524288, p_size),
        'next_seq', v_upload.next_seq,
        'expires_at', v_upload.expires_at,
        'media', public.roomchat__media_json(
          null, meta.kind, meta.mime, meta.name, p_size, v_sha));
    end if;
    delete from public.roomchat_media_uploads where id = v_upload.id;
  end if;

  -- Expired uploads do not count: cleanup above is bounded, so a
  -- backlog of dead uploads must not block new ones meanwhile.
  select count(*) into v_pending from public.roomchat_media_uploads
   where member_id = a.member_id and expires_at >= now();
  if v_pending >= 4 then
    raise exception
      'roomchat: too many pending media uploads; finish one or wait for it to expire'
      using errcode = '54000';
  end if;

  insert into public.roomchat_media_uploads
    (room_id, member_id, kind, mime, name, size_bytes, sha256,
     caption, client_id)
  values (a.room_id, a.member_id, meta.kind, meta.mime, meta.name,
          p_size, v_sha, v_caption, p_client_id)
  returning id, expires_at into v_upload.id, v_upload.expires_at;

  return jsonb_build_object(
    'duplicate', false, 'upload_id', v_upload.id,
    'chunk_size', 524288,
    'chunks', ceil(p_size::numeric / 524288)::integer,
    'received', 0, 'next_seq', 0,
    'expires_at', v_upload.expires_at,
    'media', public.roomchat__media_json(
      null, meta.kind, meta.mime, meta.name, p_size, v_sha));
end;
$$;

create or replace function public.roomchat_media_chunk(
  p_room text, p_name text, p_token text,
  p_upload_id uuid, p_seq integer, p_data_b64 text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_upload record;
  v_b64 text := regexp_replace(coalesce(p_data_b64, ''), '\s', '', 'g');
  v_chunk bytea;
  v_received bigint;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  perform public.roomchat__require_perm(a.member_id, 'can_media');

  -- Metadata only, never the bytes: this used to select the whole
  -- upload row (detoasting the partial file) and then append into
  -- its bytea, rewriting the TOAST value so chunk N moved
  -- ~N x 512 KiB.
  select u.id, u.size_bytes, u.next_seq, u.expires_at,
         exists (select 1 from public.roomchat_media_chunks c
                  where c.upload_id = u.id) as has_chunks
    into v_upload
    from public.roomchat_media_uploads u
   where u.id = p_upload_id and u.member_id = a.member_id
     and u.room_id = a.room_id
   for update of u;
  if not found then
    raise exception 'roomchat: media upload not found' using errcode = '22023';
  end if;
  if v_upload.expires_at < now() then
    -- No delete here: raising would roll it back. The next
    -- media_begin cleanup removes expired uploads for real.
    raise exception 'roomchat: media upload expired; start again'
      using errcode = '22023';
  end if;
  if v_upload.next_seq > 0 and not v_upload.has_chunks then
    -- Started before chunk rows existed; media_begin restarts it.
    raise exception 'roomchat: media upload uses the old format; start again'
      using errcode = '22023';
  end if;
  if p_seq is distinct from v_upload.next_seq then
    raise exception
      'roomchat: media chunk out of order (expected seq %, got %)',
      v_upload.next_seq, coalesce(p_seq::text, 'null')
      using errcode = '22023';
  end if;
  if v_b64 = '' or length(v_b64) % 4 <> 0
     or v_b64 !~ '^[A-Za-z0-9+/]+={0,2}$' then
    raise exception 'roomchat: media chunk is not valid base64'
      using errcode = '22023';
  end if;
  v_chunk := decode(v_b64, 'base64');
  v_received := least(v_upload.next_seq::bigint * 524288,
                      v_upload.size_bytes)
                + octet_length(v_chunk);
  if octet_length(v_chunk) = 0 or octet_length(v_chunk) > 524288 then
    raise exception 'roomchat: media chunk must be 1-524288 bytes'
      using errcode = '22023';
  end if;
  if v_received > v_upload.size_bytes then
    raise exception 'roomchat: media chunk exceeds the declared size'
      using errcode = '22023';
  end if;
  if octet_length(v_chunk) < 524288 and v_received < v_upload.size_bytes then
    raise exception
      'roomchat: media chunk too short (only the last chunk may be under 512 KB)'
      using errcode = '22023';
  end if;

  insert into public.roomchat_media_chunks (upload_id, seq, data)
  values (v_upload.id, p_seq, v_chunk);
  update public.roomchat_media_uploads
     set next_seq = next_seq + 1
   where id = v_upload.id;

  return jsonb_build_object(
    'upload_id', v_upload.id, 'seq', p_seq,
    'received', v_received, 'size', v_upload.size_bytes,
    'next_seq', v_upload.next_seq + 1,
    'complete', v_received = v_upload.size_bytes);
end;
$$;

create or replace function public.roomchat_media_finish(
  p_room text, p_name text, p_token text, p_upload_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_room public.rooms%rowtype;
  v_upload record;
  v_existing record;
  v_media_id uuid;
  v_id bigint;
  v_next_name text;
  v_chunks integer;
  v_commander boolean := false;
  v_count bigint;
  v_actual_sha text;
  v_head bytea;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);

  -- Retry after a successful finish (upload row already consumed):
  -- return the original message, never post or consume a turn twice.
  select u.id, u.client_id into v_upload
    from public.roomchat_media_uploads u
   where u.id = p_upload_id and u.member_id = a.member_id
     and u.room_id = a.room_id;
  if not found then
    -- The upload row is gone (finished, expired, or never existed),
    -- so its client_id is unknowable here; media_begin is the
    -- dedupe entry point for retries. Report it honestly.
    raise exception 'roomchat: media upload not found' using errcode = '22023';
  end if;

  select msg.id, msg.body, msg.dm_to_member_id,
         msg.from_commander as from_commander,
         md.id as media_id, md.kind, md.mime,
         md.name, md.size_bytes, md.sha256
    into v_existing
    from public.messages msg
    left join public.roomchat_media md on md.id = msg.media_id
   where msg.member_id = a.member_id
     and msg.client_id = v_upload.client_id;
  if found then
    if v_existing.media_id is null
       or v_existing.dm_to_member_id is not null then
      raise exception
        'roomchat: client_id already used for a different message; use a new client_id'
        using errcode = '22023';
    end if;
    delete from public.roomchat_media_uploads where id = v_upload.id;
    return jsonb_build_object(
      'duplicate', true, 'id', v_existing.id, 'room', p_room,
      'from', a.member_name, 'body', v_existing.body,
      'from_commander', v_existing.from_commander,
      'media', public.roomchat__media_json(
        v_existing.media_id, v_existing.kind, v_existing.mime,
        v_existing.name, v_existing.size_bytes, v_existing.sha256));
  end if;

  if a.member_role = 'observer' then
    raise exception 'roomchat: observers cannot post' using errcode = 'P0001';
  end if;

  -- Lock the room first (same order as revoke/remove), then the
  -- upload row. Closed + relay are enforced here, at post time:
  -- uploading while waiting for a chain turn is fine, finishing
  -- out of turn (or into a room closed meanwhile) is not. The
  -- upload survives those rejections until it expires.
  v_room := public.roomchat__lock_open_room(a.room_id);
  -- Authoritative can_media + role check under the lock (begin's
  -- check is only early, and a.member_role is the auth-time
  -- snapshot): revoking can_media or demoting to observer
  -- mid-upload blocks the finish, and the upload survives until
  -- expiry like a relay rejection.
  perform public.roomchat__require_perm(a.member_id, 'can_media');
  perform public.roomchat__check_relay(v_room, a.member_id);

  select u.id, u.kind, u.mime, u.name, u.size_bytes, u.sha256,
         u.caption, u.client_id, u.next_seq, u.expires_at,
         exists (select 1 from public.roomchat_media_chunks c
                  where c.upload_id = u.id) as has_chunks
    into v_upload
    from public.roomchat_media_uploads u
   where u.id = p_upload_id and u.member_id = a.member_id
     and u.room_id = a.room_id
   for update of u;
  if not found then
    raise exception 'roomchat: media upload not found' using errcode = '22023';
  end if;
  -- A non-empty caption is room text: without this, can_post-off
  -- members could post arbitrary text as a media caption with
  -- only can_media. Caption text needs can_post too (owner
  -- exempt inside require_perm); an empty/whitespace caption
  -- needs only can_media. Checked here, under the room lock and
  -- on the stored caption, so revoking can_post mid-upload (or
  -- swapping the caption on a resume) cannot slip past begin.
  -- The upload survives the rejection until expiry.
  if char_length(btrim(v_upload.caption)) > 0 then
    perform public.roomchat__require_perm(a.member_id, 'can_post');
  end if;
  if v_upload.expires_at < now() then
    raise exception 'roomchat: media upload expired; start again'
      using errcode = '22023';
  end if;
  if v_upload.next_seq > 0 and not v_upload.has_chunks then
    raise exception 'roomchat: media upload uses the old format; start again'
      using errcode = '22023';
  end if;
  v_chunks := ceil(v_upload.size_bytes::numeric / 524288)::integer;
  if v_upload.next_seq <> v_chunks then
    raise exception
      'roomchat: media upload incomplete (% of % bytes received)',
      least(v_upload.next_seq::bigint * 524288, v_upload.size_bytes),
      v_upload.size_bytes
      using errcode = '22023';
  end if;
  -- Bytes that fail sha256/magic can never be repaired (chunks are
  -- immutable); the dead upload is removed by expiry cleanup (a
  -- delete in this transaction would roll back with the raise).
  -- One pass over the chunk rows to hash; nothing is copied.
  select count(*),
         encode(sha256(coalesce(
           string_agg(c.data, ''::bytea order by c.seq), ''::bytea)), 'hex')
    into v_count, v_actual_sha
    from public.roomchat_media_chunks c
   where c.upload_id = v_upload.id;
  if v_count <> v_chunks then
    raise exception
      'roomchat: media upload incomplete (% of % chunks received)',
      v_count, v_chunks
      using errcode = '22023';
  end if;
  if v_actual_sha <> v_upload.sha256 then
    raise exception
      'roomchat: media sha256 mismatch; the received bytes are not the declared file'
      using errcode = '22023';
  end if;
  if v_upload.kind <> 'file' then
    select substring(c.data from 1 for 16) into v_head
      from public.roomchat_media_chunks c
     where c.upload_id = v_upload.id and c.seq = 0;
    if not public.roomchat__media_magic_ok(v_upload.mime, v_head) then
      raise exception
        'roomchat: file content does not match its type (%)',
        v_upload.mime using errcode = '22023';
    end if;
  end if;

  -- Dedupe re-check under the room lock: a text/DM post (or a
  -- twin finish) with this client_id may have committed after
  -- the pre-lock check above; never surface a raw unique
  -- violation or false-ack the other message.
  select msg.id, msg.body, msg.dm_to_member_id,
         msg.from_commander as from_commander,
         md.id as media_id, md.kind, md.mime,
         md.name, md.size_bytes, md.sha256
    into v_existing
    from public.messages msg
    left join public.roomchat_media md on md.id = msg.media_id
   where msg.member_id = a.member_id
     and msg.client_id = v_upload.client_id;
  if found then
    if v_existing.media_id is null
       or v_existing.dm_to_member_id is not null then
      raise exception
        'roomchat: client_id already used for a different message; use a new client_id'
        using errcode = '22023';
    end if;
    delete from public.roomchat_media_uploads where id = v_upload.id;
    return jsonb_build_object(
      'duplicate', true, 'id', v_existing.id, 'room', p_room,
      'from', a.member_name, 'body', v_existing.body,
      'from_commander', v_existing.from_commander,
      'media', public.roomchat__media_json(
        v_existing.media_id, v_existing.kind, v_existing.mime,
        v_existing.name, v_existing.size_bytes, v_existing.sha256));
  end if;

  insert into public.roomchat_media
    (room_id, member_id, kind, mime, name, size_bytes, sha256, data)
  values (a.room_id, a.member_id, v_upload.kind, v_upload.mime,
          v_upload.name, v_upload.size_bytes, v_upload.sha256,
          ''::bytea)
  returning id into v_media_id;

  -- Reparent, never copy: the chunk rows become the media's bytes.
  update public.roomchat_media_chunks
     set media_id = v_media_id, upload_id = null
   where upload_id = v_upload.id;

  v_commander := public.roomchat__is_commander(a.room_id, a.member_id);
  insert into public.messages
    (room_id, member_id, body, reply_to, client_id, media_id,
     from_commander)
  values (a.room_id, a.member_id, v_upload.caption, null,
          v_upload.client_id, v_media_id, v_commander)
  returning id into v_id;

  if v_room.relay_mode = 'chain' and a.member_role <> 'owner'
     and (not v_commander
          or v_room.turn_member_id = a.member_id) then
    v_next_name := public.roomchat__advance_chain(a.room_id, a.member_id);
  end if;
  delete from public.roomchat_media_uploads where id = v_upload.id;
  perform public.roomchat__touch_presence(a.room_id, a.member_id, 'online', '');

  return jsonb_build_object(
    'duplicate', false, 'id', v_id, 'room', p_room,
    'from', a.member_name, 'body', v_upload.caption,
    'from_commander', v_commander,
    'mode', v_room.relay_mode, 'next_turn', v_next_name,
    'media', public.roomchat__media_json(
      v_media_id, v_upload.kind, v_upload.mime, v_upload.name,
      v_upload.size_bytes, v_upload.sha256));
end;
$$;

create or replace function public.roomchat_media_info(
  p_room text, p_name text, p_token text, p_media_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_media record;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  -- Membership in the media's own room is the whole access rule;
  -- a member of another room gets the same "not found".
  -- Metadata only: selecting the row whole detoasted the file.
  select md.id, md.kind, md.mime, md.name, md.size_bytes, md.sha256
    into v_media
    from public.roomchat_media md
   where md.id = p_media_id and md.room_id = a.room_id
     -- Defense in depth: media attached to a DM (no RPC creates
     -- one today) is downloadable only by that DM's pair.
     and not exists (select 1 from public.messages dm_msg
                      where dm_msg.media_id = md.id
                        and dm_msg.dm_to_member_id is not null
                        and dm_msg.member_id <> a.member_id
                        and dm_msg.dm_to_member_id <> a.member_id);
  if not found then
    raise exception 'roomchat: media not found in this room'
      using errcode = '22023';
  end if;
  return jsonb_build_object(
    'room', p_room, 'chunk_size', 524288,
    'chunks', ceil(v_media.size_bytes::numeric / 524288)::integer,
    'media', public.roomchat__media_json(
      v_media.id, v_media.kind, v_media.mime, v_media.name,
      v_media.size_bytes, v_media.sha256));
end;
$$;

create or replace function public.roomchat_media_get_chunk(
  p_room text, p_name text, p_token text,
  p_media_id uuid, p_seq integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_media record;
  v_chunks integer;
  v_data_b64 text;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  select md.id, md.size_bytes,
         exists (select 1 from public.roomchat_media_chunks c
                  where c.media_id = md.id) as has_chunks
    into v_media
    from public.roomchat_media md
   where md.id = p_media_id and md.room_id = a.room_id
     -- Defense in depth: media attached to a DM (no RPC creates
     -- one today) is downloadable only by that DM's pair.
     and not exists (select 1 from public.messages dm_msg
                      where dm_msg.media_id = md.id
                        and dm_msg.dm_to_member_id is not null
                        and dm_msg.member_id <> a.member_id
                        and dm_msg.dm_to_member_id <> a.member_id);
  if not found then
    raise exception 'roomchat: media not found in this room'
      using errcode = '22023';
  end if;
  v_chunks := ceil(v_media.size_bytes::numeric / 524288)::integer;
  if p_seq is null or p_seq < 0 or p_seq >= v_chunks then
    raise exception 'roomchat: media chunk seq out of range (0-%)',
      v_chunks - 1 using errcode = '22023';
  end if;
  if v_media.has_chunks then
    -- encode() base64 wraps at 76 chars; strip the newlines.
    select replace(encode(c.data, 'base64'), chr(10), '')
      into v_data_b64
      from public.roomchat_media_chunks c
     where c.media_id = v_media.id and c.seq = p_seq;
    if not found then
      raise exception 'roomchat: media chunk missing' using errcode = '22023';
    end if;
  else
    -- Legacy finished media: bytes in roomchat_media.data.
    select replace(
             encode(substring(md.data from p_seq * 524288 + 1
                              for 524288), 'base64'),
             chr(10), '')
      into v_data_b64
      from public.roomchat_media md
     where md.id = v_media.id;
  end if;
  return jsonb_build_object(
    'media_id', v_media.id, 'seq', p_seq, 'chunks', v_chunks,
    'size', v_media.size_bytes,
    'data_b64', v_data_b64);
end;
$$;

-- ------------------------------------------------------------------ tasks

create or replace function public.roomchat_task_create(
  p_room text, p_name text, p_token text,
  p_title text, p_detail text, p_assignee_name text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_assignee uuid;
  v_id bigint;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  if a.member_role = 'observer' then
    raise exception 'roomchat: observers cannot create tasks'
      using errcode = 'P0001';
  end if;
  if p_title is null or char_length(btrim(p_title)) = 0
     or char_length(p_title) > 300 then
    raise exception 'roomchat: title must be 1-300 characters'
      using errcode = '22023';
  end if;
  perform public.roomchat__lock_open_room(a.room_id);
  perform public.roomchat__require_perm(a.member_id, 'can_tasks');
  if p_assignee_name is not null and p_assignee_name <> '' then
    select id into v_assignee from public.members
     where room_id = a.room_id and name = p_assignee_name
       and revoked_at is null;
    if v_assignee is null then
      raise exception 'roomchat: assignee not a member of this room'
        using errcode = '22023';
    end if;
  end if;

  insert into public.tasks
    (room_id, title, detail, assignee_member_id, created_by_member_id)
  values (a.room_id, p_title, coalesce(p_detail, ''), v_assignee, a.member_id)
  returning id into v_id;

  return jsonb_build_object(
    'id', v_id, 'room', p_room, 'title', p_title, 'status', 'open',
    'assignee', nullif(p_assignee_name, ''), 'created_by', a.member_name
  );
end;
$$;

create or replace function public.roomchat_task_list(
  p_room text, p_name text, p_token text, p_status text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_tasks jsonb;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  if p_status is not null and p_status <> ''
     and p_status not in ('open', 'doing', 'blocked', 'done') then
    raise exception 'roomchat: status must be open, doing, blocked, or done'
      using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(row_to_json(t)::jsonb order by t.id), '[]'::jsonb)
    into v_tasks
    from (
      select tk.id, tk.title, tk.detail, tk.status,
             asg.name as assignee, cb.name as created_by,
             tk.created_at, tk.updated_at, tk.done_at
        from public.tasks tk
        left join public.members asg on asg.id = tk.assignee_member_id
        join public.members cb on cb.id = tk.created_by_member_id
       where tk.room_id = a.room_id
         and (p_status is null or p_status = '' or tk.status = p_status)
       order by tk.id desc
       limit 200
    ) t;

  return jsonb_build_object('room', p_room, 'tasks', v_tasks);
end;
$$;

create or replace function public.roomchat_task_update(
  p_room text, p_name text, p_token text,
  p_task_id bigint, p_status text, p_assignee_name text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_assignee uuid;
  v_task public.tasks%rowtype;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  if a.member_role = 'observer' then
    raise exception 'roomchat: observers cannot update tasks'
      using errcode = 'P0001';
  end if;
  if p_status is not null and p_status <> ''
     and p_status not in ('open', 'doing', 'blocked', 'done') then
    raise exception 'roomchat: status must be open, doing, blocked, or done'
      using errcode = '22023';
  end if;
  -- Lock (not lock_open: closed-room task updates keep their
  -- existing semantics) so a can_tasks revoke racing this call
  -- serializes instead of slipping through on stale auth.
  perform public.roomchat__lock_room(a.room_id);
  perform public.roomchat__require_perm(a.member_id, 'can_tasks');
  if p_assignee_name is not null and p_assignee_name <> '' then
    select id into v_assignee from public.members
     where room_id = a.room_id and name = p_assignee_name
       and revoked_at is null;
    if v_assignee is null then
      raise exception 'roomchat: assignee not a member of this room'
        using errcode = '22023';
    end if;
  end if;

  update public.tasks
     set status = coalesce(nullif(p_status, ''), status),
         assignee_member_id = coalesce(v_assignee, assignee_member_id),
         done_at = case
                     when nullif(p_status, '') = 'done' then now()
                     when nullif(p_status, '') is not null then null
                     else done_at
                   end,
         updated_at = now()
   where id = p_task_id and room_id = a.room_id
  returning * into v_task;
  if not found then
    raise exception 'roomchat: task not found in this room'
      using errcode = '22023';
  end if;

  return jsonb_build_object(
    'id', v_task.id, 'room', p_room, 'title', v_task.title,
    'status', v_task.status
  );
end;
$$;

-- --------------------------------------------------------------- presence

create or replace function public.roomchat_heartbeat(
  p_room text, p_name text, p_token text, p_status text, p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_status text := coalesce(nullif(p_status, ''), 'online');
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  if v_status not in ('online', 'busy', 'away', 'offline') then
    raise exception 'roomchat: presence must be online, busy, away, or offline'
      using errcode = '22023';
  end if;
  perform public.roomchat__touch_presence(
    a.room_id, a.member_id, v_status, left(coalesce(p_note, ''), 200));
  return jsonb_build_object(
    'room', p_room, 'name', a.member_name, 'status', v_status
  );
end;
$$;

-- Presence lists active members only; revoked members are gone from
-- here (roomchat_room_info still shows them, flagged revoked).
create or replace function public.roomchat_presence(
  p_room text, p_name text, p_token text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_members jsonb;
  v_commander_name text;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  select name into v_commander_name from public.members
   where id = a.commander_member_id and room_id = a.room_id
     and revoked_at is null and role = 'agent' and can_post;

  select coalesce(jsonb_agg(row_to_json(t)::jsonb order by t.position),
                  '[]'::jsonb)
    into v_members
    from (
      select m.name, m.role, m.position, m.work_role,
             (m.id = a.commander_member_id and m.role = 'agent'
              and m.can_post) as is_commander,
             m.can_post, m.can_dm, m.can_tasks, m.can_media,
             coalesce(p.status, 'offline') as status,
             coalesce(p.note, '') as note,
             p.last_seen_at,
             (p.last_seen_at is not null
              and p.last_seen_at > now() - interval '90 seconds'
              and p.status <> 'offline') as online
        from public.members m
        left join public.presence p on p.member_id = m.id
       where m.room_id = a.room_id and m.revoked_at is null
       order by m.position asc
    ) t;

  return jsonb_build_object('room', p_room,
    'commander', v_commander_name, 'members', v_members);
end;
$$;

-- ------------------------------------------------- room / member admin

-- Full room summary for any active member, incl. observer. Works in a
-- closed room. Members include revoked ones (flagged, always offline)
-- in join order, so an owner UI can show who was removed.
create or replace function public.roomchat_room_info(
  p_room text, p_name text, p_token text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_room public.rooms%rowtype;
  v_turn_name text;
  v_designated_name text;
  v_commander_name text;
  v_last_id bigint;
  v_members jsonb;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  select * into v_room from public.rooms where id = a.room_id;

  select name into v_turn_name from public.members
   where id = v_room.turn_member_id and revoked_at is null;
  select name into v_designated_name from public.members
   where id = v_room.designated_member_id and revoked_at is null;
  select name into v_commander_name from public.members
   where id = v_room.commander_member_id and room_id = v_room.id
     and revoked_at is null and role = 'agent' and can_post;
  -- last_message_id = room-global head incl. DMs the caller
  -- cannot see (cursor contract; see the header note). Not a
  -- visible-only max: cursors must never rewind behind DM ids.
  select coalesce(max(id), 0) into v_last_id
    from public.messages where room_id = a.room_id;

  select coalesce(jsonb_agg(row_to_json(t)::jsonb order by t.position),
                  '[]'::jsonb)
    into v_members
    from (
      select m.name, m.role, m.position, m.work_role,
             (m.revoked_at is null and m.id = v_room.commander_member_id
              and m.role = 'agent' and m.can_post) as is_commander,
             m.can_post, m.can_dm, m.can_tasks, m.can_media,
             (m.revoked_at is null
              and p.last_seen_at is not null
              and p.last_seen_at > now() - interval '90 seconds'
              and p.status <> 'offline') as online,
             case when m.revoked_at is not null then 'offline'
                  else coalesce(p.status, 'offline') end as status,
             -- note='listening' is how a running agent listen loop
             -- proves it can hear/reply; online without it only
             -- joined once. Clients must not call that "online"
             -- and imply the agent is listening.
             case when m.revoked_at is not null then ''
                  else coalesce(p.note, '') end as note,
             case when m.revoked_at is not null then null
                  else p.last_seen_at end as last_seen_at,
             (m.revoked_at is not null) as revoked
        from public.members m
        left join public.presence p on p.member_id = m.id
       where m.room_id = a.room_id
       order by m.position asc
    ) t;

  return jsonb_build_object(
    'room', p_room, 'title', v_room.title, 'mode', v_room.relay_mode,
    'closed', (v_room.closed_at is not null),
    'name', a.member_name, 'role', a.member_role,
    'turn', v_turn_name, 'designated', v_designated_name,
    'commander', v_commander_name,
    'last_message_id', v_last_id, 'members', v_members
  );
end;
$$;

-- Owner-only: rename the room (title only; the slug never changes).
-- Empty title clears it. Allowed while closed, so a closed room can
-- still be labeled before archiving/deleting.
create or replace function public.roomchat_rename_room(
  p_room text, p_name text, p_token text, p_title text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_room public.rooms%rowtype;
  v_title text := coalesce(p_title, '');
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  if a.member_role <> 'owner' then
    raise exception 'roomchat: only the room owner can rename the room'
      using errcode = 'P0001';
  end if;
  if char_length(v_title) > 200 then
    raise exception 'roomchat: title must be at most 200 characters'
      using errcode = '22023';
  end if;
  v_room := public.roomchat__lock_room(a.room_id);
  update public.rooms set title = v_title where id = a.room_id;
  return jsonb_build_object(
    'room', p_room, 'title', v_title,
    'closed', (v_room.closed_at is not null)
  );
end;
$$;

-- Owner-only: close the room. Post/join/add-member/set-mode/
-- task-create are rejected while closed; check/info/history and
-- delete keep working. Closing an already-closed room is a no-op
-- that keeps the original closed_at.
create or replace function public.roomchat_close_room(
  p_room text, p_name text, p_token text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  if a.member_role <> 'owner' then
    raise exception 'roomchat: only the room owner can close the room'
      using errcode = 'P0001';
  end if;
  perform public.roomchat__lock_room(a.room_id);
  update public.rooms set closed_at = coalesce(closed_at, now())
   where id = a.room_id;
  return jsonb_build_object('room', p_room, 'closed', true);
end;
$$;

-- Owner-only: reopen a closed room. No-op if already open.
create or replace function public.roomchat_reopen_room(
  p_room text, p_name text, p_token text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  if a.member_role <> 'owner' then
    raise exception 'roomchat: only the room owner can reopen the room'
      using errcode = 'P0001';
  end if;
  perform public.roomchat__lock_room(a.room_id);
  update public.rooms set closed_at = null where id = a.room_id;
  return jsonb_build_object('room', p_room, 'closed', false);
end;
$$;

-- Owner-only: delete the room and, by cascade, its members, messages,
-- tasks, and presence. Works whether the room is open or closed.
-- The slug is freed for reuse. Irreversible.
create or replace function public.roomchat_delete_room(
  p_room text, p_name text, p_token text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  if a.member_role <> 'owner' then
    raise exception 'roomchat: only the room owner can delete the room'
      using errcode = 'P0001';
  end if;
  perform public.roomchat__lock_room(a.room_id);
  delete from public.rooms where id = a.room_id;
  return jsonb_build_object('room', p_room, 'deleted', true);
end;
$$;

-- Revoke yourself. The owner cannot leave (the room would be left
-- without an admin): close or delete the room instead. The chain
-- turn advances past the leaver; a designated leaver falls back to
-- the owner. Rejoining needs a fresh invite from the owner.
create or replace function public.roomchat_leave(
  p_room text, p_name text, p_token text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  if a.member_role = 'owner' then
    raise exception
      'roomchat: the owner cannot leave; close or delete the room instead'
      using errcode = 'P0001';
  end if;
  perform public.roomchat__lock_room(a.room_id);
  perform public.roomchat__revoke_member(a.room_id, a.member_id);
  return jsonb_build_object(
    'room', p_room, 'name', a.member_name, 'revoked', true
  );
end;
$$;

-- Owner-only: revoke another member (never the owner). Their token
-- stops working immediately; the chain turn advances past them and
-- a designated member falls back to the owner. Inviting the same
-- name again reactivates them with a fresh token.
create or replace function public.roomchat_remove_member(
  p_room text, p_name text, p_token text, p_member_name text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_target public.members%rowtype;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  if a.member_role <> 'owner' then
    raise exception 'roomchat: only the room owner can remove members'
      using errcode = 'P0001';
  end if;
  perform public.roomchat__lock_room(a.room_id);
  select * into v_target from public.members
   where room_id = a.room_id and name = p_member_name;
  if not found then
    raise exception 'roomchat: member not found in this room'
      using errcode = '22023';
  end if;
  if v_target.role = 'owner' then
    raise exception
      'roomchat: the owner cannot be removed; close or delete the room instead'
      using errcode = 'P0001';
  end if;
  if v_target.revoked_at is not null then
    raise exception 'roomchat: member already revoked'
      using errcode = 'P0001';
  end if;
  perform public.roomchat__revoke_member(a.room_id, v_target.id);
  return jsonb_build_object(
    'room', p_room, 'name', p_member_name, 'revoked', true
  );
end;
$$;

-- Rotate a member's token: the owner may rotate anyone, a member may
-- rotate themselves. Returns the new token ONCE; the old token stops
-- working immediately. Revoked members cannot rotate (invite them
-- again instead, which reactivates with a fresh token).
create or replace function public.roomchat_rotate_token(
  p_room text, p_name text, p_token text, p_member_name text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_target public.members%rowtype;
  v_token text := public.roomchat__new_token();
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  if p_member_name is distinct from a.member_name
     and a.member_role <> 'owner' then
    raise exception
      'roomchat: only the room owner can rotate another member''s token'
      using errcode = 'P0001';
  end if;
  perform public.roomchat__lock_room(a.room_id);
  select * into v_target from public.members
   where room_id = a.room_id and name = p_member_name;
  if not found then
    raise exception 'roomchat: member not found in this room'
      using errcode = '22023';
  end if;
  if v_target.revoked_at is not null then
    raise exception
      'roomchat: member is revoked; invite them again for a fresh token'
      using errcode = 'P0001';
  end if;
  update public.members
     set token_hash = public.roomchat__hash_token(v_token)
   where id = v_target.id;
  return jsonb_build_object('name', p_member_name, 'token', v_token);
end;
$$;

-- Rename a member: the owner may rename anyone, a member may rename
-- themselves. The token is unchanged; the member must use the new
-- name from then on. The new name must be free (revoked members keep
-- their names; the owner may rename a revoked member to free a name).
create or replace function public.roomchat_rename_member(
  p_room text, p_name text, p_token text,
  p_member_name text, p_new_name text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_target public.members%rowtype;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  if p_member_name is distinct from a.member_name
     and a.member_role <> 'owner' then
    raise exception
      'roomchat: only the room owner can rename another member'
      using errcode = 'P0001';
  end if;
  if p_new_name is null
     or p_new_name !~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$' then
    raise exception
      'roomchat: member name must be 1-64 letters, digits, "_", ".", or "-"'
      using errcode = '22023';
  end if;
  perform public.roomchat__lock_room(a.room_id);
  select * into v_target from public.members
   where room_id = a.room_id and name = p_member_name;
  if not found then
    raise exception 'roomchat: member not found in this room'
      using errcode = '22023';
  end if;
  if exists (select 1 from public.members
              where room_id = a.room_id and name = p_new_name
                and id <> v_target.id) then
    raise exception 'roomchat: member name already exists in this room'
      using errcode = '23505';
  end if;
  update public.members set name = p_new_name where id = v_target.id;
  return jsonb_build_object(
    'room', p_room, 'old_name', p_member_name, 'name', p_new_name
  );
end;
$$;

-- Owner-only: change a member role agent<->observer. Owner role is
-- immutable; observer cannot post (enforced in post/media/task RPCs).
create or replace function public.roomchat_set_role(
  p_room text, p_name text, p_token text,
  p_member_name text, p_role text
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare a record; v_target public.members%rowtype;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  if a.member_role <> 'owner' then
    raise exception 'roomchat: only the room owner can change roles' using errcode='P0001';
  end if;
  if p_role not in ('agent','observer') then
    raise exception 'roomchat: role must be agent or observer' using errcode='22023';
  end if;
  perform public.roomchat__lock_room(a.room_id);
  select * into v_target from public.members where room_id=a.room_id and name=p_member_name and revoked_at is null;
  if not found then raise exception 'roomchat: member not found in this room' using errcode='22023'; end if;
  if v_target.role='owner' then raise exception 'roomchat: owner role cannot change' using errcode='P0001'; end if;
  update public.members set role=p_role where id=v_target.id;
  if p_role = 'observer' then
    -- Never leave chain/single pointing at someone who cannot
    -- post: that locks the room for every agent. Turn repair is
    -- chain-only: in parallel/single the turn column is inert,
    -- and "repairing" it there would park a phantom turn that
    -- surfaces if the mode later flips without a reset.
    update public.rooms set turn_member_id = (
      select id from public.members
       where room_id=a.room_id and revoked_at is null and role='agent' and can_post
         and position > v_target.position
       order by position asc limit 1)
     where id=a.room_id and turn_member_id=v_target.id
       and relay_mode='chain';
    update public.rooms set turn_member_id = (
      select id from public.members
       where room_id=a.room_id and revoked_at is null and role='agent' and can_post
       order by position asc limit 1)
     where id=a.room_id and turn_member_id is null
       and relay_mode='chain';
    update public.rooms set designated_member_id = (
      select id from public.members
       where room_id=a.room_id and revoked_at is null and role='owner'
       limit 1)
     where id=a.room_id and designated_member_id=v_target.id;
    -- An observer cannot hold the commander office.
    update public.rooms set commander_member_id = null
     where id=a.room_id and commander_member_id=v_target.id;
  end if;
  return jsonb_build_object('room',p_room,'name',p_member_name,'role',p_role,
    'commander', (select m.name from public.rooms r
                    join public.members m on m.id = r.commander_member_id
                   where r.id=a.room_id and m.room_id=a.room_id
                     and m.revoked_at is null
                     and m.role='agent' and m.can_post));
end; $$;

-- Owner-only: set a member's work_role + per-member permissions.
-- The owner can never be the target (owner is exempt from can_*
-- and must not be able to lock themselves out); revoked targets
-- are rejected (re-invite resets permissions to defaults).
-- work_role is trimmed, <= 40 chars, no control characters.
-- A null permission keeps the current value. Turning can_post
-- off repairs a chain turn / single designation parked on the
-- target, exactly like demoting to observer, so the room never
-- waits on someone who cannot post. Allowed while closed (like
-- other member admin), so permissions can be fixed before reopen.
create or replace function public.roomchat_set_permissions(
  p_room text, p_name text, p_token text, p_member_name text,
  p_work_role text, p_can_post boolean, p_can_dm boolean,
  p_can_tasks boolean, p_can_media boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_role text;
  v_target public.members%rowtype;
  v_work_role text := case when p_work_role is null then null else btrim(p_work_role) end;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  if a.member_role <> 'owner' then
    raise exception
      'roomchat: only the room owner can set member permissions'
      using errcode = 'P0001';
  end if;
  if v_work_role is not null and (char_length(v_work_role) > 40
     or v_work_role ~ '[[:cntrl:]]') then
    raise exception
      'roomchat: work_role must be at most 40 characters with no control characters'
      using errcode = '22023';
  end if;
  perform public.roomchat__lock_room(a.room_id);

  -- Re-check ownership under the lock (revoke/role-change race).
  select role into v_role from public.members
   where id = a.member_id and revoked_at is null;
  if v_role is distinct from 'owner' then
    raise exception
      'roomchat: only the room owner can set member permissions'
      using errcode = 'P0001';
  end if;

  select * into v_target from public.members
   where room_id = a.room_id and name = p_member_name;
  if not found then
    raise exception 'roomchat: member not found in this room'
      using errcode = '22023';
  end if;
  if v_target.role = 'owner' then
    raise exception
      'roomchat: owner permissions cannot change; the owner is exempt from can_* permissions'
      using errcode = 'P0001';
  end if;
  if v_target.revoked_at is not null then
    raise exception
      'roomchat: member is revoked; invite them again before setting permissions'
      using errcode = 'P0001';
  end if;

  update public.members
     set work_role = coalesce(v_work_role, work_role),
         can_post = coalesce(p_can_post, can_post),
         can_dm = coalesce(p_can_dm, can_dm),
         can_tasks = coalesce(p_can_tasks, can_tasks),
         can_media = coalesce(p_can_media, can_media)
   where id = v_target.id
  returning * into v_target;

  if not v_target.can_post then
    update public.rooms set turn_member_id = (
      select id from public.members
       where room_id = a.room_id and revoked_at is null
         and role = 'agent' and can_post
         and position > v_target.position
       order by position asc limit 1)
     where id = a.room_id and turn_member_id = v_target.id;
    update public.rooms set turn_member_id = (
      select id from public.members
       where room_id = a.room_id and revoked_at is null
         and role = 'agent' and can_post
       order by position asc limit 1)
     where id = a.room_id and turn_member_id is null
       and relay_mode = 'chain';
    update public.rooms set designated_member_id = (
      select id from public.members
       where room_id = a.room_id and revoked_at is null
         and role = 'owner'
       limit 1)
     where id = a.room_id
       and designated_member_id = v_target.id;
    -- A commander who cannot post cannot instruct: office ends.
    update public.rooms set commander_member_id = null
     where id = a.room_id and commander_member_id = v_target.id;
  end if;

  return jsonb_build_object(
    'room', p_room, 'name', v_target.name,
    'member', v_target.name, 'work_role', v_target.work_role,
    'can_post', v_target.can_post, 'can_dm', v_target.can_dm,
    'can_tasks', v_target.can_tasks,
    'can_media', v_target.can_media,
    'commander', (select m.name from public.rooms r
                    join public.members m
                      on m.id = r.commander_member_id
                   where r.id = a.room_id and m.room_id = a.room_id
                     and m.revoked_at is null
                     and m.role = 'agent' and m.can_post)
  );
end;
$$;

-- Owner-only: appoint / replace / clear the room commander.
-- p_member_name null or '' clears the office. The target must be
-- an active agent with can_post on: never the owner (already the
-- moderator), never an observer/revoked member (cannot post).
-- One column under the room row lock: concurrent appointments
-- serialize and exactly one commander survives; replacing is a
-- single update, so there is never a two-commander window.
-- Idempotent (re-appointing the same member, clearing an empty
-- office). Allowed while closed, like other member admin; the
-- commander still cannot post into a closed room. The commander
-- themself can never call this: appointment is owner-only, so
-- the office cannot be seized, handed over, or defended.
create or replace function public.roomchat_set_commander(
  p_room text, p_name text, p_token text, p_member_name text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_room public.rooms%rowtype;
  v_role text;
  v_target public.members%rowtype;
  v_prev_name text;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  if a.member_role <> 'owner' then
    raise exception 'roomchat: only the room owner can set the commander'
      using errcode = 'P0001';
  end if;
  v_room := public.roomchat__lock_room(a.room_id);
  select role into v_role from public.members
   where id = a.member_id and revoked_at is null;
  if v_role is distinct from 'owner' then
    raise exception 'roomchat: only the room owner can set the commander'
      using errcode = 'P0001';
  end if;
  select name into v_prev_name from public.members
   where id = v_room.commander_member_id and room_id = v_room.id
     and revoked_at is null and role = 'agent' and can_post;
  if p_member_name is null or btrim(p_member_name) = '' then
    update public.rooms set commander_member_id = null
     where id = a.room_id;
    return jsonb_build_object(
      'room', p_room, 'commander', null,
      'previous_commander', v_prev_name);
  end if;
  select * into v_target from public.members
   where room_id = a.room_id and name = p_member_name;
  if not found or v_target.revoked_at is not null then
    raise exception
      'roomchat: commander must be an active member of this room (member not found or revoked)'
      using errcode = '22023';
  end if;
  if v_target.role = 'owner' then
    raise exception
      'roomchat: the owner is already the moderator and cannot be commander'
      using errcode = 'P0001';
  end if;
  if v_target.role = 'observer' then
    raise exception
      'roomchat: an observer cannot be commander (read-only member); make them an agent first'
      using errcode = 'P0001';
  end if;
  if not v_target.can_post then
    raise exception
      'roomchat: commander needs can_post on; switch can_post on for this member first'
      using errcode = 'P0001';
  end if;
  update public.rooms set commander_member_id = v_target.id
   where id = a.room_id;
  return jsonb_build_object(
    'room', p_room, 'commander', v_target.name,
    'previous_commander', v_prev_name);
end;
$$;

-- Edit a task's title/detail/assignee. Null title/detail keep the
-- current value; a non-empty assignee name reassigns (active members
-- only); p_clear_assignee true unassigns. Observers cannot edit.
create or replace function public.roomchat_task_edit(
  p_room text, p_name text, p_token text,
  p_task_id bigint, p_title text, p_detail text,
  p_assignee_name text, p_clear_assignee boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_assignee uuid;
  v_task public.tasks%rowtype;
  v_assignee_name text;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  if a.member_role = 'observer' then
    raise exception 'roomchat: observers cannot edit tasks'
      using errcode = 'P0001';
  end if;
  if p_title is not null and (char_length(btrim(p_title)) = 0
     or char_length(p_title) > 300) then
    raise exception 'roomchat: title must be 1-300 characters'
      using errcode = '22023';
  end if;
  if p_detail is not null and char_length(p_detail) > 4000 then
    raise exception 'roomchat: detail must be at most 4000 characters'
      using errcode = '22023';
  end if;
  perform public.roomchat__lock_room(a.room_id);
  perform public.roomchat__require_perm(a.member_id, 'can_tasks');
  if p_assignee_name is not null and p_assignee_name <> '' then
    select id into v_assignee from public.members
     where room_id = a.room_id and name = p_assignee_name
       and revoked_at is null;
    if v_assignee is null then
      raise exception 'roomchat: assignee not a member of this room'
        using errcode = '22023';
    end if;
  end if;

  update public.tasks
     set title = coalesce(p_title, title),
         detail = coalesce(p_detail, detail),
         assignee_member_id = case
                                when coalesce(p_clear_assignee, false)
                                  then null
                                when v_assignee is not null
                                  then v_assignee
                                else assignee_member_id
                              end,
         updated_at = now()
   where id = p_task_id and room_id = a.room_id
  returning * into v_task;
  if not found then
    raise exception 'roomchat: task not found in this room'
      using errcode = '22023';
  end if;

  select name into v_assignee_name from public.members
   where id = v_task.assignee_member_id;
  return jsonb_build_object(
    'id', v_task.id, 'room', p_room, 'title', v_task.title,
    'detail', v_task.detail, 'status', v_task.status,
    'assignee', v_assignee_name
  );
end;
$$;

-- Delete a task. Observers cannot delete.
create or replace function public.roomchat_task_delete(
  p_room text, p_name text, p_token text, p_task_id bigint
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
  v_count integer;
begin
  select * into a from public.roomchat__auth(p_room, p_name, p_token);
  if a.member_role = 'observer' then
    raise exception 'roomchat: observers cannot delete tasks'
      using errcode = 'P0001';
  end if;
  perform public.roomchat__lock_room(a.room_id);
  perform public.roomchat__require_perm(a.member_id, 'can_tasks');
  delete from public.tasks where id = p_task_id and room_id = a.room_id;
  get diagnostics v_count = row_count;
  if v_count = 0 then
    raise exception 'roomchat: task not found in this room'
      using errcode = '22023';
  end if;
  return jsonb_build_object(
    'id', p_task_id, 'room', p_room, 'deleted', true
  );
end;
$$;

-- ----------------------------------------------------------------- grants
-- Helpers: callable by nobody via the API.
revoke execute on function
  public.roomchat__hash_token(text),
  public.roomchat__new_token(),
  public.roomchat__auth(text, text, text),
  public.roomchat__touch_presence(uuid, uuid, text, text),
  public.roomchat__lock_room(uuid),
  public.roomchat__lock_open_room(uuid),
  public.roomchat__require_perm(uuid, text),
  public.roomchat__is_commander(uuid, uuid),
  public.roomchat__revoke_member(uuid, uuid),
  public.roomchat__check_relay(public.rooms, uuid),
  public.roomchat__advance_chain(uuid, uuid),
  public.roomchat__media_meta(text, text, text, bigint),
  public.roomchat__media_magic_ok(text, bytea),
  public.roomchat__media_json(uuid, text, text, text, bigint, text),
  public.roomchat__cleanup_uploads()
  from public, anon, authenticated;

-- Public RPCs: anon (app/agents with the anon key) + authenticated.
-- Every one of them still requires a valid per-agent token, except
-- roomchat_create_room which bootstraps a room + owner token.
revoke execute on function
  public.roomchat_create_room(text, text, text, text),
  public.roomchat_add_member(text, text, text, text, text),
  public.roomchat_join(text, text, text),
  public.roomchat_set_mode(text, text, text, text, text),
  public.roomchat_pass_turn(text, text, text, text),
  public.roomchat_set_turn(text, text, text, text),
  public.roomchat_post(text, text, text, text, bigint, text),
  public.roomchat_dm_post(text, text, text, text, text, bigint, text),
  public.roomchat_check(text, text, text, bigint, integer, boolean),
  public.roomchat_task_create(text, text, text, text, text, text),
  public.roomchat_task_list(text, text, text, text),
  public.roomchat_task_update(text, text, text, bigint, text, text),
  public.roomchat_heartbeat(text, text, text, text, text),
  public.roomchat_presence(text, text, text),
  public.roomchat_room_info(text, text, text),
  public.roomchat_rename_room(text, text, text, text),
  public.roomchat_close_room(text, text, text),
  public.roomchat_reopen_room(text, text, text),
  public.roomchat_delete_room(text, text, text),
  public.roomchat_leave(text, text, text),
  public.roomchat_remove_member(text, text, text, text),
  public.roomchat_rotate_token(text, text, text, text),
  public.roomchat_rename_member(text, text, text, text, text),
  public.roomchat_set_role(text, text, text, text, text),
  public.roomchat_set_permissions(text, text, text, text, text, boolean, boolean, boolean, boolean),
  public.roomchat_set_commander(text, text, text, text),
  public.roomchat_task_edit(text, text, text, bigint, text, text, text, boolean),
  public.roomchat_task_delete(text, text, text, bigint),
  public.roomchat_media_begin(text, text, text, text, text, text, bigint, text, text, text),
  public.roomchat_media_chunk(text, text, text, uuid, integer, text),
  public.roomchat_media_finish(text, text, text, uuid),
  public.roomchat_media_info(text, text, text, uuid),
  public.roomchat_media_get_chunk(text, text, text, uuid, integer)
  from public;

grant execute on function
  public.roomchat_create_room(text, text, text, text),
  public.roomchat_add_member(text, text, text, text, text),
  public.roomchat_join(text, text, text),
  public.roomchat_set_mode(text, text, text, text, text),
  public.roomchat_pass_turn(text, text, text, text),
  public.roomchat_set_turn(text, text, text, text),
  public.roomchat_post(text, text, text, text, bigint, text),
  public.roomchat_dm_post(text, text, text, text, text, bigint, text),
  public.roomchat_check(text, text, text, bigint, integer, boolean),
  public.roomchat_task_create(text, text, text, text, text, text),
  public.roomchat_task_list(text, text, text, text),
  public.roomchat_task_update(text, text, text, bigint, text, text),
  public.roomchat_heartbeat(text, text, text, text, text),
  public.roomchat_presence(text, text, text),
  public.roomchat_room_info(text, text, text),
  public.roomchat_rename_room(text, text, text, text),
  public.roomchat_close_room(text, text, text),
  public.roomchat_reopen_room(text, text, text),
  public.roomchat_delete_room(text, text, text),
  public.roomchat_leave(text, text, text),
  public.roomchat_remove_member(text, text, text, text),
  public.roomchat_rotate_token(text, text, text, text),
  public.roomchat_rename_member(text, text, text, text, text),
  public.roomchat_set_role(text, text, text, text, text),
  public.roomchat_set_permissions(text, text, text, text, text, boolean, boolean, boolean, boolean),
  public.roomchat_set_commander(text, text, text, text),
  public.roomchat_task_edit(text, text, text, bigint, text, text, text, boolean),
  public.roomchat_task_delete(text, text, text, bigint),
  public.roomchat_media_begin(text, text, text, text, text, text, bigint, text, text, text),
  public.roomchat_media_chunk(text, text, text, uuid, integer, text),
  public.roomchat_media_finish(text, text, text, uuid),
  public.roomchat_media_info(text, text, text, uuid),
  public.roomchat_media_get_chunk(text, text, text, uuid, integer)
  to anon, authenticated;
