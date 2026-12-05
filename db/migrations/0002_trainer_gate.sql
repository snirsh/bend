-- bend schema v2: the trainer's propose-only gate. Run once by the database owner, after 0001_init.sql. It works
-- before or after db/grants.sql: the table-level SELECT and INSERT grants cover the new columns, and a trigger
-- function needs no EXECUTE grant to fire.
-- The trainer is the bend_trainer login. For its first 14 days it may only propose plans. It may activate one
-- sooner only when Snir accepted that exact proposal by answering its plan-approval question.
-- The trigger functions are SECURITY INVOKER and call no other function of this schema, because db/grants.sql
-- revokes EXECUTE on every function in it. The roles that fire them can read every table they read.

begin;

-- A question with a proposal_id asks Snir to accept or reject that proposal.
alter table trainer_questions add column proposal_id uuid references plan_revisions (id);
alter table trainer_questions add constraint trainer_questions_approval_options
  check (proposal_id is null or options is not distinct from '["accept", "reject"]'::jsonb);

-- 'confirmed': Snir said it (the default for the owner's own inserts). 'inferred': the trainer deduced it.
-- 'retracted': it no longer holds; rows are never changed, so a retraction is a newer row for the key.
alter table profile_facts add column status text not null default 'confirmed'
  check (status in ('confirmed', 'inferred', 'retracted'));

-- The window starts at the trainer's first write in audit_log, the one record of who wrote a row: the
-- SECURITY DEFINER audit trigger fills it, and the trainer cannot insert there. It lasts 336 hours, as a
-- '14 days' interval would follow the session's time zone across a DST change.
-- An active row must copy its proposal, so activating cannot slip in a plan Snir never saw. Only a pending proposal
-- activates: one no active row is based on and newer than the current plan, so a retry cannot restore an older plan. Snir's latest answer
-- on a proposal decides it: 'accept' lets it through at any time, 'reject' blocks it for good, even after the
-- window, and a later answer supersedes an earlier one. Activation must run at READ COMMITTED: there each query
-- below sees the latest committed answer, while a REPEATABLE READ snapshot could predate a 'reject'.
create function bend_trainer_plan_gate() returns trigger
language plpgsql set search_path = pg_catalog, public as $$
declare
  proposal record;
  first_write timestamptz;
  verdict text;
begin
  if 'bend_trainer' not in (session_user, current_user) then
    return new;
  end if;
  if new.author is distinct from 'trainer' then
    raise exception 'the trainer writes plan revisions as author trainer';
  end if;
  if new.status is distinct from 'active' then
    return new;
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'activation must run at READ COMMITTED, so it sees Snir''s latest answer';
  end if;
  -- One trainer activation at a time, until its transaction ends: a second waits here, and at READ COMMITTED its
  -- queries below then see the active row the first committed.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('bend_trainer_plan_gate'));
  -- Dated once the lock is held, so active rows sort in the order the lock let them in, however long the
  -- transaction was open before.
  new.created_at := pg_catalog.clock_timestamp();
  select * into proposal from public.plan_revisions where id = new.based_on;
  if not found or proposal.status <> 'proposed' then
    raise exception 'an active revision by the trainer must be based on a proposed revision';
  end if;
  if exists (
    select 1 from public.plan_revisions
    where status = 'active' and (based_on = proposal.id or created_at >= proposal.created_at)
  ) then
    raise exception 'superseded: proposal % was activated already or is older than the current plan; propose again instead', proposal.id;
  end if;
  if (new.plan, new.training_days, new.slots_per_week, new.week_starts_on, new.effective_week)
    is distinct from (proposal.plan, proposal.training_days, proposal.slots_per_week, proposal.week_starts_on, proposal.effective_week) then
    raise exception 'an active revision by the trainer must copy proposal % exactly', proposal.id;
  end if;
  select a.body into verdict from public.trainer_answers a
  join public.trainer_questions q on q.id = a.question_id
  where q.proposal_id = proposal.id
  order by a.created_at desc, a.id desc
  limit 1;
  if verdict = 'accept' then
    return new;
  end if;
  if verdict = 'reject' then
    raise exception 'rejected: Snir last answered reject to proposal %; propose again instead', proposal.id;
  end if;
  select min(at) into first_write from public.audit_log
  where actor = 'bend_trainer' and table_name in ('plan_revisions', 'session_notes', 'trainer_questions', 'profile_facts');
  if first_write is not null and first_write + interval '336 hours' <= now() then
    return new;
  end if;
  raise exception 'propose-only: within 14 days of its first write the trainer may activate proposal % only after Snir accepts it; ask a plan-approval question for it and wait for the answer accept', proposal.id;
end
$$;

create trigger plan_revisions_trainer_gate before insert on plan_revisions
  for each row execute function bend_trainer_plan_gate();

-- The trainer's rows carry the time of their insert, whatever created_at it gives: the current plan is the latest
-- active row by created_at, so a future-dated one would outlast every later plan. The owner's inserts keep theirs.
create function bend_trainer_created_at() returns trigger
language plpgsql set search_path = pg_catalog, public as $$
begin
  if 'bend_trainer' in (session_user, current_user) then
    new.created_at := pg_catalog.clock_timestamp();
  end if;
  return new;
end
$$;

do $$
declare
  t text;
begin
  foreach t in array array['plan_revisions', 'session_notes', 'trainer_questions', 'profile_facts', 'exercises'] loop
    execute format('create trigger %I before insert on %I for each row execute function bend_trainer_created_at()', t || '_trainer_created_at', t);
  end loop;
end
$$;

create function bend_trainer_note_author() returns trigger
language plpgsql set search_path = pg_catalog, public as $$
begin
  if 'bend_trainer' in (session_user, current_user) and new.author is distinct from 'trainer' then
    raise exception 'the trainer writes session notes as author trainer';
  end if;
  return new;
end
$$;

create trigger session_notes_trainer_author before insert on session_notes
  for each row execute function bend_trainer_note_author();

create function bend_approval_question() returns trigger
language plpgsql set search_path = pg_catalog, public as $$
begin
  if new.proposal_id is not null
    and not exists (select 1 from public.plan_revisions where id = new.proposal_id and status = 'proposed') then
    raise exception 'a plan-approval question must name a proposed revision, and % is not one', new.proposal_id;
  end if;
  return new;
end
$$;

create trigger trainer_questions_approval before insert on trainer_questions
  for each row execute function bend_approval_question();

create function bend_approval_answer() returns trigger
language plpgsql set search_path = pg_catalog, public as $$
begin
  if new.body not in ('accept', 'reject')
    and exists (select 1 from public.trainer_questions where id = new.question_id and proposal_id is not null) then
    raise exception 'question % asks for a plan approval; answer accept or reject', new.question_id;
  end if;
  return new;
end
$$;

create trigger trainer_answers_approval before insert on trainer_answers
  for each row execute function bend_approval_answer();

commit;
