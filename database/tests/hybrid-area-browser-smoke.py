"""Disposable synthetic open-area route, actual Chromium point selection."""
import asyncio,json,os,re
from playwright.async_api import async_playwright,expect
if os.environ.get('CAMPUS_E2E_DISPOSABLE')!='1':raise RuntimeError('Disposable fixture only')
ORIGIN='http://127.0.0.1:'+os.environ.get('LOCAL_VALIDATION_PORT','4174')
async def main():
 async with async_playwright() as p:
  args={'args':['--no-sandbox','--disable-dev-shm-usage']}
  if os.environ.get('CAMPUS_CHROMIUM'):args['executable_path']=os.environ['CAMPUS_CHROMIUM']
  browser=await p.chromium.launch(**args);page=await browser.new_page(viewport={'width':1300,'height':900});errors=[];dialogs=[]
  page.on('pageerror',lambda e:errors.append(str(e)))
  async def gate(route):
   if route.request.url.startswith(ORIGIN+'/'):await route.continue_()
   else:await route.abort()
  await page.route('**/*',gate)
  async def dialog(d):dialogs.append(d.message);await d.dismiss()
  page.on('dialog',dialog)
  snap=await(await page.request.get(ORIGIN+'/api/campus/snapshot')).json()
  area=next(a for a in snap['tables']['walkable_areas'] if a['name']=='SYNTHETIC OPEN LOBBY')
  await page.goto(ORIGIN+'/html/campus/map_indoor.html',wait_until='domcontentloaded')
  await page.locator('#btn-start').click();await page.locator('#buildingSel').select_option(area['building_id']);await page.locator('#floorSel').select_option(area['floor_id']);await page.locator('#enterMap').click()
  await expect(page.locator('#statusText')).to_contain_text('실내 지도 탐색 중')
  layer=page.locator('.leaflet-image-layer').last;await layer.wait_for(state='visible');await page.wait_for_timeout(900)
  async def pick(which,raw):
   await page.locator('#pick-'+which+'-on-map').click()
   box=await layer.bounding_box()
   x=box['x']+raw[0]/area['pixel_width']*box['width'];y=box['y']+raw[1]/area['pixel_height']*box['height']
   await page.mouse.click(x,y)
   await expect(page.locator('#'+which+'Node')).to_have_value(re.compile('temporary-area-'),timeout=5000)
  await pick('start',[120,180]);await pick('end',[270,180]);await page.locator('#runRoute').click();await expect(page.locator('#floorOverlay')).to_contain_text('층 이동',timeout=8000)
  assert await page.locator('.leaflet-overlay-pane path').count()>=3
  assert not errors,errors;assert not dialogs,dialogs
  if os.environ.get('CAMPUS_HYBRID_SCREENSHOT'):await page.screenshot(path=os.environ['CAMPUS_HYBRID_SCREENSHOT'])
  print(json.dumps({'hybridIndoorBrowser':True,'temporaryPositions':2,'pageErrors':errors,'routeDrawn':True}))
  await browser.close()
asyncio.run(main())
