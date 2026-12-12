#!/usr/bin/env python3
"""本地图文字 OCR 服务：RapidOCR(ONNX, CPU) 给精确像素文字框，供扩展抹字回填。

启动: python scripts/figure_ocr_service.py [--port 8766]
依赖: pip install rapidocr-onnxruntime
接口: POST /ocr {"image": "<base64>"} -> {"regions":[{"box":[x1,y1,x2,y2],"text":"..."}]}
"""
import argparse
import base64
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from rapidocr_onnxruntime import RapidOCR

ENGINE = RapidOCR()


class Handler(BaseHTTPRequestHandler):
    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
        self.send_header("Access-Control-Allow-Private-Network", "true")

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_POST(self):
        if self.path != "/ocr":
            self.send_response(404)
            self._cors()
            self.end_headers()
            return
        length = int(self.headers.get("Content-Length", 0))
        body = json.loads(self.rfile.read(length) or b"{}")
        raw = base64.b64decode(body.get("image", ""))
        result, _ = ENGINE(raw)
        regions = []
        for box, text, score in result or []:
            xs = [p[0] for p in box]
            ys = [p[1] for p in box]
            regions.append({
                "box": [min(xs), min(ys), max(xs), max(ys)],
                "text": text,
                "score": round(float(score), 3),
            })
        payload = json.dumps({"regions": regions}).encode()
        self.send_response(200)
        self._cors()
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8766)
    args = parser.parse_args()
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print(f"figure-ocr listening on 127.0.0.1:{args.port}")
    server.serve_forever()
