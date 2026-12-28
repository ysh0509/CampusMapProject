# 동국대학교 캠퍼스맵 (CampusMapProject)

동국대학교 서울캠퍼스의 실내·실외 보행 길찾기 시스템이다. 지도 원천, 자동 후보, 검토 이력, 공개 그래프를 분리하여 확인되지 않은 경로가 공개 길찾기에 섞이지 않도록 한다. 이 작업 브랜치의 실행 환경은 **로컬 PostgreSQL/PostGIS + Node.js + Python 영상 분석**이며, 기존 호스팅 DB 또는 외부 인증 SDK가 필요하지 않다.

## 빠른 시작 (로컬 검증·운영자용)

요구 환경: Node.js 24, PostgreSQL 17/PostGIS 3.5 또는 Docker Compose, Python 3 및 Tesseract OCR(PDF 입력에는 Poppler), 영상 의존성 목록은 `vision/floorplan-requirements.txt` 참조. 기본 실행은 루프백 전용이다.

1. `npm ci` 및 `python -m pip install -r vision/floorplan-requirements.txt`를 실행한다. Python 실행 파일이 기본 경로에 없다면 `LOCAL_FLOORPLAN_PYTHON` 설정을 확인한다.
2. 기존 DB가 없는 경우에만 `database/local/compose.yaml`의 로컬 DB를 시작한다. `CAMPUS_FLOW_DB_PASSWORD`를 현재 쉘에 비공개로 설정한 뒤 `docker compose -f database/local/compose.yaml up -d` 실행. 기본 호스트 포트 55432. 기존 데이터베이스는 삭제하거나 초기화하지 않는다.
3. DB 연결 환경변수 `LOCAL_DB_HOST=127.0.0.1`, `LOCAL_DB_PORT=55432`, `LOCAL_DB_NAME=campus_flow`, `LOCAL_DB_USER=campus_flow`, `LOCAL_DB_PASSWORD`를 설정한다. 새 DB라면 `npm run local:admin:bootstrap`으로 초기 관리자 계정을 대화형 생성한다. 기존 계정은 초기화하지 않는다.
4. `npm start`로 실행한다. 기본 관리 모드는 DB 계정 인증 필수이다. 지도 화면은 `http://127.0.0.1:4174/`, 관리 화면은 아래 문서의 링크를 참조한다. 별도 TLS·서비스 배포 설정 없이 외부 공개하지 않는다.
5. 기존 로컬 DB는 일관된 DB 덤프와 원본 미디어를 백업한 뒤 `npm run local:upgrade -- --apply-additive`를 실행한다. 복원 환경에서 먼저 검증한다.

### 기능
- 실외 지도 및 실내·실외 통합 경로: 균형 경로, 최소 예상 시간, 계단 회피 3가지 선택지와 검토된 지도 자료.
- 혼합 경로 구조: 복도·계단·출입구는 확정 그래프, 로비·광장 등은 실제 승인 보행면 및 장애물로부터 요청 시 경로 계산. 모든 위치 조합을 미리 저장하지 않는다.
- 평면도: JPG/PNG/PDF, 건물·층 선택 또는 입력, 원근 보정 및 자동 벡터·호실·출입 후보 생성. 원본 사진 대신 벡터 재도면 표시, 부족한 품질은 재촬영 또는 검토 요청. 실제 확인·축척·승인 전 공개하지 않는다.
- 변경: 평면도와 지도 그래프의 원자 교체, 호실·시설·개방형 영역 및 장치 관측 대상·경로 제한 대응. 과거 버전·검토 이력 보존.
- 관리: 로컬 계정/권한·승인 감사, 장치·카메라 메타데이터·관측 검토 및 펌웨어 스테이징. 물리 장치 전송·OTA는 외부 연결 및 별도 검증이 필요하다.

## 검증 및 자료
- `npm test`: 계약·단위·회귀 테스트.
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
