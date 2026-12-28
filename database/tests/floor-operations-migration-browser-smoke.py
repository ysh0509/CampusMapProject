"""Real Chromium explicit device/route evidence migration, no device transport."""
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
  state=await(await page.request.get(API)).json();floor=next(f for f in state['floors'] if f['floor_key']=='OPSMIG');reason='DISPOSABLE browser operating mapping'
  draft=await post({'action':'upload_draft_and_analyze','floorId':floor['id'],'base64':base64.b64encode(Path(os.environ['CAMPUS_MIGRATION_PNG3']).read_bytes()).decode(),'confirmDuplicateSource':True});assert draft['analysis']['status']=='REVIEW_REQUIRED'
  await post({'action':'review_redraw','reconstructionId':draft['analysis']['id'],'decision':'APPROVED','reason':reason})
  rid=draft['plan']['replacement']['id'];data=await(await page.request.get(API+'/replacement-preview/'+rid)).json();assert not data['blockers'];assert len(data['operations']['hardware'])==2 and len(data['operations']['cameras'])==2
  await page.goto(ORIGIN+'/html/admin/local/local_indoor.html');await expect(page.locator('#plan option')).not_to_have_count(1,timeout=10000)
  await page.locator('#plan').select_option(draft['plan']['id']);await page.locator('#load-migration-preview').click();await expect(page.locator('#mapped-replacement-form')).to_be_visible()
  for i,n in enumerate(data['nodes']):
   candidates=[c for c in data['draftNodes'] if c['original_payload']['kind']==n['kind'] and c['original_payload']['point']==n['point']];assert len(candidates)==1
   await page.locator('#migration-nodes select').nth(i).select_option(candidates[0]['id'])
  for sel in await page.locator('#migration-edges select').all():await expect(sel.locator('option')).to_have_count(2);await sel.select_option(index=1)
  rows=page.locator('#migration-operations .connector-mapping-row');expected=sum(len(data['operations'][k]) for k in ['hardware','cameras','restrictions','congestion']);await expect(rows).to_have_count(expected)
  for row in await rows.all():await row.locator('input[type=checkbox]').check()
  form=page.locator('#mapped-replacement-form');await form.locator('[name=a]').fill('0,0');await form.locator('[name=b]').fill('10,0');await form.locator('[name=metres]').fill('1');await form.locator('[name=reason]').fill(reason)
  for name in ['confirmOperationalMappings','confirmMapping','confirmMeasuredScale','confirmObserved']:await form.locator('[name='+name+']').check()
  page.once('dialog',lambda dialog:asyncio.create_task(dialog.accept()));await form.locator('button[type=submit]').click();await expect(page.locator('#status')).to_contain_text('원자 전환 완료',timeout=15000)
  snap=(await(await page.request.get(ORIGIN+'/api/campus/snapshot')).json())['tables'];assert next(f for f in snap['floors'] if f['id']==floor['id'])['reconstruction_id']==draft['analysis']['id']
  ops=await(await page.request.get(ORIGIN+'/api/local/operations')).json();newNodes={n['id'] for n in snap['indoor_nodes'] if n['floor_id']==floor['id']};newEdges={e['id'] for e in snap['indoor_edges'] if e['from_node'] in newNodes and e['to_node'] in newNodes}
  assert next(h for h in ops['hardware'] if h['hardware_key']=='SYN-OPS-MIG-HW')['target_node_id'] in newNodes
  cam=next(c for c in ops['cameras'] if c['camera_key']=='SYN-OPS-MIG-EDGE');assert next(m for m in ops['mappings'] if m['camera_id']==cam['id'])['target_edge_id'] in newEdges
  assert ops['deviceTransport']=='NOT_CONNECTED' and not errors and not remote,(errors,remote)
  print(json.dumps({'browserOperationsMigration':True,'explicitItems':expected,'deviceTransport':ops['deviceTransport'],'pageErrors':errors,'externalRequests':0}))
  await browser.close()
asyncio.run(main())
