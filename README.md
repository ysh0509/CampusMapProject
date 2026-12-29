# 동국대학교 캠퍼스맵 (CampusMapProject)

동국대학교 서울캠퍼스의 실내·실외 보행 길찾기 시스템이다. 지도 원천, 자동 후보, 검토 이력, 공개 그래프를 분리하여 확인되지 않은 경로가 관리자 승인 길찾기에 섞이지 않도록 한다. 별도 공개 OSM 예상 경로 모드는 현장 미검증으로 표시된다. 이 작업 브랜치의 실행 환경은 **로컬 PostgreSQL/PostGIS + Node.js + Python 영상 분석**이며, 기존 호스팅 DB 또는 외부 인증 SDK가 필요하지 않다.

## 다운로드 후 실행

**HTML 파일을 직접 더블클릭하는 방식은 지원하지 않는다.** 브라우저의 `file://` 보안 정책으로 ES 모듈/지도 데이터가 로드되지 않는다. 프로젝트 폴더에서 아래 실행기를 시작한다.

- Windows: `start-campus.cmd`
- macOS/Linux: `./start-campus.sh`
- 또는 Node.js 24 설치 후 `npm ci`, `npm start`, 브라우저에서 `http://127.0.0.1:4174/`.

### 지도 열람 모드 (DB 없이 실행)

실행기에서 **1. Public reference map**을 선택한다. PostgreSQL·Supabase·Docker 없이 캠퍼스 건물, 광장, 주변 보행로 및 역을 **참고 지도**로 표시한다. DB가 연결되지 않으면 승인 그래프를 재사용하거나 추정 경로를 안내하지 않는다. 공개 참고 자료에 대한 데이터 출처·미연결 상태를 화면에 표시한다.

### 관리자 및 DB 연결 (필요한 때만 실행)

Node.js 24와 Docker Desktop/Engine이 준비되어 있으면 실행기에서 **2. Local administrator and database**를 선택하거나 실행한다.

```bash
npm run local:setup:docker
```

실행기가 Docker 엔진, 기존 캠퍼스맵 DB 컨테이너 및 루프백 포트를 확인한다. 처음 실행하면 12자 이상의 로컬 DB 비밀번호를 입력하고 기존 스키마 SQL로 새 데이터베이스를 구성한다. 기동 상태와 스키마를 실제 확인한 뒤 초기 관리자 계정이 없을 때만 등록 화면을 실행한다. 로그인 후 관리 대시보드에서 지도·분석·하드웨어·펌웨어 파일 준비·계정을 사용할 수 있다. 이미 실행 중인 DB는 종료하지 않으며 이 실행기가 시작한 DB만 서버 종료 시 중지한다. 기존 볼륨/DB를 삭제하거나 데이터를 초기화하지 않는다. 기존 컨테이너의 자동 재시작 정책은 임의 변경하지 않으므로 필요한 경우 명시적으로 중지한다.

Docker 대신 이미 보유한 로컬 PostgreSQL 17/PostGIS 3.5를 사용할 수 있다. DB가 없는 경우 `database/schema/*.sql`을 이름 순서대로 적용한 **새 DB**를 별도로 준비한다. 실행기에서 **3. Local administrator (existing PostgreSQL/PostGIS)** 을 선택하면 이미 준비한 로컬 DB의 포트·DB명·사용자·비밀번호를 입력할 수 있다. 환경변수 `LOCAL_DB_HOST` (loopback), `LOCAL_DB_PORT`, `LOCAL_DB_NAME`, `LOCAL_DB_USER`, `LOCAL_DB_PASSWORD`를 미리 설정하면 입력을 생략한다. 직접 다음 명령을 실행해도 된다.

```bash
npm run local:setup:native
```

최초 관리자는 필요 시 `npm run local:admin:bootstrap`으로 등록한다. 기존 DB의 스키마가 부족한 경우 일관된 DB 덤프와 원본 미디어를 백업한 다음 복원 환경에서 `npm run local:upgrade -- --apply-additive`를 검증하고 적용한다. 기존 원격 Supabase 데이터는 현재 코드만으로 복원되지 않으므로 실제 원본 덤프/미디어가 없는 경로·평면도·장치 정보는 승인되었다고 표시하지 않는다.

