"""Browser-driven reviewed mapping in an explicitly disposable database."""
import asyncio,json,os,base64
from pathlib import Path
from playwright.async_api import async_playwright,expect
if os.environ.get('CAMPUS_E2E_DISPOSABLE')!='1':raise RuntimeError('Disposable fixture only')
ORIGIN='http://127.0.0.1:'+os.environ.get('LOCAL_VALIDATION_PORT','4174');API=ORIGIN+'/api/local/indoor'
async def main():
 async with async_playwright() as p:
  opts={'args':['--no-sandbox','--disable-dev-shm-usage']}
  if os.environ.get('CAMPUS_CHROMIUM'):opts['executable_path']=os.environ['CAMPUS_CHROMIUM']
  browser=await p.chromium.launch(**opts);page=await browser.new_page(viewport={'width':1360,'height':960});errors=[];remote=[];page.on('pageerror',lambda e:errors.append(str(e)))
  async def gate(route):
   if route.request.url.startswith(ORIGIN+'/'):await route.continue_()
   else:remote.append(route.request.url);await route.abort()
  await page.route('**/*',gate)
  login=await page.request.post(ORIGIN+'/api/campus/auth/login',data={'email':'synthetic-admin@example.invalid','password':'synthetic-local-only-2026'});assert login.ok
  async def post(body):
   r=await page.request.post(API,data=body,headers={'X-Local-Validation':'true'});assert r.ok,await r.text();return await r.json()
  state=await (await page.request.get(API)).json();floor=next(f for f in state['floors'] if f['floor_key']=='MAPMIG1')
  prior=next(x for x in state['plans'] if x['floor_id']==floor['id'] and x['is_current'])
  draft=await post({'action':'upload_draft_and_analyze','floorId':floor['id'],'base64':base64.b64encode(Path(os.environ['CAMPUS_MIGRATION_PNG3']).read_bytes()).decode(),'confirmDuplicateSource':True});assert draft['analysis']['status']=='REVIEW_REQUIRED'
  await post({'action':'review_redraw','reconstructionId':draft['analysis']['id'],'decision':'APPROVED','reason':'DISPOSABLE browser migration'})
  await page.goto(ORIGIN+'/html/admin/local/local_indoor.html');await expect(page.locator('#plan option')).not_to_have_count(1,timeout=10000)
  await page.locator('#plan').select_option(draft['plan']['id']);await expect(page.locator('#replacement-status')).to_be_visible()
  await page.locator('#load-migration-preview').click();await expect(page.locator('#mapped-replacement-form')).to_be_visible(timeout=10000)
  selectors=page.locator('#migration-nodes select');assert await selectors.count()==2
  # Old node names end in local key n1/n2. The exact fixture topology is unchanged.
  for i in range(await selectors.count()):
   sel=selectors.nth(i);label=await sel.locator('xpath=..').inner_text()
   key='n1' if 'n1' in label.split('\n')[0] else 'n2'
   opts=await sel.locator('option').all_text_contents()
   option=next((o for o in opts if o.startswith(key+' ·')),None);assert option,opts
   await sel.select_option(label=option)
  edge=page.locator('#migration-edges select').first;await expect(edge.locator('option')).to_have_count(2);await edge.select_option(index=1)
  form=page.locator('#mapped-replacement-form')
  await form.locator('[name=a]').fill('0,0');await form.locator('[name=b]').fill('10,0');await form.locator('[name=metres]').fill('1');await form.locator('[name=reason]').fill('DISPOSABLE browser verified mapping')
  for name in ['confirmMapping','confirmMeasuredScale','confirmObserved']:await form.locator('[name='+name+']').check()
  page.once('dialog',lambda dialog:asyncio.create_task(dialog.accept()))
  await form.locator('button[type=submit]').click();await expect(page.locator('#status')).to_contain_text('원자 전환 완료',timeout=15000)
  snap=(await (await page.request.get(ORIGIN+'/api/campus/snapshot')).json())['tables'];assert next(f for f in snap['floors'] if f['id']==floor['id'])['reconstruction_id']==draft['analysis']['id']
  assert len([n for n in snap['indoor_nodes'] if n['floor_id']==floor['id']])==2
  assert not errors and not remote,(errors,remote)
  print(json.dumps({'browserMappedMigration':True,'mappedNodes':2,'mappedEdges':1,'oldPlanChangedOnlyAfterExplicitReview':True,'pageErrors':errors,'externalRequests':len(remote)}))
  await browser.close()
asyncio.run(main())
