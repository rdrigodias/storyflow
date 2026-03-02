#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

usage() {
  cat <<'EOF'
Uso:
  ./scripts/stack-mode.sh <inline|bullmq|status> [--build]

Modos:
  inline   -> API em JOB_QUEUE_MODE=inline (sem worker).
  bullmq   -> API + worker em JOB_QUEUE_MODE=bullmq.
  status   -> Mostra estado atual do compose + /health.

Opções:
  --build  -> força rebuild das imagens antes de subir os serviços.
EOF
}

wait_for_queue_mode() {
  local expected="$1"
  local retries="${2:-40}"
  local attempt body

  for ((attempt = 1; attempt <= retries; attempt += 1)); do
    body="$(curl -fsS http://127.0.0.1:3001/health 2>/dev/null || true)"
    if [[ "$body" == *"\"queueMode\":\"$expected\""* ]]; then
      echo "queueMode confirmado: $expected"
      return 0
    fi
    sleep 1
  done

  echo "Aviso: nao foi possivel confirmar queueMode=$expected via /health." >&2
  return 1
}

MODE="${1:-}"
if [[ -z "$MODE" ]]; then
  usage
  exit 1
fi
shift || true

BUILD_ARGS=()
while (($#)); do
  case "$1" in
    --build)
      BUILD_ARGS+=(--build)
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Opcao invalida: $1" >&2
      usage
      exit 1
      ;;
  esac
  shift
done

case "$MODE" in
  inline)
    echo "Alternando stack para INLINE (sem worker)..."
    docker compose -f docker-compose.yml -f docker-compose.inline.yml up -d "${BUILD_ARGS[@]}" postgres redis backend
    docker compose stop worker >/dev/null 2>&1 || true
    docker compose rm -f worker >/dev/null 2>&1 || true
    wait_for_queue_mode inline || true
    docker compose ps
    ;;
  bullmq)
    echo "Alternando stack para BULLMQ (com worker)..."
    docker compose up -d "${BUILD_ARGS[@]}" postgres redis backend worker
    wait_for_queue_mode bullmq || true
    docker compose ps
    ;;
  status)
    docker compose ps
    curl -fsS http://127.0.0.1:3001/health || true
    echo
    ;;
  *)
    echo "Modo invalido: $MODE" >&2
    usage
    exit 1
    ;;
esac
