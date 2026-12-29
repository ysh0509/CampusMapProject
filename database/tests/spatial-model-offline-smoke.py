"""Optional actual local checkpoint test; no camera or network/model download."""
import hashlib,json,os,sys,tempfile,time
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'vision'))
import numpy as np
import torch
from spatial_topview import load_yolo
model_path=ROOT/'yolov8n.pt'
assert model_path.is_file()
with tempfile.TemporaryDirectory(prefix='campus-yolo-test-') as d:
    os.environ['YOLO_CONFIG_DIR']=d
    start=time.perf_counter();model=load_yolo(str(model_path));load_s=time.perf_counter()-start
    frame=np.zeros((320,320,3),dtype=np.uint8)
    start=time.perf_counter();result=model.predict(frame,device='cpu',imgsz=320,verbose=False,save=False)[0];elapsed=time.perf_counter()-start
    assert list(result.orig_shape)==[320,320] and len(result.boxes)==0
    print(json.dumps({'actualLocalYOLO':True,'torch':torch.__version__,'model_sha256':hashlib.sha256(model_path.read_bytes()).hexdigest(),'syntheticBlankFrame':True,'boxes':len(result.boxes),'input':[320,320],'load_s':load_s,'predict_s':elapsed,'cameraOpened':False,'offline':os.environ['YOLO_OFFLINE']=='true','operatingInference':False}))
