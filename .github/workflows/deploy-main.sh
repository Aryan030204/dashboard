#!/bin/bash
# Production deploy. Images are built while the current containers keep serving, one service at a time; they are only
# stopped once every image has built. A refused resource check or a failed build leaves production untouched.
#
# FIRST DEPLOY WITH CACHED BUILDS (and any deploy after a long gap or a base image change) is a CONTROLLED DEPLOYMENT:
#   - run it in a quiet period;
#   - watch `free -h`, `swapon --show`, `docker stats` and `docker system df` on the server throughout;
#   - do not assume the cache makes it cheap: it may build everything from scratch;
#   - if the host becomes critically short of memory, abort. The build is also killed automatically below
#     CRITICAL_AVAILABLE_MEM_MB. Aborting during the build leaves the running containers alone.
#
# Nothing is pruned here: clean up old images and build cache by hand when the disk check refuses.
#
# Optional settings are read from ~/.datum-deploy.env on the server:
#   MIN_AVAILABLE_MEM_MB, MAX_SWAP_USED_PCT, MIN_FREE_DISK_GB, CRITICAL_AVAILABLE_MEM_MB
#   FORCE_CLEAN_BUILD=1   build without the cache (also how system packages get refreshed); remove it afterwards
set -e

echo "---- DEPLOY STARTED ----"

cd /home/ubuntu/dashboard-main/dashboard

echo "Pulling latest main branch..."
GIT_SSH_COMMAND='ssh -i /home/ubuntu/.ssh/deploy_key -o IdentitiesOnly=yes' git fetch origin
GIT_SSH_COMMAND='ssh -i /home/ubuntu/.ssh/deploy_key -o IdentitiesOnly=yes' git reset --hard origin/main

if [ -f "$HOME/.datum-deploy.env" ]; then
  echo "Reading deploy settings from ~/.datum-deploy.env"
  set -a
  . "$HOME/.datum-deploy.env"
  set +a
fi

echo "Checking host resources..."
bash .github/workflows/check-build-resources.sh

BUILD_FLAGS=""
if [ "${FORCE_CLEAN_BUILD:-0}" = "1" ]; then
  echo "FORCE_CLEAN_BUILD=1: building without the cache"
  BUILD_FLAGS="--no-cache"
fi

echo "Building images (current containers keep running)..."
BUILD_SEQUENTIAL=1 PRE_BUILD_CHECK=.github/workflows/check-build-resources.sh \
  node scripts/compose-stack.js -p "dashboard-prod" build $BUILD_FLAGS

echo "Stopping containers..."
node scripts/compose-stack.js -p "dashboard-prod" down --remove-orphans

echo "Starting containers..."
node scripts/compose-stack.js -p "dashboard-prod" up -d

echo "---- DEPLOY COMPLETE ----"
