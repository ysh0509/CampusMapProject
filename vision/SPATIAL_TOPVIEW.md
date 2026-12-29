# Local single-camera Spatial 2D analysis

The original OpenCV + local YOLO engine detects people and projects their floor-contact points into a calibrated bird's-eye-view plane. The administrator page previews this real local analysis; it does not generate fake observations, send device commands, or apply camera results to routing costs automatically.

## Operator setup

Use a separate local Python 3.12 environment for vision. Install a compatible CPU/GPU PyTorch and torchvision distribution first (the disposable CPU checkpoint test used torch 2.16.0+cpu and torchvision 0.29.2+cpu), then `python -m pip install -r vision/spatial-requirements.txt`. Keep the existing local model file (`../yolov8n.pt` relative to this directory). The application sets YOLO offline mode and disables automatic package installation. `npm run test:vision:model` checks the local checkpoint against a synthetic blank frame without opening a camera. The service refuses a missing model rather than fetching a model implicitly. Do not expose the Python server to another network.

Generate a unique random bearer token of 32–256 URL-safe characters and configure **both Node and Python processes** with the same `LOCAL_VISION_TOKEN` and `LOCAL_VISION_PORT` (for example 8765). Keep the token in local protected process configuration, never browser code, a committed file or user-facing URL. Use the existing local PostgreSQL administration setup; authentication and the local confirmation header are required.

PowerShell example (set environment variables locally first, then launch from separate shells with matching settings):

```powershell
npm start
.\vision\.venv\Scripts\python.exe .\vision\spatial_topview.py
```

Without an explicit `--enable-capture`, Python runs with capture disabled, no YOLO model initialized and no camera opened. Only when the local operator is ready and authorized to use a camera, start the service with a selected source:

```powershell
.\vision\.venv\Scripts\python.exe .\vision\spatial_topview.py --enable-capture --source 0
```

Sources are chosen at service startup by the operator (`--source` or `LOCAL_VISION_SOURCE`), **not** from the web page. The Python service binds only to `127.0.0.1` with token authentication and no CORS. Node uses four fixed same-origin administrator proxy endpoints. No arbitrary upstream or source URL is accepted from the web. Private source/model information is not returned to clients.

Sign into the administrator and open **운영 분석 → 카메라 공간 분석**, or `/html/admin/admin_spatial_analysis.html` (redirects to the dedicated same-origin page).

## Preview and calibration

- Health, source and top-view images come from the actual service. The page requests bounded JPEG snapshots roughly every 700 ms and separately reports the actual analysis FPS. No unbounded streaming connection retains an expired administrator session.
- If the service is unreachable, the page reports “미연결”. With no current camera frame (older than three seconds), it suppresses counts/FPS and images. This is distinct from a currently observed zero.
- On the source frame click four floor points in order: top-left, top-right, bottom-right, bottom-left. Only a clockwise convex quadrilateral within the current frame is accepted.
- Enter the real width/height in metres, output size and confidence. Save to configure the analysis service. The homography assumes an approximately flat plane.
- The local private runtime config (`vision/.local-spatial-config.json`, or operator-defined `LOCAL_VISION_CONFIG`) persists settings atomically without storing source URLs or model paths. Saved points are reused only for the same source fingerprint and frame size; reconfirm points when the camera is repositioned or physically replaced.
- RealSense depth is active only if an aligned depth capture is actually available. No detection or draft is asserted from unavailable input.

## Boundaries

The legacy browser-direct image/obstacle/URL API is no longer the administrator workflow. The trusted Python-side obstacle draft remains token-authenticated, but is not exposed by this camera-preview proxy and not silently bound to the separately managed floor-plan review system. Monocular object drafts are not reliable metric 3D geometry. Device controls, manual congestion observations, route state approvals, and indoor floor-plan review remain separate local administrator workflows.
