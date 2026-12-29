"""Requires a disposable synthetic fixture populated by live smoke tests; no external requests are permitted."""
import asyncio, json, os
from playwright.async_api import async_playwright, expect
if os.environ.get('CAMPUS_E2E_DISPOSABLE') != '1': raise RuntimeError('Disposable fixture only')
ORIGIN='http://127.0.0.1:'+os.environ.get('LOCAL_VALIDATION_PORT','4174')
async def main():
 async with async_playwright() as p:
  args={'args':['--no-sandbox','--disable-dev-shm-usage']}
  if os.environ.get('CAMPUS_CHROMIUM'):args['executable_path']=os.environ['CAMPUS_CHROMIUM']
  browser=await p.chromium.launch(**args);page=await browser.new_page(viewport={'width':1300,'height':900});errors=[];remote=[];requests=[]
  page.on('pageerror',lambda e:errors.append(str(e)))
  async def gate(route):
   url=route.request.url
   if url.startswith(ORIGIN+'/'):requests.append(url);await route.continue_()
   else:remote.append(url);await route.abort()
  await page.route('**/*',gate)
  await page.goto(ORIGIN+'/html/campus/map_outdoor.html',wait_until='domcontentloaded');await expect(page.locator('#status')).to_contain_text('출발/도착 유형',timeout=10000)
  await page.locator('.landing-btns button').first.click();await page.locator('#startToggle [data-type=outdoor]').click();await page.locator('#endToggle [data-type=outdoor]').click();markers=page.locator('.leaflet-overlay-pane path.leaflet-interactive');await markers.first.wait_for(timeout=5000)
  await markers.first.click();await markers.last.click();await page.locator('#runRoute').click();await expect(page.locator('#status')).to_contain_text('경로 탐색 완료',timeout=10000);assert await page.locator('.route-card:not(.disabled)').count()==3
  outdoor_requests=sum('/api/campus/snapshot' in r for r in requests)
  assert int(await page.locator('#map').get_attribute('data-campus-base-paths'))>=1
  await expect(page.locator('#map')).to_have_attribute('data-reference-status','REFERENCE_ONLY',timeout=10000)
  assert int(await page.locator('#map').get_attribute('data-reference-paths'))>=200
  assert 0<await page.locator('.campus-reference-route').count()<=2
  assert await page.locator('.campus-base-route').count()>=1
  assert not remote,remote
  control=page.get_by_text('외부 OpenStreetMap 배경',exact=True);await expect(control).to_be_visible()
  await expect(control).to_be_enabled()
  if os.environ.get('CAMPUS_LOCAL_BASEMAP_SCREENSHOT'):await page.screenshot(path=os.environ['CAMPUS_LOCAL_BASEMAP_SCREENSHOT'])
  await page.locator('.campus-fit-control').click()
  await page.wait_for_timeout(300)
  assert await page.locator('.campus-reference-boundary').count()==1
  if os.environ.get('CAMPUS_LOCAL_REFERENCE_SCREENSHOT'):await page.screenshot(path=os.environ['CAMPUS_LOCAL_REFERENCE_SCREENSHOT'])
  # Explicit tile toggle must attempt external context without losing the local map.
  if os.environ.get('CAMPUS_TEST_OPTIONAL_TILES')=='1':
   await page.get_by_text('외부 OpenStreetMap 배경',exact=True).click()
   await page.wait_for_timeout(500)
   assert any('tile.openstreetmap.org' in u for u in remote)
   await page.get_by_text('외부 OpenStreetMap 배경',exact=True).click()
   await page.wait_for_timeout(200)
   assert await page.locator('.campus-base-route').count()>=1
   remote.clear()
  snap=await (await page.request.get(ORIGIN+'/api/campus/snapshot')).json();tables=snap['tables'];floor=tables['floors'][0];nodes=[n for n in tables['indoor_nodes'] if n['floor_id']==floor['id']];assert len(nodes)>=2
  await page.goto(ORIGIN+'/html/campus/map_indoor.html',wait_until='domcontentloaded');await page.locator('#btn-start').click();await page.locator('#buildingSel').select_option(floor['building_id']);await page.locator('#floorSel').select_option(floor['id']);await page.locator('#enterMap').click();await expect(page.locator('#statusText')).to_contain_text('실내 지도 탐색 중')
  await page.locator('#startFloor').select_option(floor['id']);await page.locator('#endFloor').select_option(floor['id']);await page.locator('#startNode').select_option(nodes[0]['id']);await page.locator('#endNode').select_option(nodes[1]['id']);await page.locator('#runRoute').click();await expect(page.locator('#floorOverlay')).to_contain_text('층 이동');assert await page.locator('.leaflet-overlay-pane path').count()>=1
  await page.goto(ORIGIN+'/html/campus/navigate.html',wait_until='domcontentloaded')
  await expect(page.locator('#startBuilding option')).not_to_have_count(1,timeout=10000)
  for target,node in [('start',nodes[0]),('end',nodes[1])]:
   await page.locator('#'+target+'Toggle [data-type=indoor]').click()
   await page.locator('#'+target+'Building').select_option(floor['building_id'])
   await page.locator('#'+target+'FloorSel').select_option(floor['id'])
   await page.locator('#'+target+'IndoorSel').select_option('in_'+node['id'])
  await page.locator('#runRoute').click();await expect(page.locator('#statusText')).to_contain_text('경로 탐색 완료',timeout=10000)
  await expect(page.locator('#routeDetailCard')).to_be_visible()
  assert int(await page.locator('#map').get_attribute('data-campus-base-paths'))>=1
  assert not remote,remote
  await page.goto(ORIGIN+'/html/admin/admin_login.html');await page.locator('#email').fill('synthetic-admin@example.invalid');await page.locator('#password').fill('synthetic-local-only-2026');await page.locator('#login-btn').click();await page.wait_for_url('**/html/admin/local/admin_dashboard.html');await page.goto(ORIGIN+'/html/admin/local/local_db_validation.html')
  await page.goto(ORIGIN+'/html/admin/local/local_accounts.html');await expect(page.locator('#status')).to_contain_text('2개 계정')
  await page.goto(ORIGIN+'/html/admin/local/local_indoor.html');await expect(page.locator('#status')).to_contain_text('현재 평면도 1')
  await page.locator('#plan').select_option(index=1)
  await page.locator('#source-details summary').click()
  source=page.locator('#source-image');await expect(source).to_be_visible()
  await page.wait_for_function("document.querySelector('#source-image').naturalWidth>=64")
  box=await source.bounding_box();assert box and box['width']>0 and box['height']>0
  async def point(x,y):await source.click(position={'x':box['width']*x,'y':box['height']*y})
  await page.locator('#crop-roi').click();await point(.10,.10);await point(.90,.90)
  roi=await page.locator('#analyze-form [name=roi]').input_value();assert len(roi.split(','))==4
  assert not await page.locator('#analyze-form [name=quad]').input_value()
  await page.locator('#crop-quad').click()
  for x,y in [(.10,.10),(.90,.10),(.90,.90),(.10,.90)]:await point(x,y)
  quad=await page.locator('#analyze-form [name=quad]').input_value();assert len(quad.split(','))==8
  assert not await page.locator('#analyze-form [name=roi]').input_value()
  await page.locator('#crop-reset').click();assert not await page.locator('#analyze-form [name=quad]').input_value()
  await page.goto(ORIGIN+'/html/admin/local/local_operations.html');await expect(page.locator('#status')).to_contain_text('장치 1')
  if os.environ.get('CAMPUS_EXPECT_SURVEY')=='1':
   await page.goto(ORIGIN+'/html/admin/local/campus_outdoor_survey.html')
   await expect(page.locator('#status')).to_contain_text('원본 조사 데이터 준비')
   assert await page.locator('#survey-map .map-feature').count()>=200
   assert await page.locator('#survey-map .node-marker').count()>=200
   page.once('dialog',lambda dialog: asyncio.create_task(dialog.accept()))
   await page.locator('#stage').click()
   await expect(page.locator('#status')).to_contain_text('DB 검토 후보 등록 완료',timeout=15000)
   await page.locator('#survey-map .map-feature').first.dispatch_event('click')
   await expect(page.locator('#review-form')).to_be_visible()
   await expect(page.locator('#edge-fields')).to_be_visible()
   await expect(page.locator('#batch-review-form')).to_be_visible()
   batch=page.locator('#batch-review-form')
   checked=await batch.locator('input[name=candidateIds]:checked').count();assert checked==1
   batch_id=await batch.locator('input[name=candidateIds]:checked').input_value()
   await batch.locator('[name=direction]').select_option('BIDIRECTIONAL')
   await batch.locator('[name=reason]').fill('DISPOSABLE SYNTHETIC UI group review')
   await batch.locator('[name=confirmEndpoints]').check();await batch.locator('[name=confirmObserved]').check()
   page.once('dialog',lambda dialog: asyncio.create_task(dialog.accept()))
   await batch.locator('button[type=submit]').click();await expect(page.locator('#status')).to_contain_text('일괄 승인 완료',timeout=10000)
   group_state=await (await page.request.get(ORIGIN+'/api/local/outdoor-survey/candidates')).json()
   assert next(c for c in group_state['candidates'] if c['id']==batch_id)['status']=='APPROVED'
   assert await page.locator('#counts').count()==1
   original=await (await page.request.get(ORIGIN+'/api/local/outdoor-survey')).json()
   edge=next(e for e in original['edges'] if e['lengthM']>25)
   a,b=edge['coordinates'];pt=[a[i]+.37*(b[i]-a[i]) for i in range(2)]
   await page.locator('#draw-node').click();await page.locator('#manual-correction-form [name=name]').fill('SYNTHETIC UI MANUAL NODE')
   await page.locator('#manual-correction-form [name=geometry]').fill(json.dumps(pt));await page.locator('#manual-correction-form [name=reason]').fill('Disposable browser test')
   await page.locator('#manual-correction-form [name=confirmObserved]').check();await page.locator('#manual-correction-form button[type=submit],#manual-correction-form button').first.click()
   await expect(page.locator('#status')).to_contain_text('DB 검토 후보 등록 완료',timeout=10000)
   await page.wait_for_timeout(300)
   page.once('dialog',lambda dialog: asyncio.create_task(dialog.accept()))
   await page.locator('#stage-approach').click();await expect(page.locator('#stage-approach')).to_be_disabled(timeout=10000)
   result=await (await page.request.get(ORIGIN+'/api/local/outdoor-survey/candidates')).json()
   assert any(c['original_payload'].get('method')=='FIELD_CORRECTION' for c in result['candidates'])
   assert len([c for c in result['candidates'] if c['original_payload'].get('method')=='OSM_ACCESS_APPROACH'])==2

   if os.environ.get('CAMPUS_SURVEY_SCREENSHOT'):await page.screenshot(path=os.environ['CAMPUS_SURVEY_SCREENSHOT'])
  assert not errors,errors
  assert not remote,remote
  screenshot=os.environ.get('CAMPUS_SCREENSHOT');
  if screenshot:await page.screenshot(path=screenshot)
  print(json.dumps({'browser':'chromium','outdoorProfiles':3,'outdoorSnapshotRequests':outdoor_requests,'indoorRouteUI':True,'integratedRouteUI':True,'localVectorBasemap':True,'optionalTileControl':os.environ.get('CAMPUS_TEST_OPTIONAL_TILES')=='1','localAuthenticationUI':True,'localAccountsUI':True,'indoorAdminUI':True,'sourceCropUI':True,'surveyBatchUI':os.environ.get('CAMPUS_EXPECT_SURVEY')=='1','operationsUI':True,'pageErrors':errors,'externalRequestsBlocked':len(remote),'hostedDatabaseRequests':sum('supabase' in u.lower() for u in remote)}))
  await browser.close()
asyncio.run(main())
