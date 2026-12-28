"""Browser-only exact arc-selection smoke using a disposable mock snapshot.
No database, user data, external map request or service change is involved.
Run with Python Playwright and optional CAMPUS_CHROMIUM executable override.
"""
import asyncio
import functools
import json
import os
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from playwright.async_api import async_playwright, expect

ROOT = Path(__file__).resolve().parents[2]
def uid(n): return f"00000000-0000-0000-0000-{n:012d}"
A, B, IS, IW = uid(1),uid(2),uid(3),uid(4)
TABLES = {
    "buildings":[{"id":"building","name":"Synthetic Hall"}],
    "floors":[{"id":"floor","building_id":"building","floor_number":None,"floor_key":"MZ","name":"Mezzanine","reconstruction_id":uid(9),"map_image_url":"/api/campus/floor-redraw/"+uid(9)}],
    "outdoor_nodes":[{"id":"oa","name":"Outdoor Alpha","lat":37.5585,"lng":126.9978},{"id":"ob","name":"Outdoor Beta","lat":37.5585,"lng":126.9982}],
    "outdoor_edges":[
        {"id":A,"from_node":"oa","to_node":"ob","type":"stairs","distance":40,"direction":"bidirectional","path_points":[[37.5585,126.9978],[37.55865,126.998],[37.5585,126.9982]]},
        {"id":B,"from_node":"oa","to_node":"ob","type":"walk","distance":180,"direction":"bidirectional","path_points":[[37.5585,126.9978],[37.5583,126.998],[37.5585,126.9982]]}
    ],
    "indoor_nodes":[{"id":"ia","name":"Indoor Alpha","building_id":"building","floor_id":"floor","x":200,"y":550},{"id":"ib","name":"Indoor Beta","building_id":"building","floor_id":"floor","x":800,"y":550}],
    "indoor_edges":[
        {"id":IS,"from_node":"ia","to_node":"ib","type":"stairs","distance":10,"direction":"bidirectional","path_points":[[200,550],[500,700],[800,550]]},
        {"id":IW,"from_node":"ia","to_node":"ib","type":"walk","distance":120,"direction":"bidirectional","path_points":[[200,550],[500,400],[800,550]]}
    ],
    "transfer_edges":[],
    "node_status":[]
}
ETAG='"synthetic-arc-smoke"'
class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path=="/api/campus/snapshot":
            if self.headers.get("If-None-Match")==ETAG:
                self.send_response(304);self.send_header("ETag",ETAG);self.end_headers();return
            payload=json.dumps({"source":"LOCAL_POSTGRESQL","dynamicState":"LOCAL_REVIEWED_ONLY","tables":TABLES}).encode()
            self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("ETag",ETAG);self.send_header("Content-Length",str(len(payload)));self.end_headers();self.wfile.write(payload);return
        if self.path=="/api/campus/floor-redraw/"+uid(9):
            # Approved derived map, never raw floor-plan imagery.
            payload=b'<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="1000"><rect width="1000" height="1000" fill="#eef2ff"/><path d="M50 50 H950 V950 H50 Z" fill="none" stroke="#334155"/></svg>'
            self.send_response(200);self.send_header("Content-Type","image/svg+xml");self.send_header("Content-Length",str(len(payload)));self.end_headers();self.wfile.write(payload);return
        if self.path=="/api/campus/events":
            self.send_response(200);self.send_header("Content-Type","text/event-stream");self.end_headers();return
        return super().do_GET()
    def log_message(self,*args): pass

