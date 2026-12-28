# 평면도 영상 → 검토용 벡터 및 경로 그래프

## 실행

Python 3.10+ 환경에서 `python -m pip install -r vision/floorplan-requirements.txt` 실행 후:

```bash
python vision/floorplan_vectorizer.py --input input.jpg --output proposal.json --svg redraw.svg
python vision/floorplan_vectorizer.py --input input.png --output proposal.json --roi 40,50,1200,800
python vision/floorplan_vectorizer.py --input oblique.jpg --output proposal.json --quad 80,100,1280,130,1230,950,60,900
python database/tests/floorplan-vectorizer.test.py -v
```

`--roi`와 `--quad`는 상호 배타적이다. quad의 순서는 원본 이미지 좌표 기준 좌상→우상→우하→좌하. 자동 제목/범례 검출은 투시 정류가 아닌 영역 자르기이므로 촬영 각도가 큰 사진에 대해 수동 quad를 권장한다. 입력 제한 25 MB, 25 MP, 최소 64 px; 분석 프레임 최대 변 1,800 px. CLI 실패는 비정상 exit(2), 품질 HOLD는 정상 동작 결과(exit 0)다. API에서 최대 실행시간 및 동시성 제한을 별도로 적용해야 한다. 네트워크 호출 없음.

## `campus-floorplan-vector-v1` 계약

- `status`: `REVIEW_REQUIRED` 또는 `HOLD`. 어떤 값도 실측/공식 건물·층 인증, 자동 게시, 피난안전 인증을 뜻하지 않는다.
- `source`: `sha256` (원본 해시), `width/height`(원본 픽셀), `method`(정규화 방법), `transform`(원본→최종 프레임 3×3 행렬, 중첩 배열), `excludedLegendRects`(최종 프레임에 남은 범례 제외 직사각형), `legendMaskDetected`, `annotationMasks`(표식 원 중심·반경 픽셀).
- `plan`: `width/height`, `coordinateSpace:"FLOOR_IMAGE"`, `walls:[{points,confidence,evidence}]`, `corridors:[{points,confidence,evidence}]`, `doors:[{id,points,confidence,evidence,reviewOnly:true}]`, `regions:[{id,points,confidence,evidence,reviewOnly:true,label?,labelConfidence?,labelPosition?,labelEvidence?}]`. 현재 walls는 검출된 어두운 선분의 후보이며 벽 두께/재질 및 방 내부 영역은 확정되지 않는다. corridors는 관찰/추정 중심선 후보.
- `nodes:[{id,kind,point,confidence,evidence}]`: kind는 WAYPOINT/TURN/INTERSECTION. 엘리베이터·계단·비상구·문 분류를 자동 확정하지 않는다.
- `edges:[{id,from,to,points,lengthPx,confidence,evidence}]`: 관찰 마킹/좁은 공간 후보만 연결, 단위 프레임 픽셀, 물리 거리와 방향성 미정. 관찰되지 않은 가림부는 자동 연결하지 않는다.
- `gapCandidates:[{id,from,to,points,lengthPx,confidence,evidence,reviewOnly:true}]`: 현재위치 인쇄 표식 양쪽의 관찰된 공선 경로에 한해 별도 저신뢰 보간 후보. 원래 edges/경로탐색과 분리하여 관리자 확인에만 사용한다. 대립 후보가 여럿이면 제출하지 않는다.
- `quality:{issues:[{code,severity,message}],resubmitRequired,resubmitReasons:[{code,message}],rectification,graphComponents,wallCandidateCount,detailLaplacianVariance,potentialConflictEdgeIds}`. 단순 저해상도, 지원 경로/벽선 부재, 끊어진 그래프 등 재촬영/다른 도면 요청 사유를 구체화.
- `identityHints:[]`: 이 분석기는 건물명/층을 OCR으로 확정하지 않는다. 공식 건물/층 선택 또는 입력은 통합 서비스에서 관리자가 확인해야 한다.
- `warnings`, `metrics`, `svg`: 벡터 SVG는 흰 배경과 수치 선분/노드만 사용하며 원본 사진이나 데이터 URL, 외부 링크를 내장하지 않는다. 원본은 별도 비공개 provenance 저장소에 보관할 수 있다.

