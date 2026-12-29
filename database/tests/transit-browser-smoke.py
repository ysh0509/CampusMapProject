"""Read-only transit UI in downloaded local startup and content-addressed static export."""
import asyncio,functools,http.server,json,os,socket,subprocess,tempfile,threading
from pathlib import Path
from playwright.async_api import async_playwright,expect
ROOT=Path(__file__).resolve().parents[2]
def freeport():
    with socket.socket() as s:s.bind(('127.0.0.1',0));return s.getsockname()[1]
async def main():
    with tempfile.TemporaryDirectory(prefix='campus-transit-static-') as temp:
        release=Path(temp)/'map'
        subprocess.run(['node','scripts/export-osm-advisory.mjs',str(release)],cwd=ROOT,check=True,stdout=subprocess.DEVNULL)
        static=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(http.server.SimpleHTTPRequestHandler,directory=temp))
        threading.Thread(target=static.serve_forever,daemon=True).start()
        p=freeport();base=f'http://127.0.0.1:{p}';staticbase=f'http://127.0.0.1:{static.server_port}/map'
        env={**os.environ,'LOCAL_DB_HOST':'127.0.0.1','LOCAL_DB_PORT':'1','LOCAL_DB_NAME':'transit_no_db','LOCAL_VALIDATION_HOST':'127.0.0.1','LOCAL_VALIDATION_PORT':str(p),'LOCAL_ADMIN_AUTH':'required'}
        env.pop('LOCAL_DB_PASSWORD',None)
        proc=subprocess.Popen(['node','server/local-validation-server.mjs'],cwd=ROOT,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        try:
            async with async_playwright() as pw:
                opts={'args':['--no-sandbox','--disable-dev-shm-usage']}
                if os.environ.get('CAMPUS_CHROMIUM'):opts['executable_path']=os.environ['CAMPUS_CHROMIUM']
                browser=await pw.chromium.launch(**opts)
                errors=[];external=[];api=[]
                for origin in [base,staticbase]:
                    for viewport in [{'width':1440,'height':900},{'width':390,'height':844}]:
                        page=await browser.new_page(viewport=viewport)
                        page.on('pageerror',lambda e:errors.append(str(e)))
                        async def gate(route):
                            u=route.request.url
                            if not u.startswith(origin+'/'):external.append(u);await route.abort()
                            elif '/api/' in u:api.append(u);await route.abort()
                            else:await route.continue_()
                        await page.route('**/*',gate)
                        if origin==base:
                            for _ in range(60):
                                try:
                                    if (await page.request.get(base+'/')).ok:break
                                except Exception:pass
                                await asyncio.sleep(.1)
                        await page.goto(origin+'/html/campus/transit.html')
                        await expect(page.locator('#transitStatus')).to_contain_text('21역 준비 완료',timeout=15000)
                        assert await page.locator('#stationList .station').count()==21
                        await expect(page.locator('#stationCount')).to_contain_text('14개 핵심역 · 7개 환승 연결역')
                        await expect(page.locator('#stationList')).to_contain_text('GTX-A · 범위 밖')
                        assert await page.locator('#transitMap circle').count()>=21
                        assert await page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), await page.evaluate('({viewport:innerWidth,scroll:document.documentElement.scrollWidth,overflow:[...document.querySelectorAll("body *")].filter(e=>e.getBoundingClientRect().right>innerWidth+1&&e.tagName!=="svg").slice(0,10).map(e=>[e.tagName,String(e.className),e.getBoundingClientRect().right])})')
                        await page.select_option('#fromStation','혜화');await page.select_option('#toStation','동대입구')
                        await page.click('#runTransit')
                        await expect(page.locator('.route-summary')).to_have_text('4정거장 · 환승 1회')
                        await expect(page.locator('#routeResult')).to_contain_text('충무로 환승')
                        await expect(page.locator('#routeResult')).to_contain_text('보행 연결 보류')
                        await page.select_option('#fromStation','약수');await page.select_option('#toStation','동대문역사문화공원')
                        await page.check('input[value="stops"]');await page.click('#runTransit')
                        await expect(page.locator('.route-summary')).to_have_text('2정거장 · 환승 1회')
                        await expect(page.locator('#routeResult')).to_contain_text('청구 환승')
                        await page.select_option('#fromStation','명동');await page.select_option('#toStation','충무로');await page.click('#runTransit')
                        await expect(page.locator('#routeResult')).to_contain_text('8번 출구')
                        await expect(page.locator('#routeResult a')).to_have_attribute('href',origin+'/html/campus/map_outdoor.html?source=osm&start=osm-3403067521')
                        await page.close()
                # Actual release bytes are checked against manifest, not just a schema label.
                target=release/'map-data/transit-network.json'
                original=target.read_bytes();target.write_bytes(original+b' ')
                page=await browser.new_page()
                await page.goto(staticbase+'/html/campus/transit.html')
                await expect(page.locator('#transitStatus')).to_contain_text('데이터 로드 실패')
                await expect(page.locator('#runTransit')).to_be_disabled()
                await page.close();target.write_bytes(original)
                assert not errors and not external and not api,(errors,external,api)
                await browser.close()
                print(json.dumps({'coreStations':14,'allTransitStations':21,'localDesktopMobile':True,'staticDesktopMobile':True,'transferPath':True,'shorterConnectorTransfer':True,'noApiRequests':True,'externalRequests':0,'staticIntegrityFailureClosed':True},ensure_ascii=False))
        finally:
            proc.terminate();proc.wait(timeout=10);static.shutdown();static.server_close()
asyncio.run(main())
