import asyncio,json,os
if os.environ.get("CAMPUS_E2E_DISPOSABLE")!="1": raise RuntimeError("Disposable fixture only")
from playwright.async_api import async_playwright,expect
async def main():
 async with async_playwright() as p:
  b=await p.chromium.launch(executable_path=os.environ.get('CAMPUS_CHROMIUM'),args=['--no-sandbox','--disable-dev-shm-usage']);page=await b.new_page(viewport={'width':1300,'height':900});errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
  async def gate(r):
   if r.request.url.endswith('/api/local/outdoor-candidates/osm-paths'):await r.fulfill(status=200,content_type='application/json',body='{"paths":[],"cached":true,"coverageComplete":true}');return
   if r.request.url.startswith('http://127.0.0.1:4174/'):await r.continue_()
   else:await r.abort()
  await page.route('**/*',gate)
  await page.goto('http://127.0.0.1:4174/mobile/mobile.html');await expect(page.locator('#status-badge')).to_contain_text('준비 완료');await page.locator('#node-search-input').fill('Phase 4');await page.locator('#suggestion-list li').first.click();await page.locator('#node-search-input').fill('Phase 4');await page.locator('#suggestion-list li').last.click();await page.locator('#btn-run-route').click();await expect(page.locator('#status-badge')).to_contain_text('경로 탐색 완료')
  data=await (await page.request.get('http://127.0.0.1:4174/api/campus/snapshot')).json();nodes=data['tables']['indoor_nodes'];ns=[n for n in nodes if n['name'] in ['SYNTHETIC A','SYNTHETIC B']];assert len(ns)==2;floor=next(f for f in data['tables']['floors'] if f['id']==ns[0]['floor_id'])
  await page.goto('http://127.0.0.1:4174/html/campus/navigate.html');await page.locator('#startToggle [data-type=indoor]').click();await page.locator('#endToggle [data-type=indoor]').click();
  for i,kind in enumerate(['start','end']):
   await page.locator(f'#{kind}Building').select_option(floor['building_id']);await page.locator(f'#{kind}FloorSel').select_option(floor['id']);await page.locator(f'#{kind}IndoorSel').select_option('in_'+ns[i]['id'])
  await page.locator('#runRoute').click();await expect(page.locator('#statusText')).to_contain_text('경로 탐색 완료')
  await page.goto('http://127.0.0.1:4174/html/admin/admin_login.html');await page.locator('#email').fill('synthetic-admin@example.invalid');await page.locator('#password').fill('synthetic-local-only-2026');await page.locator('#login-btn').click();await page.wait_for_url('**/html/admin/local/local_db_validation.html');await page.goto('http://127.0.0.1:4174/html/admin/local/outdoor_candidate_validation.html');await expect(page.locator('#connection-chip')).to_contain_text('LOCAL DB READY');assert not errors,errors;print(json.dumps({'mobileRoute':True,'integratedIndoorRoute':True,'outdoorCandidateConsole':True,'pageErrors':errors,'externalOSMStubbed':True}));await b.close()
asyncio.run(main())