로컬 실행 기준 상태는 시작 화면과 로그인 화면에서 확인할 수 있다. `/api/campus/runtime`은 연결/스키마/초기 관리자 준비 상태만 제공하며 자격증명·계정 식별자·원시 DB 오류를 노출하지 않는다. 외부 공개용 서버가 아니며 DB와 관리자 서버 모두 루프백 전용이다. 평면도 분석을 사용하려면 `python -m pip install -r vision/floorplan-requirements.txt`, 필요시 Tesseract/Poppler 및 `LOCAL_FLOORPLAN_PYTHON`을 준비한다.

### 기능
- 실외 지도 및 실내·실외 통합 경로: 균형 경로, 최소 예상 시간, 계단 회피 3가지 선택지와 검토된 지도 자료.
- 혼합 경로 구조: 복도·계단·출입구는 확정 그래프, 로비·광장 등은 실제 승인 보행면 및 장애물로부터 요청 시 경로 계산. 모든 위치 조합을 미리 저장하지 않는다.
- 평면도: JPG/PNG/PDF, 건물·층 선택 또는 입력, 원근 보정 및 자동 벡터·호실·출입 후보 생성. 원본 사진 대신 벡터 재도면 표시, 부족한 품질은 재촬영 또는 검토 요청. 실제 확인·축척·승인 전 공개하지 않는다.
- 변경: 평면도와 지도 그래프의 원자 교체, 호실·시설·개방형 영역 및 장치 관측 대상·경로 제한 대응. 과거 버전·검토 이력 보존.
- 관리: 로컬 계정/권한·승인 감사, 장치·카메라 메타데이터·관측 검토 및 펌웨어 스테이징. 별도 관리자 공간 분석 화면에서 원본 영상·탑뷰·보정·FPS를 실제 로컬 분석 서비스로 연결할 수 있다(`vision/SPATIAL_TOPVIEW.md`). 물리 장치 전송·OTA는 외부 연결 및 별도 검증이 필요하다.

## 검증 및 자료
- `npm test`: 계약·단위·회귀 테스트.
- `npm run test:vision`: 실제 토큰 인증 Python HTTP 경계·합성 프레임·카메라 미사용 엔진 검증.
- `npm run test:startup`: DB 미연결 실제 로컬 HTTP, 관리자 인증 차단, 프로젝트 하위 경로 정적 참고 지도 자료 검증.
- `npm run test:e2e:http`: 별도의 합성 DB를 생성하여 HTTP/DB 경로만 검증한다. 검사하지 않은 브라우저 항목을 명시하며 전체 E2E를 대체하지 않는다.
- `npm run test:floorplan`: 영상 분석 테스트.
- `npm run test:e2e`: 전용 로컬 PostgreSQL/PostGIS 테스트 서버(127.0.0.1:55432, campus_flow 역할에 DB 생성 및 확장 권한), psql 클라이언트와 Python Playwright/Chromium을 준비한 상태에서 새 난수 이름 DB를 자동 생성한다. 기존 DB 이름을 받지 않고 분석용 합성 도면만 사용한다. 결과 DB는 검사할 수 있도록 남긴다. 관리자 ZIP 다운로드와 API 종료 후 정적 호스트 브라우저 테스트도 수행한다.
- `database/tests/phase1-integration.sql`: PostgreSQL/PostGIS의 기존 통합 계약.
- `database/tests/*live-smoke.mjs`, `*browser-smoke.py`: 실제 분리 DB/API/Chromium 검증. **실제 사용자 데이터베이스에서 실행하지 말 것.**
- `docs/local-runtime-cutover-20261228.md`: 단계별 전환 및 성능 기록.
- `docs/floorplan-vectorization.md`: 평면도/교체 및 운영 상태 이관.
- `docs/hybrid-campus-routing.md`: 혼합 경로와 지도 근거.
- `docs/campus-interface-design.md`: 지도·역 접근 및 디자인.
- `docs/local-validation-console.md`: 관리자 검증 콘솔.

