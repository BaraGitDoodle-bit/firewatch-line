#!/usr/bin/env bash
# Smoke test dashboard lewat HTTP: login, form permit, dashboard, detail, laporan, header keamanan.
set -uo pipefail
cd "$(dirname "$0")/.."
export XDG_CONFIG_HOME="${XDG_CONFIG_HOME:-$PWD/.wrangler-home}"
mkdir -p "$XDG_CONFIG_HOME"
[ -f .dev.vars ] || cp .dev.vars.example .dev.vars
TOKEN=$(grep '^ADMIN_TOKEN=' .dev.vars | cut -d= -f2-)
PORT="${PORT:-8788}"; B="http://127.0.0.1:${PORT}"; J="$(mktemp)"; H="$(mktemp)"

pnpm exec wrangler d1 migrations apply DB --local >/dev/null
pnpm exec wrangler dev --port "$PORT" --ip 127.0.0.1 >"$XDG_CONFIG_HOME/ui.log" 2>&1 &
P=$!; trap 'kill $P 2>/dev/null; rm -f "$J" "$H"' EXIT
for _ in $(seq 1 60); do curl -fs "$B/health" >/dev/null 2>&1 && break; sleep 1; done

echo "login salah  : $(curl -s -o /dev/null -w '%{http_code}' -X POST -d token=nope "$B/login")"
echo "login benar  : $(curl -s -c "$J" -o /dev/null -w '%{http_code} -> %{redirect_url}' -X POST -d "token=$TOKEN" "$B/login")"
echo "cookie       : $(grep -c fw_admin "$J") (HttpOnly: $(grep -c '#HttpOnly_' "$J"))"
NOW=$(TZ=Asia/Jakarta date +%Y-%m-%dT%H:%M)
F=(-d workType=Gerinda -d watcherName=Budi -d supervisorName=Andi --data-urlencode supervisorPhone=+6281200000002 -d "workEndAt=$NOW" -d watchMinutes=6 -d intervalMinutes=2)
echo "form invalid : $(curl -s -b "$J" -X POST "$B/permits" -d location=Gudang -d watcherPhone=0812 "${F[@]}" | grep -o '<li>[^<]*</li>' | tr '\n' ' ')"
LOC=$(curl -s -b "$J" -o /dev/null -w '%{redirect_url}' -X POST "$B/permits" --data-urlencode "location=Gudang B & <C>" --data-urlencode watcherPhone=+6281200000001 -d consent=on "${F[@]}")
echo "form valid   : redirect $LOC"
echo "--- dashboard"; curl -s -b "$J" "$B/" | grep -oE '<strong>[^<]*</strong>|Berikutnya: [0-9.]+|http-equiv="refresh"' | head -5
echo "--- detail";    curl -s -b "$J" -D "$H" "$LOC" | grep -oE 'Check sekarang|Laporan|Batalkan permit|Check berikutnya: [^<]*|[0-9]+ check' | sort -u
grep -iE '^(content-security-policy|x-frame-options|referrer-policy):' "$H"
curl -s -b "$J" -o /dev/null -X POST "$LOC/check-now"; sleep 1
echo "--- detail setelah check-now"; curl -s -b "$J" "$LOC" | grep -oE '#1 *|Menelepon' | sort -u
echo "--- laporan";   curl -s -b "$J" "$LOC/report" | grep -oE 'Laporan Fire Watch|Ringkasan: [^<]*|PERMIT_CREATED|CALL_INITIATED' | sort -u
echo "css          : $(curl -s -o /dev/null -w '%{http_code} %{content_type}' "$B/assets/app.css")"
echo "post tanpa login: $(curl -s -o /dev/null -w '%{http_code} -> %{redirect_url}' -X POST "$LOC/cancel")"
echo "origin asing : $(curl -s -b "$J" -o /dev/null -w '%{http_code}' -H 'Origin: https://evil.example' -X POST "$LOC/cancel")"
echo "server error : $(grep -ciE '✘|unhandled' "$XDG_CONFIG_HOME/ui.log")"
