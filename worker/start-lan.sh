#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
export WORKER_HOST="${WORKER_HOST:-0.0.0.0}"
export WORKER_PORT="${WORKER_PORT:-8765}"
export OT_LOW_MEM="${OT_LOW_MEM:-1}"

if command -v termux-wake-lock >/dev/null 2>&1; then
  termux-wake-lock || true
  echo "[Termux] 已尝试申请 WakeLock，防止锁屏后推理降频/断连"
fi

exec python3 server.py