## 동작 및 한계

제목/범례 분리 → 선택적 원근정류 → 색 대비 기반 빨간 경로 마킹 분리 (흐려진 색도 국소 상대 색으로 검출) → 현재 위치 표식 제외 → 세선화 → 픽셀 그래프 및 짧은 가지 제거 → 굴곡점/분기 노드화 → Hough 기반 독립 벽선 후보 → 벡터 재작성. 흑백 도면은 관찰된 폐쇄 복도와 인접 공간, 연결성 및 실제 빈 영역 지지가 충분할 때만 REVIEW_REQUIRED 후보로 제공하며 나머지는 HOLD한다. 점선/다양한 도면 기호, 포털/방의 실제 접근성, 층간 연결, 완전한 방 윤곽·호실, 일방통행, 축척, 반사 및 겹침은 별도 검토가 필요하다. 신뢰도는 통계적으로 보정된 확률이 아니라 보수적 증거 등급이다. 사진 형상·기호와 실제 현장이 일치하는지 검증해야 하며 공식 피난안내를 대체하지 않는다.

## 2026-12-28 제한 검증

- 합성 회귀 10/10 통과: T형 빨간 경로, 흑백 복도 후보, 빈 입력, 저해상도, 수동 ROI, 수동 quad, 범례 배제, 위치 표식 가림 후보 분리, 넓은 빨간 면 오인 방지, 마킹과 횡단 어두운 선분의 잠재 충돌 HOLD.
- 사용자 제공 사진 3장은 로컬 비공개 환경에 한하여 처리 및 시각 대조했다. 실제 이미지/좌표/도면은 버전관리하지 않는다.
  - 샘플 1: 벽선 후보 243, 21노드/19엣지, 2성분, 가림 연결 후보 0. HOLD.
  - 샘플 2: 벽선 후보 285, 6노드/4엣지, 2성분, 공선 가림 후보 1. HOLD.
  - 샘플 3: 벽선 후보 475, 10노드/8엣지, 2성분, 공선 가림 후보 1. HOLD.
  - 검출된 중심선은 눈으로 확인한 표시 경로와 대체로 정렬되나 인쇄된 현재 위치 표식 아래의 연결은 관찰하지 못하므로 정식 그래프에서 제외. 샘플 1 및 3는 각각 6개 및 1개 경로 후보의 어두운 횡단 선분 충돌 가능성도 검출(벽인지 계단/다른 기호인지 확인 필요). 범례/제목 통합 제외 및 실제 원본 미내장은 확인. 정량 위치 오차나 실제 시설 접근성은 검증하지 못했다. 세 사진 처리시간 단일 실행 약 0.32–0.54초 (Python 분석 내부 측정, 프로세스 시작 및 API/저장 제외).

## 2차 공간·출입 후보 개선

- 이중 벽선 정리 및 관찰 잉크 검증, 공간 다각형, 문 스윙/개구 후보, 실제 관찰된 복도 엣지와의 별도 접근 가설을 제공한다. 접근 가설은 경로 그래프에 자동 삽입하지 않는다.
- Tesseract 설치 시 두 영상 전처리에서 일치한 호실 번호 토큰만 해당 공간의 후보 label로 수록한다. 미확인 공간에 번호를 발명하지 않는다. 도면 본문에서만 분석한다.
- 사용자 사진 3장 검증: 방 후보 28/22/29, OCR 후보 0/4/6, 문 후보 8/10/14, 접근 후보 7/9/13. 모두 HOLD. 관찰 선분 ±2픽셀 보존율 99.56%/99.93%/99.54%. 이 수치는 실제 호실 정확도 또는 출입 가능성의 인증이 아니다.
- 관리자 승인 재도면과 실제 확인한 호실 검토를 별도 저장하고, 출입 노드는 승인된 동일 좌표계에서 경계 인접 여부를 확인한다. 합성 6실 노출·검토 공개 및 두 단계 승인 실DB 검증 포함.

