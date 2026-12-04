-- bend schema v1. Run once by the database owner. Creates no roles, grants nothing and inserts no rows
-- (db/grants.sql documents the grants). Every table is append-only: rows are only ever inserted, and the
-- triggers at the end reject UPDATE, DELETE and TRUNCATE for every role, the owner included. They guard
-- against mistakes; the owner can still disable a trigger, so the grants in db/grants.sql are the boundary
-- for the app and the trainer.
-- Primary keys are gen_random_uuid() rather than sequences, so INSERT needs no sequence grant.

begin;

create table exercises (
  id text primary key check (id <> ''), -- engine ExerciseId
  name text not null check (name <> ''),
  equipment text not null check (equipment in ('barbell', 'smith', 'dumbbell', 'cable', 'machine')),
  category text not null check (category in ('compound', 'isolation')),
  created_at timestamptz not null default now()
);

-- A plan change is a new row, never an edit. A trainer proposal is 'proposed'; accepting it is a new
-- 'active' row with based_on pointing at the proposal. The current plan is the latest 'active' row.
create table plan_revisions (
  id uuid primary key default gen_random_uuid(),
  author text not null check (author in ('app', 'trainer', 'snir')),
  status text not null check (status in ('proposed', 'active')),
  reason text not null check (reason <> ''),
  plan jsonb not null check (jsonb_typeof(plan) = 'object'),
  based_on uuid references plan_revisions (id),
  effective_week date check (extract(dow from effective_week) = 0),
  -- Weeks run Sunday to Saturday. Friday (5) and Saturday (6) are always rest days.
  week_starts_on smallint not null default 0 check (week_starts_on = 0),
  training_days smallint[] not null default '{0,1,2,3,4}' check (
    cardinality(training_days) > 0 and training_days <@ '{0,1,2,3,4}'::smallint[]
  ),
  slots_per_week smallint not null default 3 check (slots_per_week between 1 and 5),
  created_at timestamptz not null default now()
);

-- Sessions come from the app (source 'app', 'sync', or 'import' of a BackupV1 file) or from the
-- spreadsheet history (source 'import_xlsx').
-- App sessions: client_key is sessionKey() from src/app/backup.ts. It has no index of its own: it repeats every
-- exercise id, so it can outgrow what one B-tree entry holds. The trigger below sets client_key_sha256 from it,
-- and sync and import are idempotent with INSERT ... ON CONFLICT (client_key_sha256) DO NOTHING. letter is
-- required and label repeats it. A BackupV1 session fits as-is: revision_id, started_at and finished_at stay null.
-- Spreadsheet sessions: client_key is null, because sessionKey() needs a letter and RIR the sheet does not
-- have. source_ref holds the sheet's session id and dedupes with ON CONFLICT (source, source_ref) DO NOTHING.
-- label keeps the sheet's workout label (A, B, C or another, such as a one-off intro workout); letter is
-- set only when the label is a rotation letter.
-- seq is the insertion order. Same-date sessions keep it, as the engine reads same-date order from the
-- input. Inserting into an identity column needs no sequence grant.
create table sessions (
  id uuid primary key default gen_random_uuid(),
  seq bigint not null generated always as identity,
  client_key text check (client_key <> ''),
  client_key_sha256 bytea unique,
  source_ref text check (source_ref <> ''),
  date date not null,
  label text not null check (label <> ''),
  letter text check (letter in ('A', 'B', 'C')),
  tags text[] not null default '{}' check (tags <@ '{rough-night}'::text[]),
  recovery text,
  note text,
  revision_id uuid references plan_revisions (id),
  started_at timestamptz,
  finished_at timestamptz check (finished_at >= started_at),
  source text not null check (source in ('app', 'import', 'sync', 'import_xlsx')),
  created_at timestamptz not null default now(),
  unique (source, source_ref),
  check (source = 'import_xlsx' or (client_key is not null and letter is not null and label = letter)),
  check (source <> 'import_xlsx' or (source_ref is not null and client_key is null))
);

