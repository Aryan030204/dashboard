#!/bin/bash
# Refuses a build on a host that is short of disk. Memory and swap are printed for the deploy log but never stop a
# deploy.
#
# The default is not a proven safe value. Override it (for one deploy or permanently) in ~/.datum-deploy.env on the
# server, for example:
#   MIN_FREE_DISK_GB=8
set -euo pipefail

MIN_FREE_DISK_GB="${MIN_FREE_DISK_GB:-10}"
MEMINFO_FILE="${MEMINFO_FILE:-/proc/meminfo}"
DISK_PATH="${DISK_PATH:-/var/lib/docker}"
[ -d "$DISK_PATH" ] || DISK_PATH="."

meminfo() { awk -v key="$1:" '$1 == key { print $2; found = 1 } END { if (!found) exit 1 }' "$MEMINFO_FILE"; }

available_mb=$(( $(meminfo MemAvailable || echo 0) / 1024 ))
swap_total=$(meminfo SwapTotal || echo 0)
swap_free=$(meminfo SwapFree || echo 0)
swap_used_pct=0
if [ "$swap_total" -gt 0 ]; then swap_used_pct=$(( (swap_total - swap_free) * 100 / swap_total )); fi
disk_free_gb=$(( $(df -Pk "$DISK_PATH" | awk 'NR == 2 { print $4 }') / 1024 / 1024 ))

echo "[build-resources] available memory ${available_mb} MB, swap used ${swap_used_pct}% (not checked), free disk ${disk_free_gb} GB (min ${MIN_FREE_DISK_GB})"

if [ "$disk_free_gb" -lt "$MIN_FREE_DISK_GB" ]; then
  echo "[build-resources] REFUSED: not enough free disk" >&2
  echo "[build-resources] Nothing was stopped. Free disk space (or override the threshold in ~/.datum-deploy.env) and deploy again." >&2
  exit 1
fi