## 3차 구조 재생성과 자동 출입 연결

- 원본 공간 폴리곤을 보존하며 별개 표시용 윤곽을 만든다. 래스터 면적 차이 3.5% 이하 및 최대 경계 이동 제한을 통과한 정규화만 사용한다. 관찰 벽선 중 의미 공간 경계에 중복되는 선은 표시에서만 숨긴다.
- 관찰 복도 중심선의 양쪽 벽 지지가 있는 구간을 폭 있는 복도 폴리곤으로 표시한다. 같은 연속 엣지의 짧은 폭 누락만 보간하고, 방 내부 겹침·독립 경로 구성요소 연결은 허용하지 않는다. 이 보간은 시각화만이며 경로 엣지를 만들지 않는다.
- OCR의 독립 정규화 및 레이아웃 모드 교차 검증을 개선했다. 실제 표지판 3장 기준 번호 판독 0→0 / 4→6 / 6→9개(중복 표기 공간 포함); 원흥관은 해상도 부족으로 품질 재제출 조건을 추가했다. 정보문화관 두 장의 판독된 호실 표기는 원본과 시각 대조했다. 공개된 실제 시설 배치 원본·좌표·이미지는 없음.
- 자동 접근 후보는 정확한 관찰 복도 폴리라인의 투영점을 기준으로 구역화된 후보 그래프를 생성한다. 축척은 승인 전 물리 거리로 변환하지 않고, 출입문과 복도 연결 후보는 사람이 검토한다. 원본 복도 엣지 길이 보존, 틀린 출입문·방 결속·투영·중복을 검증한다.
- 합성 6개 강의실: 실제 이미지 분석에서 자동 출입 노드 및 분할 엣지 후보가 11개 노드/10개 엣지로 생성, 개별 검토·축척 승인 후 6개 모두 공개 호실명과 연결된 경로를 실제 로컬 DB 및 그래프로 탐색했다. 세 실제 사진은 독립 성분/벽 횡단 의심 등으로 모두 보류하며 승인되지 않은 접근 엣지는 게시하지 않는다.

## PDF 입력과 정규화된 공간 연결

- 관리자 업로드에서 JPEG/PNG 또는 암호 없는 PDF(8 MiB 이하, 최대 200페이지)의 명시된 페이지를 선택한다. Poppler `pdfinfo`, `pdftoppm`이 로컬에 설치되어 있어야 PDF를 처리한다. `pdftotext`는 선택적으로 원본 문자열과 위치를 추출한다. 필요 시 실행 경로는 LOCAL_PDFINFO / LOCAL_PDFTOPPM / LOCAL_PDFTOTEXT 환경 변수로 지정한다. 페이지 변환 최대 2400픽셀, 시간 제한, 원본 PDF 해시와 페이지 및 렌더 해시를 별도 immutability 테이블에 저장한다. PDF 원본은 로컬 비공개 저장이며 공개 SVG에 내장하지 않는다.
- PDF 기본 문자 레이어의 호실 번호는 위치를 정확한 래스터 좌표로 변환하고, 단일 관찰 공간에 속하는 경우에만 후보 이름으로 사용한다. OCR이 상충하거나 하나의 공간에 다른 이름이 둘 이상 있을 경우 보류한다.
- 표시용 공간 다각형은 원 관찰 기하와 별개의 PostGIS `geometry(Polygon,0)`에 저장하고 유효성·면적 변화·경계 이탈을 DB에서도 독립 검증한다. 실내 출입구 노드의 공간 feature 관계를 FK로 결속하고 활성 재도면·실제 승인된 연결이 없는 출입구의 경로 목적지 등록을 차단한다.
- 격리된 2페이지 벡터 PDF에서 2페이지를 선택하여 6개 호실 문자열을 원본 텍스트 상자와 연결했다. 잘못된 3페이지 선택 거절, 원본·페이지 해시 정합, 공개 원본 노출 없음, 실제 DB/API 연동 검증을 수행했다.
