begin;

set search_path = campus_flow, public;

create or replace function set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create or replace function reject_history_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception '% is append-only', tg_table_name using errcode = '55000';
end;
$$;

create or replace function enforce_candidate_promotion()
returns trigger
language plpgsql
as $$
begin
  if (new.promoted_node_id is not null or new.promoted_edge_id is not null)
     and new.status not in ('APPROVED', 'MODIFIED') then
    raise exception 'Only APPROVED or MODIFIED candidates may reference confirmed routing entities';
  end if;
  return new;
end;
$$;

create or replace function validate_candidate_decision_state()
returns trigger
language plpgsql
as $$
declare
  latest_decision candidate_status;
begin
  if new.status = 'CANDIDATE' then
    return new;
  end if;

  select decision
    into latest_decision
    from candidate_decisions
   where candidate_id = new.id
   order by decision_timestamp desc, id desc
   limit 1;

  if latest_decision is null or latest_decision <> new.status then
    raise exception 'Candidate status % requires a matching append-only decision', new.status;
  end if;
  return new;
end;
$$;

create or replace function record_candidate_decision(
  p_candidate_id uuid,
  p_decision candidate_status,
  p_decided_by uuid,
  p_final_geometry geometry default null,
  p_final_payload jsonb default null,
  p_reason text default null
)
returns uuid
language plpgsql
as $$
declare
  selected_candidate candidates%rowtype;
  decision_id uuid;
begin
  if p_decision not in ('APPROVED', 'REJECTED', 'MODIFIED', 'ARCHIVED') then
    raise exception 'Invalid review decision: %', p_decision;
  end if;

  select * into selected_candidate
    from candidates
   where id = p_candidate_id
   for update;

  if not found then
    raise exception 'Candidate % not found', p_candidate_id;
  end if;

  if p_decision = 'MODIFIED'
     and (p_final_geometry is null or p_final_payload is null) then
    raise exception 'MODIFIED decisions require final geometry and payload';
  end if;

  insert into candidate_decisions (
    candidate_id, decision, original_geometry, final_geometry,
    original_payload, final_payload, reason, decided_by, generator_version_id
  ) values (
    selected_candidate.id, p_decision, selected_candidate.original_geometry,
    p_final_geometry, selected_candidate.original_payload, p_final_payload,
    p_reason, p_decided_by, selected_candidate.generator_version_id
  ) returning id into decision_id;

  update candidates
     set status = p_decision,
         final_geometry = case
           when p_decision = 'APPROVED' then original_geometry
           when p_decision = 'MODIFIED' then p_final_geometry
           else null
         end,
         final_payload = case
           when p_decision = 'APPROVED' then original_payload
           when p_decision = 'MODIFIED' then p_final_payload
           else null
         end
   where id = p_candidate_id;

  return decision_id;
end;
$$;

create trigger campuses_updated_at before update on campuses
for each row execute function set_updated_at();
create trigger buildings_updated_at before update on buildings
for each row execute function set_updated_at();
create trigger floors_updated_at before update on floors
for each row execute function set_updated_at();
create trigger spaces_updated_at before update on spaces
for each row execute function set_updated_at();
create trigger routing_nodes_updated_at before update on routing_nodes
for each row execute function set_updated_at();
create trigger entrances_updated_at before update on entrances
for each row execute function set_updated_at();
create trigger routing_edges_updated_at before update on routing_edges
for each row execute function set_updated_at();
create trigger candidates_updated_at before update on candidates
for each row execute function set_updated_at();
create trigger admin_principals_updated_at before update on admin_principals
for each row execute function set_updated_at();

create trigger candidate_promotion_guard before insert or update on candidates
for each row execute function enforce_candidate_promotion();

create constraint trigger candidate_decision_state_guard
after insert or update of status on candidates
deferrable initially deferred
for each row execute function validate_candidate_decision_state();

create trigger candidate_decisions_append_only before update or delete on candidate_decisions
for each row execute function reject_history_mutation();
create trigger audit_events_append_only before update or delete on audit_events
for each row execute function reject_history_mutation();

comment on table candidates is
  'Generated proposals. Rows do not enter routing_nodes/routing_edges until a human decision is recorded.';
comment on table candidate_decisions is
  'Append-only feedback dataset preserving generator version, original proposal, final position and actor.';
comment on table routing_edges is
  'Static routable topology and base cost. Live congestion/restrictions are stored separately in route_edge_state.';

commit;
