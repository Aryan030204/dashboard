#!/bin/bash
# Refuses a build on a host that is already short of memory, swap or disk. The build runs while production is serving,
# and compose memory limits do not apply to builds.
#
# The defaults are NOT proven safe values: they come from one snapshot of the production host and lean towards
# refusing. Override them (for one deploy or permanently) in ~/.datum-deploy.env on the server, for example:
#   MIN_AVAILABLE_MEM_MB=900
set -euo pipefail

MIN_AVAILABLE_MEM_MB="${MIN_AVAILABLE_MEM_MB:-1200}"
MAX_SWAP_USED_PCT="${MAX_SWAP_USED_PCT:-50}"
MIN_FREE_DISK_GB="${MIN_FREE_DISK_GB:-10}"
MEMINFO_FILE="${MEMINFO_FILE:-/proc/meminfo}"
DISK_PATH="${DISK_PATH:-/var/lib/docker}"
[ -d "$DISK_PATH" ] || DISK_PATH="."

meminfo() { awk -v key="$1:" '$1 == key { print $2; found = 1 } END { if (!found) exit 1 }' "$MEMINFO_FILE"; }

available_mb=$(( $(meminfo MemAvailable) / 1024 ))
swap_total=$(meminfo SwapTotal)
swap_free=$(meminfo SwapFree)
swap_used_pct=0
if [ "$swap_total" -gt 0 ]; then swap_used_pct=$(( (swap_total - swap_free) * 100 / swap_total )); fi
disk_free_gb=$(( $(df -Pk "$DISK_PATH" | awk 'NR == 2 { print $4 }') / 1024 / 1024 ))

echo "[build-resources] available memory ${available_mb} MB (min ${MIN_AVAILABLE_MEM_MB}), swap used ${swap_used_pct}% (max ${MAX_SWAP_USED_PCT}), free disk ${disk_free_gb} GB (min ${MIN_FREE_DISK_GB})"

problems=0
if [ "$available_mb" -lt "$MIN_AVAILABLE_MEM_MB" ]; then echo "[build-resources] REFUSED: not enough available memory" >&2; problems=1; fi
if [ "$swap_used_pct" -gt "$MAX_SWAP_USED_PCT" ]; then echo "[build-resources] REFUSED: the host is already swapping heavily" >&2; problems=1; fi
if [ "$disk_free_gb" -lt "$MIN_FREE_DISK_GB" ]; then echo "[build-resources] REFUSED: not enough free disk" >&2; problems=1; fi
if [ "$problems" -ne 0 ]; then
  echo "[build-resources] Nothing was stopped. Free resources (or override a threshold in ~/.datum-deploy.env) and deploy again." >&2
  exit 1
fi
