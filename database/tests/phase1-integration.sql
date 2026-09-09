\set ON_ERROR_STOP on

begin;
set search_path = campus_flow, public;
set constraints candidate_decision_state_guard immediate;

do $$
declare
  table_count integer;
begin
  select count(*) into table_count
    from information_schema.tables
   where table_schema = 'campus_flow'
     and table_type = 'BASE TABLE';
  if table_count <> 23 then
    raise exception 'Expected 23 domain tables, found %', table_count;
  end if;
  if not exists (select 1 from pg_extension where extname = 'postgis') then
    raise exception 'PostGIS extension is not installed';
  end if;
end;
$$;

insert into campuses (id, code, name)
values ('00000000-0000-0000-0000-000000000001', 'TEST', 'Regression Campus');

insert into service_areas (id, campus_id, code, name)
values (
  '00000000-0000-0000-0000-000000000002',
  '00000000-0000-0000-0000-000000000001',
  'TEST-AREA',
  'Regression Area'
);

insert into generator_versions (
  id, generator_key, version, algorithm, feature_schema, parameters
) values (
  '00000000-0000-0000-0000-000000000010',
  'NODE_GENERATOR', 'NODE_GENERATOR_V1', 'fixture', '{}', '{}'
);

insert into candidates (
  id, campus_id, entity_kind, generator_version_id, candidate_score,
  feature_set, original_geometry, original_payload
) values (
  '00000000-0000-0000-0000-000000000020',
  '00000000-0000-0000-0000-000000000001',
  'NODE', '00000000-0000-0000-0000-000000000010', 0.9,
  '{"intersection": true}', st_setsrid(st_point(127.0, 37.0), 4326),
  '{"kind": "INTERSECTION"}'
);

do $$
declare
  blocked boolean := false;
begin
  begin
    update candidates
       set status = 'APPROVED'
     where id = '00000000-0000-0000-0000-000000000020';
  exception when others then
    if sqlerrm like 'Candidate status APPROVED requires a matching append-only decision%' then
      blocked := true;
    else
      raise;
    end if;
  end;
  if not blocked then
    raise exception 'Candidate status bypass was not blocked';
  end if;
end;
$$;

select record_candidate_decision(
  '00000000-0000-0000-0000-000000000020',
  'APPROVED',
  '00000000-0000-0000-0000-000000000099',
  null,
  null,
  'integration approval'
);

do $$
begin
  if not exists (
    select 1 from candidates
     where id = '00000000-0000-0000-0000-000000000020'
       and status = 'APPROVED'
       and final_geometry is not null
  ) then
    raise exception 'Approval workflow did not finalize the candidate';
  end if;
end;
$$;

insert into routing_nodes (
  id, campus_id, code, scope, kind, coordinate_space, position,
  source_position, source_kind, approved_at, approved_by, service_area_id
) values (
  '00000000-0000-0000-0000-000000000030',
  '00000000-0000-0000-0000-000000000001',
  'OUT_TEST_1', 'OUTDOOR', 'INTERSECTION', 'WGS84',
  st_setsrid(st_point(127.0, 37.0), 4326),
  '{"lat": 37.0, "lng": 127.0}', 'MANUAL', now(),
  '00000000-0000-0000-0000-000000000099',
  '00000000-0000-0000-0000-000000000002'
);

update candidates
   set promoted_node_id = '00000000-0000-0000-0000-000000000030'
 where id = '00000000-0000-0000-0000-000000000020';

do $$
declare
  blocked boolean := false;
begin
  begin
    insert into routing_nodes (
      campus_id, code, scope, kind, coordinate_space, position,
      source_position, source_kind, approved_at, approved_by, service_area_id
    ) values (
      '00000000-0000-0000-0000-000000000001',
      'BAD_SRID', 'OUTDOOR', 'WAYPOINT', 'WGS84', st_point(1, 1),
      '{}', 'MANUAL', now(), '00000000-0000-0000-0000-000000000099',
      '00000000-0000-0000-0000-000000000002'
    );
  exception when check_violation then
    blocked := true;
  end;
  if not blocked then
    raise exception 'Invalid outdoor SRID was not blocked';
  end if;
end;
$$;

do $$
declare
  local_input timestamp := timestamp '2026-08-11 09:30:00';
  stored_instant timestamptz;
begin
  stored_instant := local_timestamp_to_utc(
    '00000000-0000-0000-0000-000000000001', local_input
  );
  if stored_instant <> timestamptz '2026-08-11 00:30:00+00' then
    raise exception 'Asia/Seoul local input was not converted to the expected UTC instant';
  end if;
  if utc_timestamp_to_local(
       '00000000-0000-0000-0000-000000000001', stored_instant
     ) <> local_input then
    raise exception 'UTC instant was not converted back to the original local input';
  end if;
end;
$$;

do $$
declare
  protected boolean := false;
begin
  begin
    update candidate_decisions set reason = 'tampered';
  exception when sqlstate '55000' then
    protected := true;
  end;
  if not protected then
    raise exception 'Candidate decisions are not append-only';
  end if;
end;
$$;

insert into audit_events (action, target_type, target_id)
values ('TEST', 'candidate', '00000000-0000-0000-0000-000000000020');

do $$
declare
  protected boolean := false;
begin
  begin
    delete from audit_events;
  exception when sqlstate '55000' then
    protected := true;
  end;
  if not protected then
    raise exception 'Audit events are not append-only';
  end if;
end;
$$;

do $$
begin
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'campus_flow'
       and table_name = 'routing_edges'
       and column_name in ('congestion_cost', 'dynamic_restriction_cost')
  ) then
    raise exception 'Dynamic costs leaked into static routing_edges';
  end if;
  if (select count(*) from information_schema.columns
       where table_schema = 'campus_flow'
         and table_name = 'route_edge_state'
         and column_name in ('congestion_cost', 'dynamic_restriction_cost')) <> 2 then
    raise exception 'Dynamic edge state cost columns are missing';
  end if;
end;
$$;

rollback;
