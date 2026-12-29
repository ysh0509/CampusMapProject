"""Real local administration browser test using only disposable synthetic DB/files."""
import asyncio,os,hashlib,json
from playwright.async_api import async_playwright,expect
assert os.environ.get("CAMPUS_E2E_DISPOSABLE")=="1"
BASE="http://127.0.0.1:"+os.environ.get("LOCAL_VALIDATION_PORT","4174")
async def main():
 async with async_playwright() as p:
  args={'args':['--no-sandbox','--disable-dev-shm-usage','--disable-breakpad','--disable-crash-reporter']}
  if os.getenv('CAMPUS_CHROMIUM'):args['executable_path']=os.environ['CAMPUS_CHROMIUM']
  browser=await p.chromium.launch(**args);page=await browser.new_page(viewport={'width':1360,'height':900})
  errors=[];remote=[];page.on('pageerror',lambda e:errors.append(str(e)))
  async def gate(route):
   if route.request.url.startswith(BASE+'/'):await route.continue_()
   else:remote.append(route.request.url);await route.abort()
  await page.route('**/*',gate)
  assert (await page.request.get(BASE+'/api/local/operations')).status==401
  await page.goto(BASE+'/html/admin/admin_firmwareupdate.html')
  await page.wait_for_url('**/html/admin/admin_login.html')
  await expect(page.locator('#runtime-status')).to_contain_text('준비 완료')
  await page.locator('#email').fill('synthetic-admin@example.invalid')
  await page.locator('#password').fill('synthetic-local-only-2026')
  await page.locator('#login-btn').click()
  await page.wait_for_url('**/html/admin/local/admin_dashboard.html')
  await expect(page.locator('#dashboard-status')).to_contain_text('조회 완료')
  expected=(await (await page.request.get(BASE+'/api/campus/snapshot')).json())['tables']
  for key,selector in [('buildings','#building-count'),('floors','#floor-count'),('outdoor_nodes','#outdoor-node-count'),('outdoor_edges','#outdoor-edge-count'),('indoor_nodes','#indoor-node-count'),('indoor_edges','#indoor-edge-count'),('transfer_edges','#transfer-edge-count')]:
   await expect(page.locator(selector)).to_have_text(str(len(expected[key])))
  await expect(page.locator('#transport-state')).to_contain_text('실장치 미연동')
  await page.goto(BASE+'/html/admin/local/outdoor_candidate_validation.html')
  await expect(page.locator('#map-stage')).to_have_attribute('data-reference-status','REFERENCE_ONLY',timeout=15000)
  assert await page.locator('.reference-geometry').count()>0
  assert not await page.locator('#layer-tiles').is_checked()
  await page.set_viewport_size({'width':390,'height':844})
  await expect(page.locator('#mobile-control-toggle')).to_be_visible()
  await expect(page.locator('#map-control-panel')).to_be_hidden()
  await page.locator('#mobile-control-toggle').click()
  await expect(page.locator('#map-control-panel')).to_be_visible()
  await page.locator('#mobile-control-toggle').click()
  await page.set_viewport_size({'width':1360,'height':900})
  await page.goto(BASE+'/html/admin/local/admin_dashboard.html')
  await expect(page.locator('#dashboard-status')).to_contain_text('조회 완료')
  await page.get_by_text('장치 관리',exact=True).click()
  await page.get_by_role('link',name='펌웨어',exact=True).click()
  await expect(page.locator('#firmware-status')).to_contain_text('이력 조회 완료')
  data=b'ADMIN RECOVERY SYNTHETIC FIXTURE ONLY'
  digest=hashlib.sha256(data).hexdigest()
  await page.locator('#firmware-file').set_input_files({"name":"synthetic.bin","mimeType":"application/octet-stream","buffer":data})
  await page.locator('#version-input').fill('admin-ui-recovery-fixture')
  await page.locator('#desc-input').fill('<img src="https://invalid.example/x">')
  await page.locator('#upload').click()
  await expect(page.locator('#firmware-status')).to_contain_text('등록 완료')
  await expect(page.locator('#history-list')).to_contain_text(digest)
  await expect(page.locator('#history-list')).to_contain_text('<img src=')
  assert await page.locator('#history-list img').count()==0
  assert (await page.request.get(BASE+'/assets/firmware/'+digest+'.bin')).status==404
  ops=await (await page.request.get(BASE+'/api/local/operations')).json()
  f=next(x for x in ops['firmware'] if x['version']=='admin-ui-recovery-fixture')
  assert f['sha256']==digest and f['state']=='STAGED' and f['size_bytes']==len(data)
  mapping=[('admin_hardware_mgmt','hardware'),('admin_camera_map','camera'),('admin_vision_control','vision'),('admin_device_log','logs'),('admin_occupancy','occupancy')]
  for name,view in mapping:
   await page.goto(BASE+'/html/admin/'+name+'.html')
   assert page.url.endswith('local_operations.html?view='+view)
   await expect(page.locator('[data-operation-section]:visible')).to_have_count(1)
  await page.goto(BASE+'/html/admin/local/local_db_validation.html')
  await expect(page.locator('#local-admin-nav')).to_be_visible()
  await page.get_by_role('button',name='로그아웃',exact=True).first.click()
  await page.wait_for_url('**/html/admin/admin_login.html')
  assert (await page.request.get(BASE+'/api/local/operations')).status==401
  await browser.close()
  assert not errors and not remote,(errors,remote)
  print(json.dumps({'fixture':'DISPOSABLE_SYNTHETIC','adminDashboardCountsExact':True,'firmwareHashVerifiedAndPrivate':True,'legacyRoutes':len(mapping)+2,'navLogoutAndAccessDenied':True,'domInjectionBlocked':True,'externalRequests':len(remote),'pageErrors':errors}))
asyncio.run(main())
