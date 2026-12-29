"""Actual public-source routing via downloaded local server and DB-free static output."""
import asyncio,functools,http.server,json,os,socket,subprocess,tempfile,threading
from pathlib import Path
from playwright.async_api import async_playwright,expect
ROOT=Path(__file__).resolve().parents[2]
def freeport():
    with socket.socket() as s:s.bind(('127.0.0.1',0));return s.getsockname()[1]
async def main():
    with tempfile.TemporaryDirectory(prefix='campus-osm-static-') as temp:
        release=Path(temp)/'map';subprocess.run(['node','scripts/export-osm-advisory.mjs',str(release)],cwd=ROOT,check=True,stdout=subprocess.DEVNULL)
        static=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(http.server.SimpleHTTPRequestHandler,directory=temp));threading.Thread(target=static.serve_forever,daemon=True).start()
        p=freeport();base=f'http://127.0.0.1:{p}';staticbase=f'http://127.0.0.1:{static.server_port}/map'
        env={**os.environ,'LOCAL_DB_HOST':'127.0.0.1','LOCAL_DB_PORT':'1','LOCAL_DB_NAME':'osm_no_db','LOCAL_VALIDATION_HOST':'127.0.0.1','LOCAL_VALIDATION_PORT':str(p),'LOCAL_ADMIN_AUTH':'required'}
        env.pop('LOCAL_DB_PASSWORD',None)
        proc=subprocess.Popen(['node','server/local-validation-server.mjs'],cwd=ROOT,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        try:
            async with async_playwright() as pw:
                opts={'args':['--no-sandbox','--disable-dev-shm-usage']}
                if os.environ.get('CAMPUS_CHROMIUM'):opts['executable_path']=os.environ['CAMPUS_CHROMIUM']
                browser=await pw.chromium.launch(**opts)
                errors=[];external=[];static_api=[]
                for origin,query in [(base,'?source=osm'),(staticbase,'')]:
                    page=await browser.new_page(viewport={'width':1440,'height':900})
                    page.on('pageerror',lambda e:errors.append(str(e)))
                    async def gate(route):
                        u=route.request.url
                        if not u.startswith(origin+'/'):external.append(u);await route.abort()
                        elif origin==staticbase and '/api/' in u:static_api.append(u);await route.abort()
                        else:await route.continue_()
                    await page.route('**/*',gate)
                    if origin==base:
                        for _ in range(60):
                            try:
                                if (await page.request.get(base+'/')).ok:break
                            except Exception:pass
                            await asyncio.sleep(.1)
                        await page.goto(base+'/')
                        await page.get_by_role('link',name='DB 없이 실외 길찾기').click()
                    else:await page.goto(origin+'/html/campus/map_outdoor.html'+query)
                    await expect(page.locator('#map')).to_have_attribute('data-campus-data-mode','OSM_ADVISORY',timeout=15000)
                    await expect(page.locator('#map')).to_have_attribute('data-campus-base-paths','1897')
                    await expect(page.locator('#map')).to_have_attribute('data-reference-radius-m','800')
                    await expect(page.locator('#map')).to_have_attribute('data-reference-landmarks','2')
                    await page.get_by_role('button',name='길찾기 시작').click()
                    await expect(page.locator('#startToggle [data-type=indoor]')).to_be_disabled()
                    await page.locator('#startOsmPlace').select_option('out_osm-2771846010')
                    await page.locator('#endOsmPlace').select_option('out_osm-2772180081')
                    await page.locator('#runRoute').click()
                    await expect(page.locator('#status')).to_contain_text('OSM 예상 경로 탐색 완료')
                    assert await page.locator('.route-card:not(.disabled)').count()==3
                    await expect(page.locator('.campus-map-data-status')).to_contain_text('현장 미검증')
                    # Station route lacks a verified stair-free alternative.
                    await page.locator('#startOsmPlace').select_option('out_osm-3403067521')
                    await page.locator('#endOsmPlace').select_option('out_osm-2771834434')
                    await page.locator('#runRoute').click();await expect(page.locator('#status')).to_contain_text('OSM 예상 경로 탐색 완료')
                    assert await page.locator('.route-card:not(.disabled)').count()==2
                    await page.locator('#startOsmPlace').select_option('out_osm-414685366')
                    await page.locator('#runRoute').click();await expect(page.locator('#status')).to_contain_text('OSM 예상 경로 탐색 완료')
                    handoff_query='?source=osm&start=osm-3403067521'
                    await page.goto(origin+'/html/campus/map_outdoor.html'+handoff_query)
                    await expect(page.locator('#startOsmPlace')).to_have_value('out_osm-3403067521')
                    await page.close()
                    page=await browser.new_page(viewport={'width':390,'height':844});page.on('pageerror',lambda e:errors.append(str(e)));await page.route('**/*',gate)
                    await page.goto(origin+'/mobile/mobile.html'+query)
                    await expect(page.locator('#status-badge')).to_contain_text('OSM 예상 경로')
                    for text,n in [('스타벅스 충무로점','414685366'),('동국대학교후문','2771834434')]:
                        await page.locator('#node-search-input').fill(text);choice=page.locator('#suggestion-list li[data-id="out_osm-'+n+'"]');await expect(choice).to_be_visible();await choice.click()
                    await page.locator('#btn-run-route').click();await expect(page.locator('#status-badge')).to_contain_text('OSM 예상 경로 탐색 완료')
                    await expect(page.locator('.campus-map-data-status')).to_contain_text('현장 미검증')
                    await page.close()
                assert not errors and not external and not static_api,(errors,external,static_api)
                print(json.dumps({'actualSourceRoutes':1897,'downloadedStartupRoute':True,'staticSubpathRoute':True,'desktopProfiles':3,'missingStairFreeAlternativeBlocked':True,'mobileSearchRoute':True,'staticApiRequests':0,'externalRequests':0,'pageErrors':[]},ensure_ascii=False))
                await browser.close()
        finally:proc.terminate();proc.wait(timeout=10);static.shutdown();static.server_close()
asyncio.run(main())
