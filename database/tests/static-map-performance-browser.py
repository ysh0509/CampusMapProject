"""Alternating local browser readiness medians; no network/operator latency claims."""
import asyncio,json,os,statistics,time
from playwright.async_api import async_playwright,expect
if os.environ.get('CAMPUS_E2E_DISPOSABLE')!='1':raise RuntimeError('Disposable test only')
ROOTS={'local':'http://127.0.0.1:4174','static':'http://127.0.0.1:4175/fixture'}
async def main():
 async with async_playwright() as p:
  cfg={'args':['--no-sandbox','--disable-dev-shm-usage']}
  if os.environ.get('CAMPUS_CHROMIUM'):cfg['executable_path']=os.environ['CAMPUS_CHROMIUM']
  browser=await p.chromium.launch(**cfg);results={k:[] for k in ROOTS};request_counts={k:[] for k in ROOTS}
  for i in range(5):
   for mode in (['local','static'] if i%2==0 else ['static','local']):
    context=await browser.new_context(viewport={'width':1360,'height':900});page=await context.new_page();errors=[];urls=[];page.on('pageerror',lambda e:errors.append(str(e)))
    origin=ROOTS[mode]
    async def gate(route):
     url=route.request.url
     if url.startswith(origin+'/'):urls.append(url);await route.continue_()
     else:await route.abort()
    await page.route('**/*',gate);start=time.perf_counter()
    await page.goto(origin+'/html/campus/map_outdoor.html',wait_until='domcontentloaded')
    await expect(page.locator('#status')).to_contain_text('출발/도착 유형',timeout=10000)
    await expect(page.locator('#map')).to_have_attribute('data-reference-status','REFERENCE_ONLY',timeout=10000)
    results[mode].append((time.perf_counter()-start)*1000);assert not errors,errors
    request_counts[mode].append({'api':sum('/api/' in u for u in urls),'staticData':sum('/map-data/' in u for u in urls)})
    await context.close()
  assert all(x['api']==0 for x in request_counts['static'])
  print(json.dumps({'scope':'local Chromium isolated five alternating cold contexts','rawMs':results,'medianMs':{k:statistics.median(v) for k,v in results.items()},'requests':request_counts,'noClaimAboutRemoteHost':True}))
  await browser.close()
asyncio.run(main())
