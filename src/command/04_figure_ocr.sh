#!/usr/bin/env bash
# 启动本地图文字 OCR 服务（RapidOCR ONNX CPU），供扩展「复原中文图」精确框
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p log
LOG="log/figure_ocr_$(date +%Y%m%d_%H%M%S).log"
python -c "import rapidocr_onnxruntime" 2>/dev/null || pip install rapidocr-onnxruntime 2>&1 | tee -a "$LOG"
nohup python scripts/figure_ocr_service.py --port 8766 >> "$LOG" 2>&1 &
echo "pid: $!  log: $LOG"
sleep 2
curl -s -o /dev/null -w "health: %{http_code}\n" -X OPTIONS http://127.0.0.1:8766/ocr || true
