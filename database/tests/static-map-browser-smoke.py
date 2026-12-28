"""Browser-only static fixture. No DB/backend, no live API, no external requests."""
import asyncio,json,os
from playwright.async_api import async_playwright,expect
if os.environ.get('CAMPUS_E2E_DISPOSABLE')!='1':raise RuntimeError('Disposable test only')
ORIGIN=os.environ.get('CAMPUS_STATIC_ORIGIN','http://127.0.0.1:4175')
BASE=ORIGIN+'/fixture'
async def main():
 async with async_playwright() as p:
  opts={'args':['--no-sandbox','--disable-dev-shm-usage']}
  if os.environ.get('CAMPUS_CHROMIUM'):opts['executable_path']=os.environ['CAMPUS_CHROMIUM']
  browser=await p.chromium.launch(**opts);page=await browser.new_page(viewport={'width':1300,'height':900})
  requests=[];remote=[];errors=[];api=[];httpErrors=[]
  page.on('pageerror',lambda e:errors.append(str(e)))
  page.on('response',lambda r:httpErrors.append([r.status,r.url]) if r.status>=400 else None)
  async def gate(route):
   url=route.request.url
   if '/api/' in url:api.append(url);await route.abort()
   elif url.startswith(ORIGIN+'/'):requests.append(url);await route.continue_()
   else:remote.append(url);await route.abort()
  await page.route('**/*',gate)
  snap=await (await page.request.get(BASE+'/map-data/snapshot.json')).json();tables=snap['tables'];assert snap['source']=='STATIC_APPROVED_EXPORT' and snap['dynamicState']=='NOT_CONNECTED'
  assert any(f['name']=='PRIVATE QUALITY TEST' and f['map_image_url'] is None for f in tables['floors'])
  assert all(e.get('congestion',0)==0 for k in ['indoor_edges','outdoor_edges','transfer_edges'] for e in tables[k])
  await page.goto(BASE+'/',wait_until='domcontentloaded');assert await page.locator('.admin-fab').count()==0
  await page.goto(BASE+'/html/campus/map_outdoor.html',wait_until='domcontentloaded');await expect(page.locator('#status')).to_contain_text('출발/도착 유형',timeout=10000)
  await page.locator('.landing-btns button').first.click();await page.locator('#startToggle [data-type=outdoor]').click();await page.locator('#endToggle [data-type=outdoor]').click()
  area=page.locator('.campus-walkable-area').first;await expect(area).to_be_visible();box=await area.bounding_box();assert box and box['width']>20
  await page.mouse.click(box['x']+box['width']*.35,box['y']+box['height']*.30);await page.mouse.click(box['x']+box['width']*.65,box['y']+box['height']*.70)
  await page.locator('#runRoute').click();await expect(page.locator('#status')).to_contain_text('경로 탐색 완료',timeout=10000);assert await page.locator('.route-card:not(.disabled)').count()==3
  await expect(page.locator('.campus-map-data-status')).to_contain_text('정적 지도')
  # Select a same-floor approved edge whose public vector SVG exists.
  by_node={n['id']:n for n in tables['indoor_nodes']};by_floor={f['id']:f for f in tables['floors']}
  edge=next(e for e in tables['indoor_edges'] if by_node[e['from_node']]['floor_id']==by_node[e['to_node']]['floor_id'] and by_floor[by_node[e['from_node']]['floor_id']]['map_image_url'])
  a,b=by_node[edge['from_node']],by_node[edge['to_node']];floor=by_floor[a['floor_id']]
  await page.goto(BASE+'/html/campus/map_indoor.html',wait_until='domcontentloaded');await page.locator('#btn-start').click();await page.locator('#buildingSel').select_option(floor['building_id']);await page.locator('#floorSel').select_option(floor['id']);await page.locator('#enterMap').click()
  await expect(page.locator('#statusText')).to_contain_text('실내 지도 탐색 중')
  await page.locator('#startFloor').select_option(floor['id']);await page.locator('#endFloor').select_option(floor['id']);await page.locator('#startNode').select_option(a['id']);await page.locator('#endNode').select_option(b['id']);await page.locator('#runRoute').click();await expect(page.locator('#floorOverlay')).to_contain_text('층 이동');assert await page.locator('.leaflet-overlay-pane path').count()>=1
  assert any('/map-data/floors/' in r and '.svg' in r for r in requests),requests
  await page.goto(BASE+'/html/campus/navigate.html',wait_until='domcontentloaded');await expect(page.locator('#startBuilding option')).not_to_have_count(1,timeout=10000)
  for target,node in [('start',a),('end',b)]:
   await page.locator('#'+target+'Toggle [data-type=indoor]').click();await page.locator('#'+target+'Building').select_option(floor['building_id']);await page.locator('#'+target+'FloorSel').select_option(floor['id']);await page.locator('#'+target+'IndoorSel').select_option('in_'+node['id'])
  await page.locator('#runRoute').click();await expect(page.locator('#statusText')).to_contain_text('경로 탐색 완료',timeout=10000)
  await page.wait_for_timeout(5500);assert not api
  await page.goto(BASE+'/mobile/mobile.html',wait_until='domcontentloaded');await expect(page.locator('#map')).to_be_visible()
  await expect(page.locator('#status-badge')).to_contain_text('준비 완료');
  for n in [a,b]:
   await page.locator('#node-search-input').fill(n['name']);choice=page.locator('#suggestion-list li[data-id="in_'+n['id']+'"]');await expect(choice).to_be_visible(timeout=10000);await choice.click()
  await page.locator('#btn-run-route').click();await expect(page.locator('#status-badge')).to_contain_text('경로 탐색 완료')
  assert not api and not remote and not errors and not httpErrors,(api,remote,errors,httpErrors)
  # Public review release must not leak HOLD reconstruction or original images.
  review=await(await page.request.get(ORIGIN+'/review/map-data/snapshot.json')).json()
  assert not review['tables']['outdoor_edges'] and not review['tables']['indoor_edges'] and all(f['map_image_url'] is None for f in review['tables']['floors'])
  await page.goto(ORIGIN+'/review/html/campus/map_outdoor.html',wait_until='domcontentloaded')
  await expect(page.locator('.campus-map-data-status')).to_contain_text('승인된 실외 보행 구간 없음',timeout=10000)
  await expect(page.locator('#map')).to_have_attribute('data-reference-status','REFERENCE_ONLY',timeout=10000)
  assert not (await page.request.get(BASE+'/html/admin/local/local_indoor.html')).ok
  assert not (await page.request.get(BASE+'/server/static-map-release.mjs')).ok
  # Mixed-version deployment is rejected rather than rendering an altered graph.
  bad=await browser.new_page(viewport={'width':1300,'height':900})
  async def corrupt(route):
   if '/map-data/snapshot.json' in route.request.url:await route.fulfill(status=200,content_type='application/json',body=json.dumps(snap))
   elif route.request.url.startswith(ORIGIN+'/'):await route.continue_()
   else:await route.abort()
  await bad.route('**/*',corrupt);await bad.goto(BASE+'/html/campus/map_outdoor.html',wait_until='domcontentloaded')
  await expect(bad.locator('#status')).to_contain_text('정적 지도 초기화 실패')
  assert not await bad.locator('.campus-base-route').count();await bad.close()
  print(json.dumps({'mixedReleaseBlocked':True,'staticSubpath':True,'outdoorProfiles':3,'indoorSvg':True,'indoorRoute':True,'integratedRoute':True,'mobileSearchAndRoute':True,'noApiRequests':len(api),'externalRequests':len(remote),'pageErrors':errors,'holdExcluded':True,'noRouteReviewReferenceVisible':True,'adminFilesExcluded':True}))
  await browser.close()
asyncio.run(main())