-- One row per set. exercise_name is the name as logged; exercise_id is the engine ExerciseId when known
-- (always for app sessions, which store the id in both). Neither has a foreign key: history may name
-- exercises the catalog does not hold. A set that was not done may have no weight or reps. RIR may be
-- missing from imported history; the server still requires it for app sessions (src/engine/validate.ts).
-- 'Infinity' and 'NaN' both sort at or above 'Infinity', so the upper bound rejects them.
create table session_sets (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references sessions (id),
  exercise_order integer not null check (exercise_order >= 1),
  exercise_id text check (exercise_id <> ''),
  exercise_name text not null check (exercise_name <> ''),
  set_no integer not null check (set_no >= 1),
  weight numeric check (weight > 0 and weight < 'Infinity'),
  weight_basis text check (weight_basis in ('per_hand', 'combined')),
  reps integer check (reps >= 0),
  rir integer check (rir between 0 and 10),
  done boolean not null default true,
  created_at timestamptz not null default now(),
  unique (session_id, exercise_order, set_no),
  check (not done or (weight is not null and reps is not null))
);

create table checkins (
  id uuid primary key default gen_random_uuid(),
  date date not null,
  sleep_hours numeric check (sleep_hours >= 0 and sleep_hours <= 24),
  energy smallint check (energy between 1 and 5),
  soreness smallint check (soreness between 1 and 5),
  bodyweight_kg numeric check (bodyweight_kg > 0 and bodyweight_kg < 'Infinity'),
  note text,
  created_at timestamptz not null default now()
);

create table session_notes (
  id uuid primary key default gen_random_uuid(),
  author text not null check (author in ('trainer', 'snir')),
  kind text not null check (kind in ('pre', 'review', 'week')),
  week_start date check (extract(dow from week_start) = 0),
  session_id uuid references sessions (id),
  letter text check (letter in ('A', 'B', 'C')),
  body text not null check (body <> ''),
  revision_id uuid references plan_revisions (id),
  created_at timestamptz not null default now(),
  check (kind <> 'week' or week_start is not null)
);

-- A question is open until an answer row exists. A later answer to the same question supersedes the earlier one.
create table trainer_questions (
  id uuid primary key default gen_random_uuid(),
  body text not null check (body <> ''),
  options jsonb check (jsonb_typeof(options) = 'array'),
  context text,
  created_at timestamptz not null default now()
);

create table trainer_answers (
  id uuid primary key default gen_random_uuid(),
  question_id uuid not null references trainer_questions (id),
  body text not null check (body <> ''),
  created_at timestamptz not null default now()
);

-- The current value of a key is its latest row.
create table profile_facts (
  id uuid primary key default gen_random_uuid(),
  key text not null check (key <> ''),
  value jsonb not null,
  source text not null check (source <> ''),
  as_of date,
  created_at timestamptz not null default now()
);

-- Passkeys. A credential is active until a revocation row names it. Its sign counter is the largest
-- counter event. Challenges and login sessions are signed cookies; a login challenge that signed in is
-- recorded in passkey_challenge_uses, so it signs in once.
create table passkey_credentials (
  credential_id text primary key check (credential_id <> ''), -- base64url
  public_key bytea not null,
  transports text[] not null default '{}',
  created_at timestamptz not null default now()
);

create table passkey_counter_events (
  id uuid primary key default gen_random_uuid(),
  credential_id text not null references passkey_credentials (credential_id),
  counter bigint not null check (counter >= 0),
  at timestamptz not null default now()
);

create table passkey_revocations (
  id uuid primary key default gen_random_uuid(),
  credential_id text not null references passkey_credentials (credential_id),
  reason text not null check (reason <> ''),
  at timestamptz not null default now()
);

create table passkey_challenge_uses (
  challenge text primary key check (challenge <> ''),
  credential_id text not null references passkey_credentials (credential_id),
  at timestamptz not null default now()
);

-- Filled only by the AFTER INSERT triggers below, so no role needs INSERT here.
-- actor is session_user: inside the SECURITY DEFINER trigger current_user is the owner, while
-- session_user is the role that logged in (bend_app or bend_trainer).
create table audit_log (
  id uuid primary key default gen_random_uuid(),
  actor text not null,
  action text not null,
  table_name text not null,
  row_id text not null,
  payload jsonb not null,
  at timestamptz not null default now()
);

