"""Real browser on authenticated synthetic spatial-service fixture only."""
import asyncio,os,json
from playwright.async_api import async_playwright,expect
assert os.environ.get('CAMPUS_E2E_DISPOSABLE')=='1'
BASE='http://127.0.0.1:'+os.environ.get('LOCAL_VALIDATION_PORT','4174')
async def main():
 async with async_playwright() as p:
  opts={'args':['--no-sandbox','--disable-dev-shm-usage']}
  if os.environ.get('CAMPUS_CHROMIUM'):opts['executable_path']=os.environ['CAMPUS_CHROMIUM']
  b=await p.chromium.launch(**opts);page=await b.new_page(viewport={'width':1440,'height':900});errors=[];remote=[]
  page.on('pageerror',lambda e:errors.append(str(e)))
  async def gate(r):
   if r.request.url.startswith(BASE+'/'):await r.continue_()
   else:remote.append(r.request.url);await r.abort()
  await page.route('**/*',gate);await page.goto(BASE+'/html/admin/admin_login.html');await page.locator('#email').fill('synthetic-admin@example.invalid');await page.locator('#password').fill('synthetic-local-only-2026');await page.locator('#login-btn').click();await page.wait_for_url('**/html/admin/local/admin_dashboard.html');await page.goto(BASE+'/html/admin/admin_spatial_analysis.html')
  await expect(page.locator('#people-count')).to_have_text('3');await expect(page.locator('#source-stream')).to_be_visible();await expect(page.locator('#topview-stream')).to_be_visible();await page.wait_for_function("document.querySelector('#source-stream').naturalWidth===640")
  await page.locator('#reset-points').click();stage=page.locator('#source-stage');box=await stage.bounding_box();assert box
  scale=min(box['width']/640,box['height']/480);ox=(box['width']-640*scale)/2;oy=(box['height']-480*scale)/2
  for x,y in [(80,80),(560,80),(560,400),(80,400)]:await stage.click(position={'x':ox+x*scale,'y':oy+y*scale})
  await expect(page.locator('#save-config')).to_be_enabled();await page.locator('#save-config').click();await expect(page.locator('#message')).to_contain_text('저장 완료');await expect(page.locator('#calibration-state')).to_have_text('4점 설정')
  assert await page.locator('#api-base').count()==0 and await page.locator('#video-source').count()==0
  await b.close();assert not errors and not remote,(errors,remote);print(json.dumps({'syntheticFrames':True,'calibration':True,'externalRequests':0,'pageErrors':errors}))
asyncio.run(main())
