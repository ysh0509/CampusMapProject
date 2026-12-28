"""Real Chromium, disposable reviewed outdoor polygon; never field approval."""
import asyncio,json,os
from playwright.async_api import async_playwright,expect
if os.environ.get('CAMPUS_E2E_DISPOSABLE')!='1':raise RuntimeError('Disposable fixture only')
ORIGIN='http://127.0.0.1:'+os.environ.get('LOCAL_VALIDATION_PORT','4174')
async def main():
 async with async_playwright() as p:
  opts={'args':['--no-sandbox','--disable-dev-shm-usage']}
  if os.environ.get('CAMPUS_CHROMIUM'):opts['executable_path']=os.environ['CAMPUS_CHROMIUM']
  browser=await p.chromium.launch(**opts);context=await browser.new_context(viewport={'width':1300,'height':900});page=await context.new_page()
  remote=[];errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
  async def gate(route):
   if route.request.url.startswith(ORIGIN+'/'): await route.continue_()
   else: remote.append(route.request.url);await route.abort()
  await page.route('**/*',gate)
  before=(await (await page.request.get(ORIGIN+'/api/campus/snapshot')).json())['tables'];area=next(a for a in before['outdoor_walkable_areas'] if a['name']=='SYNTHETIC REVIEWED PLAZA')
  async def choose_points():
   loc=page.locator('.campus-walkable-area').first;await expect(loc).to_be_visible();box=await loc.bounding_box();assert box and box['width']>20 and box['height']>20,box
   await page.mouse.click(box['x']+box['width']*.35,box['y']+box['height']*.30)
   await page.mouse.click(box['x']+box['width']*.65,box['y']+box['height']*.70)
  await page.goto(ORIGIN+'/html/campus/map_outdoor.html',wait_until='domcontentloaded');await expect(page.locator('#status')).to_contain_text('출발/도착 유형',timeout=10000)
  await page.locator('.landing-btns button').first.click();await page.locator('#startToggle [data-type=outdoor]').click();await page.locator('#endToggle [data-type=outdoor]').click()
  await choose_points();await expect(page.locator('#status')).to_contain_text('개방형 영역 도착 위치 선택 완료')
  await page.locator('#runRoute').click();await expect(page.locator('#status')).to_contain_text('경로 탐색 완료',timeout=10000);assert await page.locator('.route-card:not(.disabled)').count()==3
  if os.environ.get('CAMPUS_OUTDOOR_HYBRID_SCREENSHOT'):await page.screenshot(path=os.environ['CAMPUS_OUTDOOR_HYBRID_SCREENSHOT'])
  after=(await (await page.request.get(ORIGIN+'/api/campus/snapshot')).json())['tables'];assert len(after['outdoor_nodes'])==len(before['outdoor_nodes']) and len(after['outdoor_edges'])==len(before['outdoor_edges'])
  # Change reviewed area state through the authenticated API while route is in use.
  login=await page.request.post(ORIGIN+'/api/campus/auth/login',data={'email':'synthetic-admin@example.invalid','password':'synthetic-local-only-2026'});assert login.ok
  body={'action':'review_outdoor_walkable_area','areaId':area['id'],'state':'CLOSED','reason':'DISPOSABLE browser closure','confirmReviewedArea':True}
  res=await page.request.post(ORIGIN+'/api/local/outdoor-walkable-areas',data=body,headers={'X-Local-Validation':'true'});assert res.ok,await res.text()
  await expect(page.locator('#status')).to_contain_text('더 이상 통행 가능하지 않습니다',timeout=10000);await expect(page.locator('.campus-walkable-area')).to_have_count(0)
  res=await page.request.post(ORIGIN+'/api/local/outdoor-walkable-areas',data={**body,'state':'OPEN'},headers={'X-Local-Validation':'true'});assert res.ok
  await page.goto(ORIGIN+'/html/campus/navigate.html',wait_until='domcontentloaded');await expect(page.locator('#map')).to_have_attribute('data-campus-base-areas','1',timeout=10000)
  await page.locator('#startToggle [data-type=outdoor]').click();await page.locator('#endToggle [data-type=outdoor]').click()
  await choose_points();await expect(page.locator('#statusText')).to_contain_text('개방형 영역 도착 위치 선택 완료')
  await page.locator('#runRoute').click();await expect(page.locator('#statusText')).to_contain_text('경로 탐색 완료',timeout=10000)
  assert not remote and not errors,(remote,errors)
  print(json.dumps({'outdoorArbitraryTwoPoints':True,'integratedArbitraryTwoPoints':True,'threeProfiles':True,'liveClosureClearedSelection':True,'persistedTemporaryNodes':0,'externalRequests':0,'pageErrors':errors}))
  await browser.close()
asyncio.run(main())
