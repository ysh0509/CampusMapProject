# 캠퍼스 그래프의 물리 엣지와 방향성 아크 분리

## 1. 기존 구조의 문제

기존 PostgreSQL에는 고유 routing_edges.id가 존재했지만 브라우저 graph DTO가 식별자를 버렸다. 방향별 edgeMap[from+'-'+to]는 동일 두 노드 사이에서 마지막 입력 엣지가 앞선 엣지를 덮어썼다. A*/Dijkstra는 모든 adjacency 엣지를 비교하면서도 노드 경로만 반환했고, 렌더러와 예상시간 계산은 덮어쓴 node-pair lookup을 사용했다. 따라서 계단 회피 모드로 보행로를 골라도 계단의 geometry/거리/혼잡도를 보여 줄 수 있었다. 단방향 반대편 탐색의 fallback도 실제 선택과 다른 geometry를 반환할 위험이 있었다. 실내 페이지에는 별도 node-pair 지도와 역방향 경사의 부호를 보존하지 않는 그래프 구현이 있어 추가 불일치가 있었다.

## 2. 신규 구조 및 공통 계약

- 물리 엣지: PostgreSQL UUID edgeId. 레거시 테스트의 문자열 id도 동일 방식으로 취급하며, 누락/중복 물리 id는 생성 거부.
- 방향 아크: arcId = edgeId + ':F' | ':R'. F는 DB 원본 from→to, R은 양방향 엣지만 허용된 뒤집기. 역방향은 from/to, geometry 순서, elevation diff 부호를 일관되게 변경한다. Transfer의 bidirectional에도 DB 원본 방향을 보존한다.
- 공통 buildRoutingGraph: 공개 실내·외·통합 뷰가 모두 사용. graph adjacency는 다중 아크를 모두 보존하고 arcMap은 유일 아크 식별자 조회, edgeMap은 유일한 방향쌍만 남긴 호환 지도, parallelArcs는 모호한 방향쌍에 한해서만 배열을 저장한다. 존재하지 않는 양단·중복 id는 실패 처리한다. 동률 평행 아크는 UUID+방향 lexical 정렬에 의해 입력 순서와 무관하게 선택한다.
- findRoute: 각 relaxation의 predecessor로 실제 선택한 edge object를 저장한다(별도의 이중 predecessor Map 없음). 식별 가능한 그래프의 결과는 종전 path에 arcIds, distanceM, estimatedSeconds, graphRevision을 추가한다. 각 아크 from/to와 chain cost가 반환 totalCost와 일치해야 한다. 이미 확정된 노드의 predecessor를 변경하지 않는다. findPath는 계속 노드 배열 반환. 구버전 직접 전달 그래프(arc 식별자 없음)는 종전 필드/동작을 유지해 계약 테스트와 비-UI 호출자 호환을 보존한다.
- routeArcAt: route의 ETag와 현 그래프 snapshot ETag 일치, 선택 아크 배열 길이 및 from/to 일치 필수. 실제 식별된 route에서 arcIds 누락 시 임의 fallback 금지. 호환 node-array에서도 유일 forward pair만 조회 가능; 반대 방향 또는 병렬쌍 임의 조회 금지.
- estimatedSeconds는 선택 arc의 현재 fastest 비용 정책(경사·계단·혼잡·제한 penalty 포함) 합, distanceM는 선택 arc의 distance 합. 목적함수와 실제 시간 레이블을 구분. 계단 회피를 휠체어 접근성 보장으로 간주하지 않는다.
- makeRoutingWorkerGraph: worker에 필요한 topology·좌표·비용 scalar·arc ID·ETag만 복제하고 렌더용 path_points/legacy lookup/표시 metadata는 제외. worker 응답은 실제 선택한 arc IDs를 반환, main은 동일 snapshot의 geometry를 조회. snapshot 갱신 시 재초기화.
- UI: 실외/실내/통합/모바일 모두 실제 route 또는 동일 arcIds를 포함한 경로 segment 사용. 실외 → 실내 페이지 이동도 ETag에 묶인 선택 indoor arc를 localStorage에 넘겨 최신 snapshot에서 다시 확인 후 표시. 폐기된 map_outdoor1 URL은 단일 유지보수 모듈 import로 통합.

## 3. 검증

- 기존 route contract + public/local runtime 15/15; 전용 arc 9/9. 원본 병렬 stairs/walk 선택과 geometry 비교, 반대방향·편도, DB 방향 transfer, 동률 입력 순서, stale/mismatch/ambiguous rejection, same-floor/vertical, worker structured clone, no route/same node, orphan/duplicate rejection.
- 실제 Chromium 브라우저에서 synthetic mock snapshot으로 desktop outdoor profile geometry 변화, indoor handoff (UUID:F,ETag) 및 동일 건물 경로 표시, mobile 동일 profile 선택 확인. 외부 지도/기타 요청 모두 차단, 페이지 오류 0, 실제 운영 DB 접근 없음. Mezzanine (floor_key=MZ, floor_number=null) 표시 및 승인 SVG floor-redraw API를 통한 이미지 렌더까지 확인했으며 원본 이미지는 요청하지 않았다.
- node --test database/tests/routing-arc-identity.test.mjs
- node --expose-gc database/tests/routing-arc-performance-benchmark.mjs [baseline_commit]
- CAMPUS_CHROMIUM=/path/to/chromium python database/tests/routing-arc-browser-smoke.py
- 측정 원천/반복값: [routing-arc-performance-results.json](../database/tests/routing-arc-performance-results.json).

## 4. 성능·메모리 및 trade-off

12,000 synthetic 노드(23,997 물리 엣지·47,994 방향 아크, 엣지당 16 geometry 좌표) 기준 교차 측정 중앙값:

|항목|기존|변경|
|---|---:|---:|
|main graph 작성|49.55 ms|89.70 ms|
|Worker 전달 자료 작성 + structuredClone|420.12 ms|134.00 ms|
|V8 serialized bytes (전달 크기 지표)|23,767,277 B|10,487,469 B|
|3프로필 Dijkstra 근거리|0.322 ms|0.381 ms|
|3프로필 Dijkstra 장거리|46.91 ms|58.13 ms|

정확한 아크 식별과 endpoint 정합 검증, 거리/시간 근거 산출 비용으로 main 및 route 계산은 일부 증가했다. worker는 geometry/lookup을 운반하지 않아 전송 준비/복제 중앙값은 68.1% 감소, V8 직렬화 데이터는 55.9% 감소하였다. 순수 계산·V8 복제 합성 실험이며 DB+브라우저 전 구간 응답시간, 운영 전체 성능·RAM은 아니다. API/운영 측정이 별도로 필요하다.

## 5. 별도 구조 개선 경계

이번 변경은 아크 식별·투영·worker payload 정합성 범위에 한정된다. SQL 복합 campus/좌표 frame FK, geometry/plan version, 후보 provenance 정규화, 승인 이력 및 static/dynamic revision 분리는 별도 마이그레이션으로 확인해야 한다. 기존 A* heuristic의 모든 혼합 좌표계/부정확한 거리 조건에 대한 허용성·일관성 전수검증을 아직 주장하지 않는다. Dijkstra와 원본 비교 및 frame 간 정확 lower-bound 검증을 별도 수행 권고한다.
