"""Single-camera 2D spatial analysis and bird's-eye-view streaming service."""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import math
import os
import tempfile
import threading
import time
from collections import deque
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from spatial_http import CONFIG_KEYS, serve, validate_calibration


BASE_DIR = Path(__file__).resolve().parent
CONFIG_PATH = BASE_DIR / "spatial_topview_config.json"
RUNTIME_CONFIG = Path(os.environ.get("LOCAL_VISION_CONFIG", str(BASE_DIR / ".local-spatial-config.json"))).resolve()


def load_yolo(model_path):
    # Health-only mode must not import or initialize an inference model.
    # A local checkpoint is mandatory; never auto-install or download model assets.
    os.environ["YOLO_OFFLINE"] = "true"
    os.environ["YOLO_AUTOINSTALL"] = "false"
    os.environ.setdefault("YOLO_CONFIG_DIR", str(BASE_DIR / ".local-yolo"))
    from ultralytics import YOLO
    return YOLO(model_path)


def load_config(source=None) -> dict[str, Any]:
    defaults = {
        "video_source": "0",
        "model_path": "../yolov8n.pt",
        "confidence": 0.35,
        "output_width": 720,
        "output_height": 480,
        "space_width_m": 12.0,
        "space_height_m": 8.0,
        "source_points": [],
    }
    if CONFIG_PATH.exists():
        defaults.update(json.loads(CONFIG_PATH.read_text(encoding="utf-8")))
    if source is not None:
        defaults["video_source"] = source
    # A calibration from a different camera/source or frame geometry is not reused.
    defaults["source_points"] = []
    defaults["calibration_frame_size"] = None
    if RUNTIME_CONFIG.exists():
        stored = json.loads(RUNTIME_CONFIG.read_text(encoding="utf-8"))
        defaults.update({k: stored[k] for k in CONFIG_KEYS if k != "source_points" and k in stored})
        fingerprint = hashlib.sha256(str(defaults["video_source"]).encode()).hexdigest()
        if stored.get("source_binding") == fingerprint:
            defaults["source_points"] = stored.get("source_points", [])
            defaults["calibration_frame_size"] = stored.get("calibration_frame_size")
    validate_calibration({k:defaults[k] for k in CONFIG_KEYS}, defaults["calibration_frame_size"])
    return defaults


def save_config(config: dict[str, Any]) -> None:
    # Do not persist operator-selected source URLs, model paths or credentials.
    RUNTIME_CONFIG.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(prefix=".spatial-config-",dir=RUNTIME_CONFIG.parent)
    try:
        with os.fdopen(fd,"w",encoding="utf-8") as file:
            data={k:config[k] for k in CONFIG_KEYS}
            data["source_binding"]=hashlib.sha256(str(config["video_source"]).encode()).hexdigest()
            data["calibration_frame_size"]=config.get("calibration_frame_size")
            json.dump(data,file,ensure_ascii=False,indent=2)
        os.replace(name,RUNTIME_CONFIG)
    finally:
        if os.path.exists(name):os.unlink(name)



def parse_source(value: str) -> int | str:
    value = str(value).strip()
    return int(value) if value.isdigit() else value


def decode_data_url(data_url: str) -> np.ndarray:
    encoded = data_url.split(",", 1)[1] if "," in data_url else data_url
    raw = base64.b64decode(encoded)
    image = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        raise ValueError("Unable to decode one of the uploaded images")
    return image


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def detect_depth_sensor() -> dict[str, Any]:
    try:
        import pyrealsense2 as rs

        devices = rs.context().query_devices()
        if len(devices) > 0:
            names = [device.get_info(rs.camera_info.name) for device in devices]
            return {
                "available": True,
                "active": False,
                "mode": "depth",
                "devices": names,
                "confirmation_required": False,
            }
    except (ImportError, RuntimeError):
        pass
    return {
        "available": False,
        "active": False,
        "mode": "monocular",
        "devices": [],
        "confirmation_required": True,
    }


