"""Disposable no-camera engine state test: import guards prove no capture/model initialization.
The OpenCV/YOLO bindings are deliberate failing sentinels, not inference results."""
from pathlib import Path
from types import ModuleType
import sys,os,tempfile,json,time
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/"vision"))
def forbidden(*args,**kwargs):
 raise AssertionError("Device/model use forbidden in no-camera fixture")
cv=ModuleType("cv2")
cv.VideoCapture=forbidden
model=ModuleType("ultralytics")
model.YOLO=forbidden
sys.modules["cv2"]=cv
sys.modules["ultralytics"]=model
with tempfile.TemporaryDirectory() as temp:
 path=Path(temp)/"config.json"
 os.environ["LOCAL_VISION_CONFIG"]=str(path)
 from spatial_topview import SpatialEngine,CONFIG_KEYS
 e=SpatialEngine("fixture-source-1",False)
 e.start()
 assert not e.status()["running"] and not e.status()["camera_online"]
 assert e.model is None and e.capture is None and e.current_frame("source") is None
 print("PASS no model/camera initialization and no frame in disabled mode")
 config={k:e.config[k] for k in CONFIG_KEYS}
 try:e.update_calibration({**config,"source_points":[[0,0],[100,0],[100,100],[0,100]]})
 except RuntimeError:pass
 else:raise AssertionError("Offline points accepted")
 print("PASS no offline point calibration")
 # Synthetic in-memory frame metadata ONLY; no image capture or inference is called.
 e.frame_size=[640,480];e.last_frame_monotonic=time.monotonic();e.source_jpeg=b"synthetic frame marker"
 e.update_calibration({**config,"source_points":[[0,0],[100,0],[100,100],[0,100]]})
 data=json.loads(path.read_text())
 assert "fixture-source-1" not in path.read_text() and "video_source" not in data and "model_path" not in data
 assert e.current_frame("source") is None and data["calibration_frame_size"]==[640,480]
 assert len(SpatialEngine("fixture-source-1",False).config["source_points"])==4
 assert not SpatialEngine("fixture-source-2",False).config["source_points"]
 print("PASS source-specific config persistence / no raw source / prior frame invalidated")
