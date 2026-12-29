"""Authenticated local admin export must produce a public-only portable ZIP."""
import asyncio,hashlib,json,os,zipfile
from playwright.async_api import async_playwright,expect
if os.environ.get('CAMPUS_E2E_DISPOSABLE')!='1':raise RuntimeError('Disposable test only')
BASE='http://127.0.0.1:4174'
async def main():
 async with async_playwright() as p:
  cfg={'args':['--no-sandbox','--disable-dev-shm-usage']}
  if os.environ.get('CAMPUS_CHROMIUM'):cfg['executable_path']=os.environ['CAMPUS_CHROMIUM']
  browser=await p.chromium.launch(**cfg);page=await browser.new_page(viewport={'width':1360,'height':900},accept_downloads=True);remote=[];errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
  async def gate(route):
   if route.request.url.startswith(BASE+'/'):await route.continue_()
   else:remote.append(route.request.url);await route.abort()
  await page.route('**/*',gate)
  assert (await page.request.get(BASE+'/api/local/static-export',headers={'X-Local-Validation':'true'})).status==401
  await page.goto(BASE+'/html/admin/admin_login.html');await page.locator('#email').fill('synthetic-admin@example.invalid');await page.locator('#password').fill('synthetic-local-only-2026');await page.locator('#login-btn').click();await page.wait_for_url('**/html/admin/local/admin_dashboard.html');await page.goto(BASE+'/html/admin/local/local_db_validation.html')
  assert (await page.request.get(BASE+'/api/local/static-export')).status==403
  await expect(page.locator('#static-export-btn')).to_be_enabled()
  page.on('dialog',lambda d:d.accept())
  async with page.expect_download(timeout=30000) as pending:await page.locator('#static-export-btn').click()
  download=await pending.value
  with zipfile.ZipFile(await download.path()) as z:
   assert z.testzip() is None
   names=z.namelist();assert 'index.html' in names and 'map-data/release.json' in names
   assert not any(n.startswith(('html/admin/','server/','database/','js/admin/')) or n.endswith(('.dump','.env')) for n in names)
   release=json.loads(z.read('map-data/release.json'))
   for name,checksum in release['files'].items():assert hashlib.sha256(z.read(name)).hexdigest()==checksum
   snap=json.loads(z.read('map-data/snapshot.json'));assert snap['source']=='STATIC_APPROVED_EXPORT'
   assert all('object_key' not in f and 'plan_id' not in f for f in snap['tables']['floors'])
   assert not any('synthetic-admin@example.invalid' in z.read(n).decode('utf-8','ignore') for n in names if n.endswith(('.json','.html','.js')))
   print(json.dumps({'anonymousDenied':True,'confirmationHeaderRequired':True,'download':download.suggested_filename,'files':len(names),'zipCrcValid':True,'allManifestHashesExact':True,'privateFilesExcluded':True,'externalRequests':len(remote),'pageErrors':errors}))
  assert not remote and not errors,(remote,errors)
  await browser.close()
asyncio.run(main())