현장 자료가 없는 실제 출입구·강의실·연결은 추가 승인 자료가 확보될 때까지 보류한다. 공개 지도 표시는 검토 후보의 통행 가능성을 의미하지 않는다. 기존 운영 DB 덤프 및 실제 장치 계약은 확보되지 않았으므로 운영 이관·배포 검증과 코드 구현 검증은 구분한다. OSM 파생 자료는 © OpenStreetMap contributors, ODbL 적용.

## 상시 서버 없는 지도 배포 (선택한 운영 구조)

현장 지도 관리자가 필요할 때만 DB와 관리자 서버를 실행한다. 검토·승인된 데이터만 별도 정적 웹 폴더로 내보낸다.

```bash
npm run export:static -- dist/campus-20261228
```

새 폴더만 허용한다. 공개 파일에 관리자 화면, 로컬 서버 코드, DB 원본·자격증명, 미승인 노드/엣지, 원본 평면도 사진은 포함하지 않는다. 정적 폴더는 HTTPS 정적 호스팅의 루트 또는 경로 아래에 올릴 수 있다. DB가 꺼져도 브라우저가 경로를 계산한다. 승인된 지도 정합과 SHA-256 데이터 검증을 사용한다. 새로운 승인 데이터가 생기면 새 폴더로 내보내고 정적 호스트에 새 릴리스를 배포한다. 이 명령은 파일 생성만 하며 외부 사이트 배포를 실행하지 않는다.

정적 릴리스는 생성 시점의 검토된 경로만 제공한다. 혼잡도 실시간 공급·장치 명령·예약 상태 자동 변경은 연결하지 않는다. 현재 차단된 경로는 자동 재개하지 않으며, 알려진 미래 통행 제한 및 공사와 교차하는 경로와 개방 영역은 보수적으로 제외한다. 실제 현장 통제 병행 확인이 필요하다. 실시간 모드가 필요할 때만 별도 API/DB 확장을 연결한다.

관리 화면 `/html/admin/local/local_db_validation.html`의 **정적 웹 ZIP 내보내기** 버튼도 같은 승인 전용 생성기를 이용한다. 관리자 인증과 로컬 확인이 필요하고, ZIP은 사용자에게만 다운로드된다. 정적 ZIP을 풀어 별도 호스트에 올리는 작업은 운영자의 명시적인 배포 절차다. 공개 빌드와 기존 관리자/DB 백업은 별도 보관한다.

## DB 없이 OSM 실외 예상 길찾기

`start-campus.cmd` / `start-campus.sh` 실행 후 첫 화면의 **DB 없이 실외 길찾기**를 선택한다. 모바일은 **모바일 길찾기** 링크를 선택한다. 승인 지도와 별도이며 관리자 DB에 임의 승인 레코드를 삽입하지 않는다. 건물·광장·카페 인근 보행 지점은 기존 노드로만 연결하며 문/층/건물 내부 접근을 의미하지 않는다.

상시 서버가 필요 없는 별도 정적 배포본은 아래 명령으로 생성한다. 관리자 DB나 비밀정보가 필요 없다.

```sh
npm run export:osm -- ./public-osm
```

OSM 원본 날짜 2026-12-28, 2026-12-30 원천 지도 API 재조회로 way 버전·연속 노드·좌표를 대조. ODbL 1.0, © OpenStreetMap contributors. 로터스관 관련 경로 및 미확인 출입구는 보류한다. 차량 혼용도로는 별도 비용을 부여하되 현장 안전을 보증하지 않는다. 경사도는 수치지도 TIN 추정치이며 짧은 구간은 미확인. 계단 회피는 휠체어 접근성 인증이 아니다. 실내 및 승인 DB 지도는 기존 방식으로만 운영한다. 실제 통제와 출입 제한 안내가 우선한다. 원천 자료와 생성 코드: `database/seed/dgu-osm-routing-source-verification.json`, `server/osm-advisory-routing.mjs`. [OSM 저작권 및 라이선스](https://www.openstreetmap.org/copyright).
