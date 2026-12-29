"""Synthetic HTTP fixture: real spatial service auth/validation handler, no YOLO or camera."""
import os,sys,io,threading
from pathlib import Path
from PIL import Image
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/"vision"))
from spatial_http import serve,validate_calibration
if os.environ.get('CAMPUS_E2E_DISPOSABLE')!='1':raise RuntimeError("Disposable fixture only")
class SyntheticEngine:
 def __init__(self):
  self.config={"confidence":.35,"output_width":720,"output_height":480,"space_width_m":12.0,"space_height_m":8.0,"source_points":[],"video_source":"secret-source-never-exposed","model_path":"never-exposed"}
  self.online=os.environ.get("CAMPUS_VISION_FIXTURE_ONLINE")=="1"
  self.lock=threading.Lock()
  self.frames={}
  for view,color in [('source',(18,60,100)),('topview',(12,150,160))]:
   buf=io.BytesIO();Image.new('RGB',(640,480),color).save(buf,format='JPEG');self.frames[view]=buf.getvalue()
 def status(self):
  with self.lock:
   return {"running":True,"camera_online":self.online,"analysis_active":self.online,"last_frame_at":None,"frame_age_sec":.1 if self.online else None,"people_count":3,"fps":9.5,"frame_size":[640,480],"calibrated":len(self.config["source_points"])==4,"depth_sensor":{"active":False},"config":self.config}
 def update_calibration(self,v):
  with self.lock:self.config={**self.config,**validate_calibration(v,[640,480] if self.online else None)}
 def current_frame(self,view):return self.frames[view] if self.online else None
 def create_obstacle_draft(self,*args):raise ValueError('Fixture does not implement obstacle inference')
server=serve(SyntheticEngine(),os.environ["LOCAL_VISION_TOKEN"],port=int(os.environ["LOCAL_VISION_PORT"]))
server.serve_forever()
