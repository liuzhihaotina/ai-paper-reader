#!/usr/bin/env bash
# 单元测试（31 个，纯 Node，不需要浏览器）
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p log
LOG="log/test_$(date +%Y%m%d_%H%M%S).log"
node --test "tests/**/*.test.js" 2>&1 | tee "$LOG"
echo "log: $LOG"
