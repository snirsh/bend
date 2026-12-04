-- Grants for the two application roles. Nothing applies this file: the operator runs it by hand as the
-- database owner, after db/migrations/0001_init.sql (tests/db/schema.test.ts runs it against PGlite).
--
-- bend_app and bend_trainer are LOGIN roles, one per connection string. Create them with SQL as the
-- owner, never in the Neon Console or API: Neon makes console-created roles members of neon_superuser,
-- which can read and write every table and would make these grants meaningless.
--
--   create role bend_app login password '...';
--   create role bend_trainer login password '...';
--
-- The guard below stops here if either role is missing, cannot log in, has elevated attributes or
-- belongs to any other role.

begin;

do $$
declare
  r text;
begin
  foreach r in array array['bend_app', 'bend_trainer'] loop
    if not exists (select 1 from pg_roles where rolname = r) then
      raise exception 'role % does not exist; create it with SQL first', r;
    end if;
    if not exists (select 1 from pg_roles where rolname = r and rolcanlogin) then
      raise exception 'role % cannot log in; create it with LOGIN', r;
    end if;
    if exists (
      select 1 from pg_roles
      where rolname = r and (rolsuper or rolcreaterole or rolcreatedb or rolbypassrls or rolreplication)
    ) then
      raise exception 'role % has elevated attributes', r;
    end if;
    if exists (select 1 from pg_auth_members where member = r::regrole) then
      raise exception 'role % is a member of another role (console-created on Neon?)', r;
    end if;
  end loop;
end
$$;

revoke all on all tables in schema public from public;
revoke all on all functions in schema public from public;
revoke all on all tables in schema public from bend_app, bend_trainer;

grant usage on schema public to bend_app, bend_trainer;

-- The app: reads everything, writes what the lifter logs, its own passkeys and the login challenges they used.
grant select on all tables in schema public to bend_app;
grant insert on sessions, session_sets, checkins, trainer_answers,
  passkey_credentials, passkey_counter_events, passkey_revocations, passkey_challenge_uses to bend_app;

-- The trainer bot: reads everything but passkeys, writes plans, notes, questions, facts and the catalog.
grant select on exercises, plan_revisions, sessions, session_sets, checkins, session_notes,
  trainer_questions, trainer_answers, profile_facts, audit_log to bend_trainer;
grant insert on plan_revisions, session_notes, trainer_questions, profile_facts, exercises to bend_trainer;

commit;
