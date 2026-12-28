# 이미지 위치 판별과 고도 반영 경로 탐색

## 1. 이미지 위치 판별 모듈

판정 순서는 `EXIF GPS → 좌표 기반 경계 판정 → 시각 증거 → 검토 대기`다.

1. 이미지에서 EXIF GPS를 추출한다. GPS가 있으면 `campuses.boundary`에
   `ST_Covers`를 적용해 캠퍼스 내부 여부를 판정한다. 경계선 위의 점도 내부로 본다.
2. 캠퍼스 외부이면 활성 `service_areas.boundary`에 같은 점을 대입해 행정동을 찾는다.
3. GPS가 없을 때는 OCR(건물명·학교명·도로명)과 캠퍼스 랜드마크 임베딩/분류 모델의
   결과를 `classifyImageLocation`에 넣는다. 랜드마크 단독 확률 0.78 이상만 내부 후보로
   인정하고, 중간 신뢰도는 `REVIEW_REQUIRED`로 보낸다.
4. 시각 정보만으로 캠퍼스 외부의 행정동을 추측하지 않는다. 외부 행정동은 좌표가
   확보된 경우에만 반환하고, 그렇지 않으면 `areaResolution: UNRESOLVED` 또는
   `UNKNOWN`을 반환한다.

브라우저/서버의 결정 로직은 `js/campus/image_location_classifier.js`에 있다. 픽셀
추론기는 별도 어댑터로 두고 다음 형식만 전달한다.

```js
{
  geotag: { lat, lng },
  vision: {
    landmarks: [{ campusCode, label, confidence }],
    textMatches: [{ campusCode, text, confidence }]
  },
  campus: { code, boundary },
  serviceAreas: [{ code, name, administrativeLevel, boundary }]
}
```

운영 DB에서는 아래 공간 질의를 사용한다.

```sql
select c.code, st_covers(c.boundary, st_setsrid(st_point($1, $2), 4326)) as on_campus
from campus_flow.campuses c
where c.code = $3 and c.boundary is not null;

select a.code, a.name
from campus_flow.service_areas a
where a.is_active
  and a.boundary is not null
  and st_covers(a.boundary, st_setsrid(st_point($1, $2), 4326));
```

현재 기준 데이터의 캠퍼스 및 필동·장충동 경계는 `PENDING` 상태이므로, 공식 경계
GeoJSON을 승인해 적재하기 전에는 좌표 기반 운영 판정을 활성화하면 안 된다.

## 2. 실제 이동거리

엣지의 수평 경로 길이 `d`와 진행 방향의 고도차 `Δh = h_to - h_from`으로 다음을
계산한다.

```text
3차원 이동거리 L = sqrt(d² + Δh²)
경사도 grade = Δh / d
```

`d`는 시작·끝점의 직선거리가 아니라 가능하면 엣지 LineString의 구간 길이 합을
사용한다. 구간별 고도가 있으면 각 구간의 `sqrt(d_i² + Δh_i²)`를 합산하는 것이 더
정확하다. 양방향 엣지는 역방향에서 `Δh` 부호를 반드시 반전한다.

## 3. 가중치와 탐색

`js/campus/route_metrics.js`는 다음 프로필을 제공한다.

- `shortest`: 3차원 이동거리 최소화
- `fastest`: Tobler 보행속도, 계단/횡단보도, 혼잡도를 반영한 예상 시간 최소화
- `low_effort`: 오르막 1m를 8m, 내리막 1m를 1.5m의 등가거리로 환산
- `accessible`: 계단 및 접근 불가 엣지를 무한 비용으로 차단
- `balanced`: 예상 시간 65%, 이동·고도 노력 35%의 등가거리

각 엣지에 `calculateRouteEdgeCost(edge, profile).cost`를 적용해 A* 또는 Dijkstra로
탐색한다. 가중치가 시간·노력에 따라 실제 거리보다 작아질 수 있으므로 휴리스틱은
프로필별 하한이 증명된 경우에만 사용한다. 안전한 기본값은 Dijkstra(`h=0`)이며,
`shortest`에 한해 두 노드 사이의 3차원 직선거리를 A* 휴리스틱으로 사용할 수 있다.

반환 결과에는 총 비용뿐 아니라 총 수평거리, 총 3D 이동거리, 누적 상승/하강,
예상 시간, 차단 사유를 합산해 UI에서 경로 선택 이유를 설명하도록 한다.


### 원본 DEM 격자 ingest (선택적)
GDAL Python bindings (system package `python3-gdal`)로 사용자가 별도 제공한 native raster의 원래 셀을 조회한다. 리샘플링하지 않으며 원본 CRS, 파일 SHA-256, 셀 간격, 결측 및 중첩 불일치의 근거를 보존한다. 예시:

```sh
/usr/bin/python3 vision/sample_native_dem.py --dem /path/to/terrain.tif \
  --survey database/seed/dgu-seoul-campus-outdoor-osm-evidence.json \
  --output database/seed/dgu-seoul-native-dem-evidence.json \
  --source-url 'official-source-url' --license 'applicable source terms' \
  --terrain-type DTM --vertical-datum 'documented vertical datum'
```

선택 파일은 기본 Git 제외: 원본의 이용 조건을 확인하기 전에는 배포하지 않는다. 실제 DTM 및 명시된 수직 기준, 양끝 셀, 구간 길이 10m 및 최대 격자 간격의 3배 이상을 모두 충족하는 경우에만 추정 경사 후보를 만들며, 관리자 검토 전에는 경로에 반영되지 않는다. DSM 및 기준 불명은 사용하지 않는다. 5m 격자 합성 자료로 단위 검증했으며 실제 국토지리정보원 5m 자료 확보나 실제 측정 정확도 검증을 의미하지 않는다.
