#!/usr/bin/env bash
# 安装开发依赖（仅测试/E2E 需要；扩展本身零构建）
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p log
LOG="log/install_$(date +%Y%m%d_%H%M%S).log"
npm install --omit=optional --no-fund --no-audit 2>&1 | tee "$LOG"
echo "log: $LOG"
