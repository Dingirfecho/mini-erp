#!/usr/bin/env bash
# Sube motor.js e index.html a n8n (tabla mini_erp_codigo) por el webhook del instalador.
# Uso: MINI_ERP_CLAVE=... [N8N_URL=https://tu-instancia.app.n8n.cloud] scripts/instalar.sh
set -euo pipefail
cd "$(dirname "$0")/.."
N8N_URL="${N8N_URL:-https://fedeandino.app.n8n.cloud}"
: "${MINI_ERP_CLAVE:?Falta MINI_ERP_CLAVE}"
VERSION="$(git rev-parse --short HEAD 2>/dev/null || echo local) $(date -u +%FT%TZ)"
for par in "motor.js:n8n/codigo/motor.js" "index.html:app/index.html"; do
  archivo="${par%%:*}"; ruta="${par#*:}"
  tmp="$(mktemp)"
  node -e 'const fs=require("fs");const [a,r,c,v]=process.argv.slice(1);process.stdout.write(JSON.stringify({clave:c,archivo:a,contenido:fs.readFileSync(r,"utf8"),version:v}))' "$archivo" "$ruta" "$MINI_ERP_CLAVE" "$VERSION" > "$tmp"
  echo "$archivo ($(wc -c < "$ruta") bytes): $(curl -sS -X POST "$N8N_URL/webhook/mini-erp-instalar" -H 'Content-Type: application/json' --data-binary @"$tmp")"
  rm -f "$tmp"
done
