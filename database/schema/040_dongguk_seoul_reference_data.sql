begin;

set search_path = campus_flow, public;

insert into campuses (id, code, name, timezone)
values (
  '10000000-0000-0000-0000-000000000001',
  'DGU-SEOUL',
  '동국대학교 서울캠퍼스',
  'Asia/Seoul'
)
on conflict (code) do update
set name = excluded.name,
    timezone = excluded.timezone;

insert into service_areas (
  id, campus_id, code, name, country_code, administrative_level, timezone, source_ref
)
values
  (
    '11000000-0000-0000-0000-000000000001',
    '10000000-0000-0000-0000-000000000001',
    'SEOUL-JUNGGU-PIL', '필동', 'KR', 'ADMINISTRATIVE_DONG', 'Asia/Seoul',
    '{"authority":"서울특별시 중구청","scope":"행정동","boundary_status":"PENDING_OFFICIAL_GEOMETRY"}'::jsonb
  ),
  (
    '11000000-0000-0000-0000-000000000002',
    '10000000-0000-0000-0000-000000000001',
    'SEOUL-JUNGGU-JANGCHUNG', '장충동', 'KR', 'ADMINISTRATIVE_DONG', 'Asia/Seoul',
    '{"authority":"서울특별시 중구청","scope":"행정동","boundary_status":"PENDING_OFFICIAL_GEOMETRY"}'::jsonb
  )
on conflict (campus_id, code) do update
set name = excluded.name,
    timezone = excluded.timezone,
    source_ref = excluded.source_ref,
    is_active = true;

insert into buildings (campus_id, code, name, source_kind, source_ref)
values
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B001', '명진관', 'MAP', '{"official_map_number":"1","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B002', '본관(남산홀)', 'MAP', '{"official_map_number":"2","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B003', '만해관', 'MAP', '{"official_map_number":"3","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B004', '법학관', 'MAP', '{"official_map_number":"4","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B005', '정각원', 'MAP', '{"official_map_number":"5","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B006', '혜화관', 'MAP', '{"official_map_number":"6","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B007', '혜화별관', 'MAP', '{"official_map_number":"7","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B008', '경영관', 'MAP', '{"official_map_number":"8","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B009', '사회과학관', 'MAP', '{"official_map_number":"9","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B010', '문화관', 'MAP', '{"official_map_number":"10","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B011', '학술관', 'MAP', '{"official_map_number":"11","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B012', '박물관', 'MAP', '{"official_map_number":"12","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B013', '다향관', 'MAP', '{"official_map_number":"13","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B014', '금강관', 'MAP', '{"official_map_number":"14","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B015', '체육관', 'MAP', '{"official_map_number":"15","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B016', '학림관', 'MAP', '{"official_map_number":"16","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B017', '계산관A', 'MAP', '{"official_map_number":"17","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B018', '계산관B', 'MAP', '{"official_map_number":"18","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B019', '학생회관', 'MAP', '{"official_map_number":"19","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B020', '정보문화관Q', 'MAP', '{"official_map_number":"20","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B021', '정보문화관P', 'MAP', '{"official_map_number":"21","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B022', '원흥관1', 'MAP', '{"official_map_number":"22","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B023', '원흥관2', 'MAP', '{"official_map_number":"23","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B024', '원흥별관', 'MAP', '{"official_map_number":"24","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B025', '남산학사(기숙사)', 'MAP', '{"official_map_number":"25","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B026', '신공학관', 'MAP', '{"official_map_number":"26","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B027', '과학관', 'MAP', '{"official_map_number":"27","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B028', '중앙도서관', 'MAP', '{"official_map_number":"28","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B029', '상록원', 'MAP', '{"official_map_number":"29","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B030', '충무로 영상센터', 'MAP', '{"official_map_number":"29","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B031', '반야관', 'MAP', '{"official_map_number":"30","geometry_status":"PENDING"}'),
  ('10000000-0000-0000-0000-000000000001', 'DGU-SEOUL-B032', '명심관', 'MAP', '{"official_map_number":"31","geometry_status":"PENDING"}')
on conflict (campus_id, code) do update
set name = excluded.name,
    source_kind = excluded.source_kind,
    source_ref = excluded.source_ref;

comment on table congestion_observations is
  'Reserved integration boundary only. Real-time congestion enhancement is outside the current implementation scope.';
comment on table route_edge_state is
  'Reserved dynamic-state adapter. Keep empty until a later congestion/restriction integration phase is approved.';

commit;
