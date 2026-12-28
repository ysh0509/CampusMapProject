"""Real browser proof: explicitly redraw and migrate reviewed open/closed areas."""
import asyncio,json,os,base64
from pathlib import Path
from playwright.async_api import async_playwright,expect
if os.environ.get('CAMPUS_E2E_DISPOSABLE')!='1':raise RuntimeError('Disposable only')
ORIGIN='http://127.0.0.1:'+os.environ.get('LOCAL_VALIDATION_PORT','4174');API=ORIGIN+'/api/local/indoor'
async def main():
 async with async_playwright() as p:
  opts={'args':['--no-sandbox','--disable-dev-shm-usage']}
  if os.environ.get('CAMPUS_CHROMIUM'):opts['executable_path']=os.environ['CAMPUS_CHROMIUM']
  browser=await p.chromium.launch(**opts);page=await browser.new_page(viewport={'width':1360,'height':960});errors=[];remote=[];page.on('pageerror',lambda e:errors.append(str(e)))
  async def gate(r):
   if r.request.url.startswith(ORIGIN+'/'):await r.continue_()
   else:remote.append(r.request.url);await r.abort()
  await page.route('**/*',gate)
  login=await page.request.post(ORIGIN+'/api/campus/auth/login',data={'email':'synthetic-admin@example.invalid','password':'synthetic-local-only-2026'});assert login.ok
  async def post(b):
   r=await page.request.post(API,data=b,headers={'X-Local-Validation':'true'});assert r.ok,await r.text();return await r.json()
  state=await(await page.request.get(API)).json();floor=next(f for f in state['floors'] if f['floor_key']=='AREAMIG');reason='DISPOSABLE reviewed area browser'
  draft=await post({'action':'upload_draft_and_analyze','floorId':floor['id'],'base64':base64.b64encode(Path(os.environ['CAMPUS_MIGRATION_PNG3']).read_bytes()).decode(),'confirmDuplicateSource':True});assert draft['analysis']['status']=='REVIEW_REQUIRED'
  await post({'action':'review_redraw','reconstructionId':draft['analysis']['id'],'decision':'APPROVED','reason':reason});rid=draft['plan']['replacement']['id']
  async def preview():return await(await page.request.get(API+'/replacement-preview/'+rid)).json()
  data=await preview();assert not data['blockers'] and len(data['areas'])==2
  def matching(n,preview):return [c for c in preview['draftNodes'] if c['original_payload']['kind']==n['kind'] and c['original_payload']['point']==n['point']]
  for n in data['nodes']:
   if not matching(n,data):await post({'action':'propose_migration_node','replacementId':rid,'kind':n['kind'],'name':'DISPOSABLE mapped portal','point':n['point'],'reason':reason,'confirmObserved':True})
  data=await preview()
  await page.goto(ORIGIN+'/html/admin/local/local_indoor.html');await expect(page.locator('#plan option')).not_to_have_count(1,timeout=10000)
  await page.locator('#plan').select_option(draft['plan']['id']);await page.locator('#load-migration-preview').click();await expect(page.locator('#mapped-replacement-form')).to_be_visible()
  for i,n in enumerate(data['nodes']):
   matches=matching(n,data);assert len(matches)==1;await page.locator('#migration-nodes select').nth(i).select_option(matches[0]['id'])
  for sel in await page.locator('#migration-edges select').all():await expect(sel.locator('option')).to_have_count(2);await sel.select_option(index=1)
  rows=page.locator('#migration-areas .connector-mapping-row');await expect(rows).to_have_count(2)
  for i,a in enumerate(data['areas']):
   row=rows.nth(i);await row.locator('textarea').fill(json.dumps(a['rings']));await row.locator('input[type=checkbox]').check()
  form=page.locator('#mapped-replacement-form');await form.locator('[name=a]').fill('0,0');await form.locator('[name=b]').fill('10,0');await form.locator('[name=metres]').fill('1');await form.locator('[name=reason]').fill(reason)
  for name in ['confirmAreaMappings','confirmMapping','confirmMeasuredScale','confirmObserved']:await form.locator('[name='+name+']').check()
  page.once('dialog',lambda dialog:asyncio.create_task(dialog.accept()));await form.locator('button[type=submit]').click();await expect(page.locator('#status')).to_contain_text('2보행 영역',timeout=15000)
  snap=(await(await page.request.get(ORIGIN+'/api/campus/snapshot')).json())['tables'];assert any(a['name']=='DISPOSABLE RECREATE OPEN AREA' for a in snap['walkable_areas']);assert not any(a['name']=='DISPOSABLE RECREATE CLOSED AREA' for a in snap['walkable_areas'])
  assert not errors and not remote,(errors,remote)
  print(json.dumps({'browserAreaMapping':True,'areaCount':2,'closedPreserved':True,'pageErrors':errors,'externalRequests':0}))
  await browser.close()
asyncio.run(main())