create function bend_audit_insert() returns trigger
language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  r jsonb := to_jsonb(new);
begin
  insert into public.audit_log (actor, action, table_name, row_id, payload)
  values (
    session_user,
    tg_op,
    tg_table_name,
    -- The trainer may read audit_log but not passkey_*, so passkey rows are logged without their columns or
    -- credential id. passkey_credentials and passkey_challenge_uses have no id column, so their row_id is empty.
    case when tg_table_name like 'passkey\_%' then coalesce(r ->> 'id', '') else r ->> 'id' end,
    case when tg_table_name like 'passkey\_%' then '{}'::jsonb else r end
  );
  return null;
end
$$;

-- Overwrites whatever the insert gave, so the hash always matches the key. sha256() and convert_to() are not
-- immutable enough for a generated column.
create function bend_client_key_sha256() returns trigger
language plpgsql set search_path = pg_catalog, public as $$
begin
  new.client_key_sha256 := case when new.client_key is null then null else sha256(convert_to(new.client_key, 'UTF8')) end;
  return new;
end
$$;

create trigger sessions_client_key_sha256 before insert on sessions
  for each row execute function bend_client_key_sha256();

-- A session's sets arrive with it, in the same transaction, so later inserts cannot change a stored session or
-- make an app session differ from its client_key. The session row's xmin is the id of the transaction that
-- inserted it; created_at would not do, as the writer may set it. A savepoint inserts under an id of its own, so
-- a session and its sets go in one transaction with no savepoint between them.
-- An app session's sets also carry everything the engine needs.
create function bend_sets_with_session() returns trigger
language plpgsql set search_path = pg_catalog, public as $$
declare
  parent record;
begin
  select source, xmin into parent from public.sessions where id = new.session_id;
  if parent.xmin is distinct from pg_current_xact_id()::xid then
    raise exception 'session % is already stored; its sets must be inserted with it', new.session_id;
  end if;
  if parent.source <> 'import_xlsx'
    and (new.exercise_id is null or new.weight is null or new.reps is null or new.rir is null or not new.done) then
    raise exception 'an app session set needs exercise_id, weight, reps and rir, and must be done';
  end if;
  return new;
end
$$;

create trigger session_sets_with_session before insert on session_sets
  for each row execute function bend_sets_with_session();

-- An app session needs a set: once stored, its client_key_sha256 turns away every later sync of that session,
-- so one stored without sets could never get them. Checked at commit, so the sets may follow in later statements
-- of the same transaction. Spreadsheet sessions may have none.
create function bend_session_has_sets() returns trigger
language plpgsql set search_path = pg_catalog, public as $$
begin
  if new.source <> 'import_xlsx' and not exists (select 1 from public.session_sets where session_id = new.id) then
    raise exception 'app session % has no sets; insert them in the same transaction', new.id;
  end if;
  return null;
end
$$;

create constraint trigger sessions_have_sets after insert on sessions
  deferrable initially deferred for each row execute function bend_session_has_sets();

create function bend_append_only() returns trigger
language plpgsql set search_path = pg_catalog, public as $$
begin
  raise exception 'bend is append-only: % on % is not allowed', tg_op, tg_table_name;
end
$$;

do $$
declare
  t text;
begin
  foreach t in array array[
    'exercises', 'plan_revisions', 'sessions', 'session_sets', 'checkins', 'session_notes',
    'trainer_questions', 'trainer_answers', 'profile_facts', 'passkey_credentials',
    'passkey_counter_events', 'passkey_revocations', 'passkey_challenge_uses', 'audit_log'
  ] loop
    execute format('create trigger %I before update or delete on %I for each row execute function bend_append_only()', t || '_append_only', t);
    execute format('create trigger %I before truncate on %I for each statement execute function bend_append_only()', t || '_no_truncate', t);
    if t <> 'audit_log' then
      execute format('create trigger %I after insert on %I for each row execute function bend_audit_insert()', t || '_audit', t);
    end if;
  end loop;
end
$$;

commit;