class SpatialEngine:
    def __init__(self, source=None, enable_capture=False) -> None:
        self.config = load_config(source)
        model_path = Path(self.config["model_path"])
        if not model_path.is_absolute():
            model_path = (BASE_DIR / model_path).resolve()
        if not model_path.is_file():raise ValueError("Local YOLO model file is missing")
        self.model_path = str(model_path)
        self.model = load_yolo(self.model_path) if enable_capture else None
        self.enable_capture = enable_capture
        self.lock = threading.Lock()
        self.stop_event = threading.Event()
        self.capture: cv2.VideoCapture | None = None
        self.depth_pipeline = None
        self.depth_align = None
        self.depth_frame = None
        self.depth_intrinsics = None
        self.rs = None
        self.worker: threading.Thread | None = None
        self.source_jpeg: bytes | None = None
        self.topview_jpeg: bytes | None = None
        self.frame_size = [0, 0]
        self.people_count = 0
        self.fps = 0.0
        self.last_error = ""
        self.last_frame_at = ""
        self.last_frame_monotonic = 0.0
        self.depth_sensor = detect_depth_sensor() if enable_capture else {"available":False,"active":False,"mode":"disabled","devices":[],"confirmation_required":True}
        self.trails: dict[int, deque[tuple[int, int]]] = {}
        self.config_revision=0

    def start(self) -> None:
        if not self.enable_capture:return
        if self.worker and self.worker.is_alive():
            return
        self.stop_event.clear()
        self.worker = threading.Thread(target=self._run, daemon=True)
        self.worker.start()

    def restart_capture(self) -> None:
        with self.lock:
            if self.capture and hasattr(self.capture, "release"):
                self.capture.release()
            if self.depth_pipeline:
                try:
                    self.depth_pipeline.stop()
                except RuntimeError:
                    pass
            self.depth_pipeline = None
            self.depth_align = None
            self.depth_frame = None
            self.depth_intrinsics = None
            self.depth_sensor["active"] = False
            self.capture = None
            self.source_jpeg = self.topview_jpeg = None
            self.last_frame_monotonic = 0.0
            self.trails.clear()

    def update_calibration(self, incoming: dict[str, Any]) -> None:
        with self.lock:
            frame_age = time.monotonic() - self.last_frame_monotonic if self.last_frame_monotonic else None
            live_size = self.frame_size if frame_age is not None and frame_age <= 3.0 else None
            validated = validate_calibration(incoming, live_size)
            new_config = {**self.config, **validated, "calibration_frame_size":list(live_size) if validated["source_points"] else None}
            save_config(new_config)
            self.config = new_config
            self.config_revision += 1
            self.last_frame_monotonic = 0.0
            self.source_jpeg = self.topview_jpeg = None

    def current_frame(self, view: str) -> bytes | None:
        with self.lock:
            if not self.last_frame_monotonic or time.monotonic() - self.last_frame_monotonic > 3.0:
                return None
            return self.source_jpeg if view == "source" else self.topview_jpeg

    def status(self) -> dict[str, Any]:
        with self.lock:
            frame_age = (
                time.monotonic() - self.last_frame_monotonic
                if self.last_frame_monotonic
                else None
            )
            return {
                "running": bool(self.worker and self.worker.is_alive()),
                "camera_online": frame_age is not None and frame_age <= 3.0,
                "analysis_active": frame_age is not None and frame_age <= 3.0,
                "last_frame_at": self.last_frame_at or None,
                "frame_age_sec": round(frame_age, 2) if frame_age is not None else None,
                "people_count": self.people_count,
                "fps": round(self.fps, 1),
                "frame_size": self.frame_size,
                "calibrated": len(self.config.get("source_points", [])) == 4 and self.config.get("calibration_frame_size")==self.frame_size,
                "last_error": self.last_error,
                "depth_sensor": self.depth_sensor,
                "config": self.config,
            }

    def create_obstacle_draft(
        self, images: list[dict[str, Any]], plan_width: int, plan_height: int
    ) -> dict[str, Any]:
        print(f"DEBUG: Received {len(images)} images for analysis.")
        if len(images) < 2:
            raise ValueError("At least two room images are required")
        if len(images) > 12:
            raise ValueError("A maximum of 12 images can be processed at once")

        if self.model is None:self.model = load_yolo(self.model_path)
        ignored_classes = {"person", "bird", "cat", "dog"}
        candidates: list[dict[str, Any]] = []
        total = len(images)

        for image_index, item in enumerate(images):
            frame = decode_data_url(str(item.get("data_url", "")))
            frame_height, frame_width = frame.shape[:2]
            angle = float(item.get("angle", image_index * 360 / total))
            result = self.model.predict(
                frame,
                conf=max(0.2, float(self.config["confidence"])),
                verbose=False,
            )[0]
            print(f"\n--- DEBUG: Image {image_index+1} Analysis ---")
            print(f"Detected boxes: {len(result.boxes)}")

            for box_index, box in enumerate(result.boxes):
                class_id = int(box.cls[0].item())
                label = str(self.model.names[class_id])
                if label in ignored_classes:
                    continue
                confidence = float(box.conf[0].item())
                x1, y1, x2, y2 = box.xyxy[0].tolist()
                center_x = ((x1 + x2) / 2) / frame_width
                foot_y = min(1.0, y2 / frame_height)

                # A perspective-based draft only: lower detections are nearer to
                # the camera; horizontal image position offsets the bearing.
                depth = 0.12 + (1.0 - foot_y) * 0.72
                bearing = math.radians(angle + (center_x - 0.5) * 70)
                center_plan_x = plan_width / 2 + math.sin(bearing) * depth * plan_width / 2
                center_plan_y = plan_height / 2 - math.cos(bearing) * depth * plan_height / 2
                size_ratio = max(0.025, min(0.14, (x2 - x1) / frame_width * 0.18))
                half_width = plan_width * size_ratio
                half_height = plan_height * size_ratio
                polygon = [
                    [max(0, center_plan_x - half_width), max(0, center_plan_y - half_height)],
                    [min(plan_width, center_plan_x + half_width), max(0, center_plan_y - half_height)],
                    [min(plan_width, center_plan_x + half_width), min(plan_height, center_plan_y + half_height)],
                    [max(0, center_plan_x - half_width), min(plan_height, center_plan_y + half_height)],
                ]
                candidates.append(
                    {
                        "id": f"{image_index + 1}-{box_index + 1}",
                        "label": label,
                        "confidence": round(confidence, 3),
                        "source_image": str(item.get("name", f"image-{image_index + 1}")),
                        "view_angle": angle,
                        "polygon": polygon,
                        "enabled": True,
                    }
                )

        return {
            "plan_width": plan_width,
            "plan_height": plan_height,
            "method": "multi-view-object-draft",
            "warning": "Draft coordinates require review because monocular photos do not provide absolute depth.",
            "candidates": candidates,
        }

    def _open_capture(self) -> Any:
        source = parse_source(self.config["video_source"])
        if self.depth_sensor["available"] and isinstance(source, int):
            import pyrealsense2 as rs

            pipeline = rs.pipeline()
            pipeline_config = rs.config()
            pipeline_config.enable_stream(rs.stream.depth, 640, 480, rs.format.z16, 30)
            pipeline_config.enable_stream(rs.stream.color, 640, 480, rs.format.bgr8, 30)
            pipeline.start(pipeline_config)
            self.rs = rs
            self.depth_pipeline = pipeline
            self.depth_align = rs.align(rs.stream.color)
            self.depth_sensor["active"] = True
            self.depth_sensor["confirmation_required"] = False
            return pipeline
        if self.depth_sensor["available"]:
            self.depth_sensor["active"] = False
            self.depth_sensor["confirmation_required"] = True
        capture = cv2.VideoCapture(source)
        if not capture.isOpened():
            raise RuntimeError(f"Unable to open video source: {source}")
        capture.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        return capture

    def _read_frame(self) -> tuple[bool, np.ndarray | None]:
        if self.depth_pipeline:
            frames = self.depth_pipeline.wait_for_frames(timeout_ms=3000)
            aligned = self.depth_align.process(frames)
            color_frame = aligned.get_color_frame()
            depth_frame = aligned.get_depth_frame()
            if not color_frame or not depth_frame:
                return False, None
            self.depth_frame = depth_frame
            self.depth_intrinsics = depth_frame.profile.as_video_stream_profile().intrinsics
            return True, np.asanyarray(color_frame.get_data())
        return self.capture.read()

    def _homography(self, config, frame_size) -> np.ndarray | None:
        points = config.get("source_points", [])
        if len(points) != 4 or config.get("calibration_frame_size") != frame_size:
            return None
        width = int(config["output_width"])
        height = int(config["output_height"])
        src = np.asarray(points, dtype=np.float32)
        dst = np.asarray(
            [[0, 0], [width - 1, 0], [width - 1, height - 1], [0, height - 1]],
            dtype=np.float32,
        )
        return cv2.getPerspectiveTransform(src, dst)

    @staticmethod
    def _encode(frame: np.ndarray) -> bytes | None:
        ok, encoded = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 82])
        return encoded.tobytes() if ok else None

    def _draw_grid(self, canvas: np.ndarray) -> None:
        height, width = canvas.shape[:2]
        for index in range(1, 12):
            x = round(width * index / 12)
            cv2.line(canvas, (x, 0), (x, height), (43, 61, 81), 1)
        for index in range(1, 8):
            y = round(height * index / 8)
            cv2.line(canvas, (0, y), (width, y), (43, 61, 81), 1)
        cv2.rectangle(canvas, (0, 0), (width - 1, height - 1), (71, 118, 230), 2)

    def _run(self) -> None:
        frame_counter = 0
        fps_started = time.perf_counter()
        seen_revision = -1
        while not self.stop_event.is_set():
            try:
                if self.capture is None:
                    self.capture = self._open_capture()
                    self.last_error = ""

                ok, frame = self._read_frame()
                if not ok:
                    self.restart_capture()
                    time.sleep(1)
                    continue

                with self.lock:
                    config = self.config
                    revision = self.config_revision
                if revision != seen_revision:
                    self.trails.clear()
                    seen_revision = revision
                frame_height, frame_width = frame.shape[:2]
                result = self.model.track(
                    frame,
                    persist=True,
                    classes=[0],
                    conf=float(config["confidence"]),
                    verbose=False,
                )[0]
                homography = self._homography(config,[frame_width,frame_height])
                top_height = int(config["output_height"])
                top_width = int(config["output_width"])
                topview = np.full((top_height, top_width, 3), (18, 29, 43), np.uint8)
                self._draw_grid(topview)

                active_ids: set[int] = set()
                detections = 0
                boxes = result.boxes
                if boxes is not None:
                    ids = boxes.id.int().cpu().tolist() if boxes.id is not None else []
                    for index, box in enumerate(boxes.xyxy.cpu().numpy()):
                        x1, y1, x2, y2 = map(int, box)
                        foot = np.asarray([[[float((x1 + x2) / 2), float(y2)]]], np.float32)
                        track_id = ids[index] if index < len(ids) else index + 1
                        active_ids.add(track_id)
                        detections += 1
                        cv2.rectangle(frame, (x1, y1), (x2, y2), (52, 211, 153), 2)
                        cv2.circle(frame, tuple(foot[0, 0].astype(int)), 5, (46, 164, 255), -1)
                        cv2.putText(
                            frame,
                            f"ID {track_id}",
                            (x1, max(22, y1 - 7)),
                            cv2.FONT_HERSHEY_SIMPLEX,
                            0.55,
                            (255, 255, 255),
                            2,
                        )

                        px = py = -1
                        if self.depth_frame is not None and self.depth_intrinsics is not None:
                            depth_m = self.depth_frame.get_distance(
                                max(0, min(frame_width - 1, int(foot[0, 0, 0]))),
                                max(0, min(frame_height - 1, int(foot[0, 0, 1]))),
                            )
                            if depth_m > 0:
                                point_3d = self.rs.rs2_deproject_pixel_to_point(
                                    self.depth_intrinsics,
                                    [float(foot[0, 0, 0]), float(foot[0, 0, 1])],
                                    depth_m,
                                )
                                width_m = float(config["space_width_m"])
                                height_m = float(config["space_height_m"])
                                px = int(top_width / 2 + point_3d[0] / width_m * top_width)
                                py = int(top_height - point_3d[2] / height_m * top_height)
                        elif homography is not None:
                            projected = cv2.perspectiveTransform(foot, homography)[0, 0]
                            px, py = map(int, projected)
                        if 0 <= px < top_width and 0 <= py < top_height:
                            trail = self.trails.setdefault(track_id, deque(maxlen=30))
                            trail.append((px, py))
                            if len(trail) > 1:
                                cv2.polylines(
                                    topview,
                                    [np.asarray(trail, np.int32)],
                                    False,
                                    (46, 164, 255),
                                    2,
                                )
                            cv2.circle(topview, (px, py), 13, (52, 211, 153), -1)
                            cv2.circle(topview, (px, py), 13, (255, 255, 255), 2)
                            cv2.putText(
                                topview,
                                str(track_id),
                                (px - 8, py + 5),
                                cv2.FONT_HERSHEY_SIMPLEX,
                                0.45,
                                (8, 20, 30),
                                2,
                            )

                for track_id in list(self.trails):
                    if track_id not in active_ids:
                        del self.trails[track_id]

                if homography is None and not self.depth_sensor["active"]:
                    cv2.putText(
                        topview,
                        "Select four floor points to calibrate",
                        (35, top_height // 2),
                        cv2.FONT_HERSHEY_SIMPLEX,
                        0.7,
                        (120, 150, 180),
                        2,
                    )
                else:
                    width_m = float(config["space_width_m"])
                    height_m = float(config["space_height_m"])
                    cv2.putText(
                        topview,
                        f"{width_m:.1f} m x {height_m:.1f} m",
                        (18, 30),
                        cv2.FONT_HERSHEY_SIMPLEX,
                        0.65,
                        (255, 255, 255),
                        2,
                    )

                points = config.get("source_points", []) if config.get("calibration_frame_size")==[frame_width,frame_height] else []
                if points:
                    polygon = np.asarray(points, np.int32)
                    cv2.polylines(frame, [polygon], len(points) == 4, (46, 164, 255), 3)
                    for index, point in enumerate(polygon):
                        cv2.circle(frame, tuple(point), 8, (71, 118, 230), -1)
                        cv2.putText(
                            frame,
                            str(index + 1),
                            (int(point[0]) + 10, int(point[1]) - 8),
                            cv2.FONT_HERSHEY_SIMPLEX,
                            0.6,
                            (255, 255, 255),
                            2,
                        )

                frame_counter += 1
                elapsed = time.perf_counter() - fps_started
                if elapsed >= 1:
                    measured_fps = frame_counter / elapsed
                    frame_counter = 0
                    fps_started = time.perf_counter()
                else:
                    measured_fps = self.fps

                source_jpeg = self._encode(frame)
                topview_jpeg = self._encode(topview)
                with self.lock:
                    if revision != self.config_revision:continue
                    self.source_jpeg = source_jpeg
                    self.topview_jpeg = topview_jpeg
                    self.frame_size = [frame_width, frame_height]
                    self.people_count = detections
                    self.fps = measured_fps
                    self.last_frame_at = utc_now_iso()
                    self.last_frame_monotonic = time.monotonic()
            except Exception as error:
                with self.lock:
                    self.last_error = str(error)
                self.restart_capture()
                time.sleep(2)




if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1", choices=["127.0.0.1"])
    parser.add_argument("--port", type=int, default=int(os.environ.get("LOCAL_VISION_PORT","8765")))
    parser.add_argument("--enable-capture", action="store_true", help="Explicitly authorize opening the operator-specified camera")
    parser.add_argument("--source", default=os.environ.get("LOCAL_VISION_SOURCE"), help="Operator-defined local video input")
    args = parser.parse_args()
    token=os.environ.get("LOCAL_VISION_TOKEN","")
    import re
    if not re.fullmatch(r"[A-Za-z0-9_-]{32,256}",token):parser.error("LOCAL_VISION_TOKEN (32–256 safe characters) is required")
    if args.enable_capture and (not args.source or not str(args.source).strip()):parser.error("--enable-capture requires explicit --source or LOCAL_VISION_SOURCE")
    if RUNTIME_CONFIG == CONFIG_PATH.resolve():parser.error("Use a separate runtime configuration file")
    engine=SpatialEngine(args.source,args.enable_capture)
    server=serve(engine,token,args.host,args.port)
    engine.start()
    print(f"Spatial 2D service listening on http://127.0.0.1:{args.port}; capture {'enabled' if args.enable_capture else 'disabled'}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        engine.stop_event.set()
        server.server_close()
