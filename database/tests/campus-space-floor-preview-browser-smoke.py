"""Real browser: source geometry is display-only; unapproved floor preview is admin-only."""
import asyncio,json,os
from playwright.async_api import async_playwright,expect
if os.environ.get('CAMPUS_E2E_DISPOSABLE')!='1':raise RuntimeError('Disposable fixture only')
ORIGIN='http://127.0.0.1:'+os.environ.get('LOCAL_VALIDATION_PORT','4174')
async def main():
 async with async_playwright() as p:
  opts={'args':['--no-sandbox','--disable-dev-shm-usage']}
  if os.environ.get('CAMPUS_CHROMIUM'):opts['executable_path']=os.environ['CAMPUS_CHROMIUM']
  browser=await p.chromium.launch(**opts)
  errors=[];remote=[]
  async def page(viewport,mobile=False):
   q=await browser.new_page(viewport=viewport,is_mobile=mobile,has_touch=mobile)
   q.on('pageerror',lambda e:errors.append(str(e)))
   async def gate(r):
    if r.request.url.startswith(ORIGIN+'/'):await r.continue_()
    else:remote.append(r.request.url);await r.abort()
   await q.route('**/*',gate);return q
  for mobile in [False,True]:
   q=await page({'width':390,'height':844} if mobile else {'width':1360,'height':900},mobile)
   await q.goto(ORIGIN+'/html/campus/map_outdoor.html');await expect(q.locator('#map')).to_have_attribute('data-reference-public-spaces','4',timeout=10000)
   await q.locator('.landing-btns button').first.click();await q.locator('.campus-fit-control').click()
   for name in ['팔정도','만해광장','대운동장']:
    await expect(q.locator('.campus-reference-space-label').filter(has_text=name)).to_be_visible(timeout=10000)
   names=await q.locator('.campus-reference-space-label').all_inner_texts()
   assert {'팔정도','만해광장','대운동장'}.issubset(names),names
   assert await q.locator('.campus-reference-label').count()>0
   await q.locator('.campus-stations-control').click()
   for name in ['충무로역','동대입구역']:
    await expect(q.locator('.campus-station-label').filter(has_text=name)).to_be_visible(timeout=10000)
   assert (await q.request.get(ORIGIN+'/api/local/indoor/preview')).status==401
   await q.close()
  q=await page({'width':1360,'height':900})
  login=await q.request.post(ORIGIN+'/api/campus/auth/login',data={'email':'synthetic-admin@example.invalid','password':'synthetic-local-only-2026'});assert login.ok
  snap=(await(await q.request.get(ORIGIN+'/api/campus/snapshot')).json())['tables']
  data=await(await q.request.get(ORIGIN+'/api/local/indoor/preview')).json();rec=next(r for r in data['records'] if r['status']=='HOLD')
  assert (await q.request.get(ORIGIN+'/api/campus/floor-redraw/'+rec['id'])).status==404
  await q.goto(ORIGIN+'/html/admin/local/floor_review_preview.html?reconstruction='+rec['id']);await expect(q.locator('#quality')).to_contain_text('보류')
  await expect(q.locator('#title')).to_contain_text(rec['building_name'])
  await q.locator('#drawing').evaluate('e=>e.decode()')
  await q.locator('#graph').click();await q.locator('#drawing').evaluate('e=>e.decode()')
  await q.locator('#plus').click();assert await q.locator('#stage').evaluate('e=>e.scrollWidth>e.clientWidth');await q.locator('#fit').click()
  await q.goto(ORIGIN+'/html/admin/local/campus_outdoor_survey.html');await expect(q.locator('#reference-space option')).to_have_count(5)
  await q.locator('#reference-space').select_option('relation:10886394')
  await q.locator('#copy-reference-space').click()
  await expect(q.locator('#outdoor-area-form [name=name]')).to_have_value('팔정도 보행 검토')
  rings=json.loads(await q.locator('#outdoor-area-form [name=rings]').input_value());assert len(rings)==9
  assert not await q.locator('#outdoor-area-form [name=confirmReviewedArea]').is_checked()
  assert await q.locator('#outdoor-area-form [name=reason]').input_value()==''
  after=(await(await q.request.get(ORIGIN+'/api/campus/snapshot')).json())['tables']
  for t in ['outdoor_nodes','outdoor_edges','outdoor_walkable_areas','floors','indoor_nodes','indoor_edges']:assert snap[t]==after[t],t
  assert not errors and not remote,(errors,remote)
  print(json.dumps({'sourceSpaceLabelsDesktopAndMobile':True,'adminDraftRetainsHoles':9,'noAutomaticApproval':True,'holdPreviewAdminOnly':True,'publicSnapshotUnchanged':True,'pageErrors':errors,'externalRequests':len(remote)}))
  await browser.close()
asyncio.run(main())
