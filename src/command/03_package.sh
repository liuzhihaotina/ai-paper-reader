#!/usr/bin/env bash
# 打包成可上传/分发的 zip（不含测试、参考仓库、日志、开发依赖）
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p log dist
LOG="log/package_$(date +%Y%m%d_%H%M%S).log"
VERSION=$(node -p "JSON.parse(require('fs').readFileSync('package.json','utf8')).version")
OUT="dist/ai-paper-reader-${VERSION}.zip"
rm -f "$OUT"
zip -r -q "$OUT" manifest.json src vendor README.md LICENSE THIRD_PARTY.md -x "*/__pycache__/*" 2>&1 | tee "$LOG"
echo "package: $OUT ($(du -h "$OUT" | cut -f1))"
