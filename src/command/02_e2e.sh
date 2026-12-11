#!/usr/bin/env bash
# 端到端：Chrome for Testing 加载扩展 + 本地假模型
# 首次运行会下载 Chrome for Testing（约 206MB，品牌 Chrome 137+ 不再支持 --load-extension）
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p log tests/.cache
LOG="log/e2e_$(date +%Y%m%d_%H%M%S).log"

CHROME_DIR="tests/.cache/cft/chrome-win64"
if [ ! -x "$CHROME_DIR/chrome.exe" ]; then
  echo "下载 Chrome for Testing 158.0.8127.108 ..."
  curl -L --retry 3 --retry-delay 2 -m 900 \
    -o tests/.cache/chrome-win64.zip \
    "https://storage.googleapis.com/chrome-for-testing-public/158.0.8127.108/win64/chrome-win64.zip"
  unzip -q -o tests/.cache/chrome-win64.zip -d tests/.cache/cft
fi

node tests/fixtures/make-paper.mjs
node tests/e2e/run-e2e.mjs 2>&1 | tee "$LOG"
echo "log: $LOG"
