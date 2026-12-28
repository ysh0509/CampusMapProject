"""Real browser external-connector remapping, on disposable synthetic evidence only."""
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
  state=await(await page.request.get(API)).json();floor=next(f for f in state['floors'] if f['floor_key']=='MAPEXT1')
  first=next(p for p in state['plans'] if p['floor_id']==floor['id'] and p['is_current'])
  draft=await post({'action':'upload_draft_and_analyze','floorId':floor['id'],'base64':base64.b64encode(Path(os.environ['CAMPUS_MIGRATION_PNG3']).read_bytes()).decode(),'confirmDuplicateSource':True});assert draft['analysis']['status']=='REVIEW_REQUIRED'
  await post({'action':'review_redraw','reconstructionId':draft['analysis']['id'],'decision':'APPROVED','reason':'DISPOSABLE browser connector review'})
  rid=draft['plan']['replacement']['id']
  async def preview():return await(await page.request.get(API+'/replacement-preview/'+rid)).json()
  await page.goto(ORIGIN+'/html/admin/local/local_indoor.html');await expect(page.locator('#plan option')).not_to_have_count(1,timeout=10000)
  await page.locator('#plan').select_option(draft['plan']['id']);await expect(page.locator('#migration-manual-tools')).to_be_visible()
  await page.locator('#migration-manual-tools summary').click()
  for name,kind,point in [('DISPOSABLE browser stair','STAIR','400,310'),('DISPOSABLE browser elevator','ELEVATOR','500,310')]:
   f=page.locator('#draft-node-form');await f.locator('[name=name]').fill(name);await f.locator('[name=kind]').select_option(kind);await f.locator('[name=point]').fill(point);await f.locator('[name=reason]').fill('DISPOSABLE browser measured node');await f.locator('[name=confirmObserved]').check();await f.locator('button').click();await expect(page.locator('#status')).to_contain_text('교체 후보 등록 완료')
  data=await preview();assert not data['blockers']
  by_kind={n['original_payload']['kind']:n['id'] for n in data['draftNodes'] if n['original_payload']['kind'] in ['STAIR','ELEVATOR']};by_key={n['original_payload']['localKey']:n['id'] for n in data['draftNodes']}
  for a,b in [(by_key['n1'],by_kind['STAIR']),(by_key['n2'],by_kind['ELEVATOR'])]:
   f=page.locator('#draft-edge-form');await f.locator('[name=fromCandidateId]').select_option(a);await f.locator('[name=toCandidateId]').select_option(b);await f.locator('[name=kind]').select_option('WALK');await f.locator('[name=direction]').select_option('BIDIRECTIONAL');await f.locator('[name=reason]').fill('DISPOSABLE browser measured edge');await f.locator('[name=confirmObserved]').check();await f.locator('button').click();await expect(page.locator('#status')).to_contain_text('교체 후보 등록 완료')
  data=await preview();assert len(data['nodes'])==4 and len(data['edges'])==3 and len(data['connectors'])==4
  await page.locator('#load-migration-preview').click();await expect(page.locator('#mapped-replacement-form')).to_be_visible()
  for i,n in enumerate(data['nodes']):
   sel=page.locator('#migration-nodes select').nth(i)
   if n['kind'] in by_kind:await sel.select_option(by_kind[n['kind']])
   else:await sel.select_option(by_key['n1' if n['name'].endswith('n1') else 'n2'])
  for sel in await page.locator('#migration-edges select').all():
   await expect(sel.locator('option')).to_have_count(2);await sel.select_option(index=1)
  rows=page.locator('#migration-connectors .connector-mapping-row');assert await rows.count()==4
  for i,c in enumerate(data['connectors']):
   row=rows.nth(i);await row.locator('input[type=number]').fill(str(c['edge']['distance_m']));await row.locator('input[type=checkbox]').check()
  form=page.locator('#mapped-replacement-form')
  await form.locator('[name=a]').fill('0,0');await form.locator('[name=b]').fill('10,0');await form.locator('[name=metres]').fill('1');await form.locator('[name=reason]').fill('DISPOSABLE browser complete connector mapping')
  for name in ['confirmConnectorMappings','confirmMapping','confirmMeasuredScale','confirmObserved']:await form.locator('[name='+name+']').check()
  page.once('dialog',lambda dialog:asyncio.create_task(dialog.accept()))
  await form.locator('button[type=submit]').click();await expect(page.locator('#status')).to_contain_text('4외부 연결',timeout=15000)
  snap=(await(await page.request.get(ORIGIN+'/api/campus/snapshot')).json())['tables'];assert next(f for f in snap['floors'] if f['id']==floor['id'])['reconstruction_id']==draft['analysis']['id']
  moved={n['id'] for n in snap['indoor_nodes'] if n['floor_id']==floor['id']};assert len(moved)==4
  assert not errors and not remote,(errors,remote)
  print(json.dumps({'browserExternalMigration':True,'manualDraftUI':True,'mappedNodes':len(moved),'mappedConnectors':4,'previousPlan':first['id']!=draft['plan']['id'],'pageErrors':errors,'externalRequests':len(remote)}))
  await browser.close()
asyncio.run(main())