async def run(origin):
    async with async_playwright() as p:
        kwargs={"args":["--no-sandbox","--disable-dev-shm-usage"]}
        if os.environ.get("CAMPUS_CHROMIUM"):kwargs["executable_path"]=os.environ["CAMPUS_CHROMIUM"]
        browser=await p.chromium.launch(**kwargs)
        context=await browser.new_context(viewport={"width":1300,"height":900})
        page=await context.new_page();errors=[];blocked=[]
        page.on("pageerror",lambda e:errors.append(str(e)))
        async def gate(route):
            if route.request.url.startswith(origin+"/"):
                await route.continue_()
            else:
                blocked.append(route.request.url)
                await route.abort()
        await context.route("**/*",gate)
        async def geometry():
            line=page.locator('.leaflet-overlay-pane path[stroke-width="6"]').first
            await expect(line).to_be_visible(timeout=10000)
            return await line.get_attribute("d")

        await page.goto(origin+"/html/campus/map_outdoor.html",wait_until="domcontentloaded")
        await expect(page.locator("#status")).to_contain_text("출발/도착 유형")
        await page.locator(".landing-btns button").first.click()
        await page.locator('#startToggle [data-type=outdoor]').click()
        await page.locator('#endToggle [data-type=outdoor]').click()
        markers=page.locator(".leaflet-overlay-pane path.leaflet-interactive")
        await markers.first.click();await markers.last.click();await page.locator("#runRoute").click()
        await expect(page.locator("#status")).to_contain_text("경로 탐색 완료")
        await expect(page.locator(".route-card:not(.disabled)")).to_have_count(3)
        outdoor_stair=await geometry()
        await page.locator('#routeModePicker [data-mode=stairs_avoid]').click()
        await expect(page.locator('#routeModePicker [data-mode=stairs_avoid]')).to_have_attribute('aria-pressed','true')
        assert 'active' in (await page.locator('.route-card').last.get_attribute('class')).split()
        await page.locator('.route-card').last.click()
        outdoor_walk=await geometry()
        assert outdoor_walk!=outdoor_stair, (outdoor_walk,outdoor_stair)
        await expect(page.locator(".route-card").last).to_contain_text("3분")

        # Exact indoor arc survives profile choice, page transfer, current ETag.
        await page.locator('#startToggle [data-type=indoor]').click()
        await page.locator('#endToggle [data-type=indoor]').click()
        for kind,id_value in [("start","in_ia"),("end","in_ib")]:
            await page.locator(f"#{kind}Building").select_option("building")
            await page.locator(f"#{kind}IndoorNode").select_option(id_value)
        await page.locator("#runRoute").click()
        await expect(page.locator("#status")).to_contain_text("경로 탐색 완료")
        await page.locator(".route-card").last.click()
        handoff=await page.evaluate("JSON.parse(localStorage.getItem('indoorRoute'))")
        assert handoff[0]["arcIds"]==[IW+":F"] and handoff[0]["graphRevision"]==ETAG,handoff
        await page.locator("#viewIndoor").click()
        await page.wait_for_url("**/map_indoor.html")
        await expect(page.locator("#main-content")).to_be_visible()
        await expect(page.locator("#floorMini option:checked")).to_have_text("Mezzanine")
        await expect(page.locator('img.leaflet-image-layer')).to_have_attribute("src","/api/campus/floor-redraw/"+uid(9))
        await page.wait_for_function("document.querySelector('img.leaflet-image-layer')?.naturalWidth === 1000")
        indoor_walk=await geometry()
        await page.locator("#startFloor").select_option("floor")
        await page.locator("#endFloor").select_option("floor")
        await page.locator("#startNode").select_option("ia")
        await page.locator("#endNode").select_option("ib")
        await page.locator('.modeBtn[data-mode=optimal]').click()
        await page.locator("#runRoute").click()
        indoor_stair=await geometry()
        assert indoor_stair!=indoor_walk,(indoor_stair,indoor_walk)

        # Mobile selects the identical directed arc when the profile changes.
        await page.goto(origin+"/mobile/mobile.html")
        await expect(page.locator("#status-badge")).to_contain_text("준비 완료")
        await page.locator("#node-search-input").fill("Outdoor Alpha")
        await page.locator("#suggestion-list li").first.click()
        await page.locator("#node-search-input").fill("Outdoor Beta")
        await page.locator("#suggestion-list li").first.click()
        await page.locator("#btn-run-route").click()
        await expect(page.locator("#status-badge")).to_contain_text("경로 탐색 완료")
        mobile_stair=await geometry()
        await page.locator('input[value=stairs_avoid]').check()
        await page.locator("#btn-run-route").click()
        mobile_walk=await geometry()
        assert mobile_stair!=mobile_walk,(mobile_stair,mobile_walk)
        assert not errors,errors
        await browser.close()
    print(json.dumps({"desktopOutdoorParallelGeometry":True,"indoorProfileHandoffAndGeometry":True,"mobileParallelGeometry":True,"derivedSvgAndFlexibleFloorLabel":True,"selectedHandoffArc":IW+":F","snapshotETag":ETAG,"pageErrors":errors,"externalRequestsBlocked":len(blocked),"externalRequestsAllowed":0}))

if __name__=="__main__":
    handler=functools.partial(Handler,directory=str(ROOT))
    httpd=ThreadingHTTPServer(("127.0.0.1",0),handler)
    thread=Thread(target=httpd.serve_forever,daemon=True);thread.start()
    try: asyncio.run(run(f"http://127.0.0.1:{httpd.server_port}"))
    finally: httpd.shutdown();httpd.server_close();thread.join()
