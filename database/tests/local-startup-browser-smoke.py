"""No DB startup and responsive map recovery using a real Chromium browser."""
import asyncio, os, json, socket, subprocess, time
from pathlib import Path
from playwright.async_api import async_playwright, expect
ROOT=Path(__file__).resolve().parents[2]

def port():
    with socket.socket() as s:
        s.bind(('127.0.0.1',0));return s.getsockname()[1]

async def test():
    p=port();base=f'http://127.0.0.1:{p}'
    env={**os.environ,'LOCAL_VALIDATION_HOST':'127.0.0.1','LOCAL_VALIDATION_PORT':str(p),'LOCAL_DB_HOST':'127.0.0.1','LOCAL_DB_PORT':'1','LOCAL_DB_NAME':'campus_no_db_fixture','LOCAL_DB_USER':'campus_flow','LOCAL_ADMIN_AUTH':'required'}
    for key in ['LOCAL_DB_PASSWORD','LOCAL_ADMIN_EMAIL','LOCAL_ADMIN_PASSWORD_HASH','LOCAL_VISION_TOKEN','LOCAL_VISION_PORT']:env.pop(key,None)
    server=subprocess.Popen(['node','server/local-validation-server.mjs'],cwd=ROOT,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    try:
        async with async_playwright() as pw:
            options={'args':['--no-sandbox','--disable-dev-shm-usage']}
            if os.environ.get('CAMPUS_CHROMIUM'):options['executable_path']=os.environ['CAMPUS_CHROMIUM']
            browser=await pw.chromium.launch(**options)
            errors=[];external=[]
            for width,height in [(1440,900),(390,844)]:
                page=await browser.new_page(viewport={'width':width,'height':height})
                page.on('pageerror',lambda e:errors.append(str(e)))
                async def gate(route):
                    if route.request.url.startswith(base+'/'):await route.continue_()
                    else:external.append(route.request.url);await route.abort()
                await page.route('**/*',gate)
                for _ in range(40):
                    try:
                        if (await page.request.get(base+'/')).ok:break
                    except Exception:pass
                    assert server.poll() is None
                    await asyncio.sleep(.1)
                await page.goto(base+'/')
                await expect(page.locator('#database-state')).to_have_text('미연결')
                assert await page.locator('html').evaluate('(e)=>getComputedStyle(e).backgroundColor')=='rgb(244, 247, 245)'
                assert await page.evaluate('document.documentElement.scrollWidth <= innerWidth')
                await page.get_by_role('link',name='캠퍼스 지도 열기').click()
                await page.get_by_role('button',name='길찾기 시작').click()
                await expect(page.locator('#map')).to_have_attribute('data-reference-status','REFERENCE_ONLY',timeout=15000)
                await expect(page.locator('#map')).to_have_attribute('data-campus-data-mode','REFERENCE_ONLY')
                assert int(await page.locator('#map').get_attribute('data-reference-footprints'))>=30
                assert await page.locator('#map').get_attribute('data-campus-base-paths')=='0'
                await expect(page.locator('#runRoute')).to_be_disabled()
                await expect(page.locator('.campus-map-data-status')).to_contain_text('DB 미연결')
                await page.goto(base+'/html/campus/navigate.html')
                await expect(page.locator('#map')).to_have_attribute('data-reference-status','REFERENCE_ONLY',timeout=15000)
                await expect(page.locator('#runRoute')).to_be_disabled()
                await page.goto(base+'/mobile/mobile.html')
                await expect(page.locator('#map')).to_have_attribute('data-reference-status','REFERENCE_ONLY',timeout=15000)
                await expect(page.locator('#status-badge')).to_contain_text('DB 미연결')
                await page.locator('#sheet-toggle').click();await expect(page.locator('#sheet-toggle')).to_have_attribute('aria-expanded','true')
                await expect(page.locator('#node-search-input')).to_be_disabled()
                await expect(page.locator('#btn-run-route')).to_be_disabled()
                await page.goto(base+'/html/admin/admin_login.html')
                await expect(page.locator('body')).to_contain_text('DB',timeout=10000)
                await page.close()
            # The raw download entry is a real local file. It must explain how
            # to start the HTTP server rather than navigate into a broken page.
            page=await browser.new_page()
            await page.goto((ROOT/'index.html').as_uri())
            await expect(page.locator('#runtime-message')).to_contain_text('파일을 직접 열면')
            await expect(page.get_by_role('link',name='캠퍼스 지도 열기')).to_have_attribute('aria-disabled','true')
            await page.close();await browser.close();assert not errors,errors;assert not external,external
            print(json.dumps({'desktopAndMobileReferenceMap':True,'noDbRouteDisabled':True,'fileLaunchInstructions':True,'externalRequests':0,'pageErrors':errors},ensure_ascii=False))
    finally:
        server.terminate();server.wait(timeout=10)
asyncio.run(test())
