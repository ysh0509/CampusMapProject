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
