#!/usr/bin/env bash
# Smoke test lokal: `wrangler dev` (TELEPHONY_MODE=sim) + simulator Twilio untuk semua skenario §12.4.
# Pemakaian: bash scripts/smoke-local.sh            # semua skenario
#            bash scripts/smoke-local.sh hazard     # skenario tertentu
# Keluar dengan kode ≠ 0 kalau ada skenario gagal.
set -uo pipefail
cd "$(dirname "$0")/.."
export XDG_CONFIG_HOME="${XDG_CONFIG_HOME:-$PWD/.wrangler-home}"
mkdir -p "$XDG_CONFIG_HOME"
[ -f .dev.vars ] || cp .dev.vars.example .dev.vars

PORT="${PORT:-8787}"
BASE="http://127.0.0.1:${PORT}"
DEV_PID=""

start_dev() { # $@ = argumen tambahan wrangler dev
  stop_dev
  pnpm exec wrangler dev --port "$PORT" --ip 127.0.0.1 "$@" >"$XDG_CONFIG_HOME/dev.log" 2>&1 &
  DEV_PID=$!
  for _ in $(seq 1 60); do curl -fs "$BASE/health" >/dev/null 2>&1 && return 0; sleep 1; done
  echo "dev server tidak jalan"; tail -30 "$XDG_CONFIG_HOME/dev.log"; exit 1
}
stop_dev() { [ -n "$DEV_PID" ] && { kill "$DEV_PID" 2>/dev/null; wait "$DEV_PID" 2>/dev/null; DEV_PID=""; sleep 1; }; return 0; }
trap stop_dev EXIT

pnpm exec wrangler d1 migrations apply DB --local >/dev/null

SCENARIOS=("$@")
[ ${#SCENARIOS[@]} -eq 0 ] && SCENARIOS=(safe dtmf hazard darurat9 unclear noanswer silence llmfail saytest)

FAILED=()
MODE=""
for s in "${SCENARIOS[@]}"; do
  want="normal"; [ "$s" = "llmfail" ] && want="llmfail"; [ "$s" = "saytest" ] && want="saytest"
  if [ "$MODE" != "$want" ]; then
    case "$want" in
      llmfail) start_dev --var LLM_MODE:fail ;;
      saytest) start_dev --var VOICE_MODE:say-test ;;
      *) start_dev ;;
    esac
    MODE="$want"
  fi
  echo "================ skenario: $s ($(curl -fs "$BASE/health")) ================"
  node test/sim/relay-simulator.ts "$s" "$BASE" || FAILED+=("$s")
done

echo
if [ ${#FAILED[@]} -eq 0 ]; then echo "SMOKE: semua ${#SCENARIOS[@]} skenario LULUS"; else echo "SMOKE: GAGAL: ${FAILED[*]}"; exit 1; fi
