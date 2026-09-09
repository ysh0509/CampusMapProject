# CAMPUS FLOW 로컬 DB 검증 콘솔

## 목적

기존 Supabase 프로젝트를 변경하지 않고 Phase 1 로컬 PostgreSQL/PostGIS 스키마와 마이그레이션 준비 상태를 확인한다. 화면의 수치와 상태는 정적 예시가 아니라 로컬 DB 조회 결과다.

## 실행

프로젝트 루트에서 다음 명령을 실행한다.

```powershell
docker compose -f database/local/compose.yaml up -d
npm run local:validation:docker
```

브라우저에서 `http://127.0.0.1:4174/html/admin/local/local_db_validation.html`을 연다.

테이블 상세 탐색기는 `http://127.0.0.1:4174/html/admin/local/local_table_detail.html?table=campuses`에서 시작한다. 왼쪽 목록으로 22개 도메인 테이블을 전환할 수 있으며 각 URL의 `table` 값은 서버 allowlist로 제한된다.

실행 스크립트는 Docker 컨테이너의 DB 환경을 현재 프로세스에만 전달한다. 비밀번호를 소스 코드, HTML 또는 브라우저 API 응답에 기록하지 않는다.

## 화면에서 검증하는 항목

- PostgreSQL/PostGIS 연결 및 버전
- Phase 1 테이블, enum, 함수, 트리거 수
- 노드·엣지·상태·스냅 후보 데이터 수
- 첨부 Supabase 테이블의 Phase 1 매핑 및 전환 준비 상태
- 트랜잭션 롤백 방식의 통합 SQL 검증 결과
- 실제 데이터 마이그레이션 잠금 사유와 필요한 선행 조건
- 테이블별 컬럼 계약, 실제 행, 전체 필드 인스펙터와 데이터 대기 상태

## 현재 제한

- 첨부 자료는 DDL 문맥이며 실제 Supabase 행 데이터는 포함하지 않는다.
- 기존 `node_type`, `edge_type` enum 값 정의가 없어 값 변환 규칙 확정이 필요하다.
- `indoor_edges`가 참조하는 비용·속성 컬럼은 첨부에 생략되어 원본 DDL 확인이 필요하다.
- 원격 Supabase 읽기 및 실제 데이터 이관 기능은 의도적으로 비활성화되어 있다.
- 테이블 상세 API는 읽기 전용이며 인증 식별자, 내부 객체 키, 작업 payload와 감사 전후 상태를 마스킹한다.
