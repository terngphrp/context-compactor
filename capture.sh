#!/usr/bin/env bash
# Keep a failed producer visible even when indexing succeeds.
route=compact
if [[ ${1:-} == --auto ]]; then route=auto; shift; fi
if (( $# < 2 )); then
  echo 'Usage: capture.sh [--auto] QUERY COMMAND [ARG ...]' >&2
  exit 2
fi
query=$1
shift
cli="$(cd "$(dirname "$0")" && pwd)/cli.mjs" || exit 1
"$@" 2>&1 | node "$cli" "$route" --json --query="$query" --bytes 2048
codes=("${PIPESTATUS[@]}")
printf 'producer=%d compact=%d\n' "${codes[0]}" "${codes[1]}" >&2
if (( codes[1] != 0 )); then exit "${codes[1]}"; fi
exit "${codes[0]}"
