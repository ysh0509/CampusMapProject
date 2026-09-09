# 기존 Supabase 스키마 매핑

`legacy-schema-map.json`은 사용자가 제공한 기존 Supabase 테이블 정의를 Phase 1 로컬 스키마와 대조한 준비도 목록이다.

- `core`: 캠퍼스 길찾기 데이터로 직접 전환 대상인 테이블
- `operations`: 운영·장치 데이터로 별도 보존 또는 후속 모델링 대상인 테이블
- `excludedTables`: 현재 CAMPUS FLOW 길찾기 도메인과 무관해 전환 범위에서 제외한 테이블

첨부 문서는 실행 가능한 전체 DDL이 아니라 문맥 자료다. 따라서 누락된 enum 값이나 생략된 컬럼을 추정해 실제 마이그레이션을 실행하지 않는다. 해당 불확실성은 각 항목의 `blockers`와 로컬 검증 화면에 그대로 표시한다.
