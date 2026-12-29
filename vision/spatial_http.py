"""Authenticated loopback-only HTTP boundary for the operator-started spatial engine."""
from __future__ import annotations
import hmac
import json
import math
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

CONFIG_KEYS = {"confidence", "output_width", "output_height", "space_width_m", "space_height_m", "source_points"}


def validate_calibration(data, frame_size=None):
    if not isinstance(data, dict) or set(data) != CONFIG_KEYS:
        raise ValueError("Invalid calibration fields")
    def finite(v, lo, hi):
        return type(v) in (float, int) and math.isfinite(v) and lo <= v <= hi
    if not finite(data["confidence"], .05, 1) or type(data["output_width"]) is not int or not finite(data["output_width"], 320, 1920) or type(data["output_height"]) is not int or not finite(data["output_height"], 240, 1080) or not finite(data["space_width_m"], .01, 10000) or not finite(data["space_height_m"], .01, 10000):
        raise ValueError("Calibration settings outside permitted range")
    points = data["source_points"]
    if not isinstance(points, list) or len(points) not in (0, 4) or any(not isinstance(p, list) or len(p) != 2 or not all(finite(x, 0, 16384) for x in p) for p in points):
        raise ValueError("Four finite calibration points required")
    if points:
        if not frame_size or len(frame_size) != 2 or min(frame_size) <= 0:
            raise RuntimeError("Live frame required for calibration")
        w, h = frame_size
        if any(not (0 <= x < w and 0 <= y < h) for x, y in points):
            raise ValueError("Calibration points outside live frame")
        for i in range(4):
            a,b,c = points[i], points[(i+1)%4], points[(i+2)%4]
            if (b[0]-a[0])*(c[1]-b[1])-(b[1]-a[1])*(c[0]-b[0]) <= 1:
                raise ValueError("Clockwise convex quadrilateral required")
    return dict(data)


def make_handler(engine, token):
    if not isinstance(token,str) or not re.fullmatch(r"[A-Za-z0-9_-]{32,256}", token):
        raise ValueError("LOCAL_VISION_TOKEN must contain 32–256 safe characters")
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        def setup(self):
            super().setup()
            self.connection.settimeout(5)
        def log_message(self, *_args):
            pass
        def _send(self, payload, typ="application/json; charset=utf-8", status=200):
            self.send_response(status)
            self.send_header("Content-Type",typ)
            self.send_header("Content-Length",str(len(payload)))
            self.send_header("Cache-Control","no-store")
            self.send_header("X-Content-Type-Options","nosniff")
            self.send_header("Connection","close")
            self.end_headers()
            self.close_connection=True
            try:self.wfile.write(payload)
            except (BrokenPipeError, ConnectionResetError):pass
        def _json(self,payload,status=200):
            self._send(json.dumps(payload,ensure_ascii=False,allow_nan=False).encode("utf-8"),status=status)
        def _auth(self):
            if self.client_address[0] != "127.0.0.1" or self.headers.get("Origin") or self.headers.get("Sec-Fetch-Site") == "cross-site":
                self._json({"error":"Local server access only"},403)
                return False
            provided=self.headers.get("Authorization","")
            if not hmac.compare_digest(provided.encode("utf-8"),("Bearer "+token).encode("utf-8")):
                self._json({"error":"Authentication required"},401)
                return False
            return True
        def _status(self):
            data=engine.status()
            return {k:v for k,v in data.items() if k in {"running","camera_online","analysis_active","frame_age_sec","last_frame_at","people_count","fps","frame_size","calibrated","depth_sensor"}} | {"config":{k:data["config"][k] for k in CONFIG_KEYS}}
        def do_OPTIONS(self):
            self._json({"error":"No cross-origin API"},403)
        def do_GET(self):
            if not self._auth():return
            if self.path == "/api/health":
                self._json(self._status());return
            if self.path in {"/frame/source","/frame/topview"}:
                frame=engine.current_frame(self.path.rsplit("/",1)[1])
                if not frame:self._json({"error":"No recent frame"},409);return
                self._send(frame,"image/jpeg");return
            self._json({"error":"Not found"},404)
        def _read_json(self,limit):
            if self.headers.get("Content-Type","").split(";")[0]!="application/json":
                raise ValueError("JSON required")
            if self.headers.get("Transfer-Encoding"):
                raise ValueError("Chunked input not accepted")
            length=int(self.headers.get("Content-Length","0"))
            if length<=0 or length>limit:raise ValueError("Request size outside limit")
            self.connection.settimeout(5)
            return json.loads(self.rfile.read(length).decode("utf-8"))
        def do_PUT(self):
            if not self._auth():return
            if self.path!="/api/config":self._json({"error":"Not found"},404);return
            try:
                data=self._read_json(4096)
                engine.update_calibration(data)
                self._json(self._status())
            except RuntimeError:self._json({"error":"Live camera frame required"},409)
            except (ValueError, TypeError, KeyError, IndexError, TimeoutError, OverflowError):self._json({"error":"Invalid calibration"},400)
        def do_POST(self):
            if not self._auth():return
            # Preserve the trusted service-side obstacle draft, not exposed by the admin proxy.
            if self.path!="/api/indoor/obstacle-draft":self._json({"error":"Not found"},404);return
            try:
                payload=self._read_json(24*1024*1024)
                result=engine.create_obstacle_draft(payload.get("images",[]),int(payload.get("plan_width",1000)),int(payload.get("plan_height",1000)))
                self._json(result)
            except (ValueError,TypeError,KeyError,IndexError,TimeoutError,OverflowError):self._json({"error":"Obstacle draft input invalid"},400)
    return Handler


def serve(engine, token, host="127.0.0.1", port=8765):
    if host!="127.0.0.1":raise ValueError("Spatial service requires 127.0.0.1")
    if not 1024<=port<=65535:raise ValueError("Invalid local service port")
    return ThreadingHTTPServer((host,port),make_handler(engine,token))
