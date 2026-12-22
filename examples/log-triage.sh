#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
export CONTEXT_COMPACTOR_DIR="$(mktemp -d)"
export CONTEXT_COMPACTOR_SESSION=checkout
log="$CONTEXT_COMPACTOR_DIR/checkout.log"

{
  awk 'BEGIN { for (i=1; i<=5000; i++) print "09:41:59 INFO health status=200 probe=p" i }'
  printf '%s\n' \
    '09:42:00 INFO trace=ck781 checkout POST /orders' \
    '09:42:01 WARN trace=ck781 inventory retry=1 reason=timeout' \
    '09:42:02 ERROR trace=ck782 payments card_declined status=402' \
    '09:42:03 WARN trace=ck781 inventory retry=2 reason=timeout' \
    '09:42:05 ERROR trace=ck781 checkout status=504 elapsed_ms=5000'
  awk 'BEGIN { for (i=5001; i<=10000; i++) print "09:42:06 INFO health status=200 probe=p" i }'
} > "$log"

cli="$root/cli.mjs"
result=$(node "$cli" compact --query 504 --bytes 256 --json < "$log")
id=$(printf '%s' "$result" | node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).source')
printf 'Store: %s\nSession: %s\n' "$CONTEXT_COMPACTOR_DIR" "$CONTEXT_COMPACTOR_SESSION"
printf 'Input: %d lines, %d bytes\n' "$(wc -l < "$log")" "$(wc -c < "$log")"
printf 'First preview: %d bytes\n%s\n' "$(printf '%s\n' "$result" | wc -c)" "$result"
printf 'Follow the trace with:\nCONTEXT_COMPACTOR_DIR=%q node %q search %s --session checkout --query ck781 --bytes 512 --json\n' "$CONTEXT_COMPACTOR_DIR" "$cli" "$id"
