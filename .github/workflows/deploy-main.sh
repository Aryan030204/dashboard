#!/bin/bash
# Production deploy. Images are built while the current containers keep serving, one service at a time; they are only
# stopped once every image has built. A refused disk check or a failed build leaves production untouched.
#
# ONLY WHAT CHANGED: the commit of the last successful deploy is kept in ~/.datum-deployed-sha. Only the services whose
# folders changed since then are rebuilt and recreated (scripts/changed-services.js); every other container keeps
# running. A change to a compose file or to the deploy tooling, a missing or unknown last commit, FULL_DEPLOY=1 or
# FORCE_CLEAN_BUILD=1 mean the full deploy (everything rebuilt, stopped and started). Frontend / docs-only pushes
# restart nothing. Edits to the .env files on the server are not in git and are not seen: deploy with FULL_DEPLOY=1
# (or restart the service by hand) after changing them.
#
# FIRST DEPLOY WITH CACHED BUILDS (and any deploy after a long gap or a base image change) is a CONTROLLED DEPLOYMENT:
#   - run it in a quiet period;
#   - watch `free -h`, `swapon --show`, `docker stats` and `docker system df` on the server throughout;
#   - do not assume the cache makes it cheap: it may build everything from scratch;
#   - nothing checks memory: if the host becomes critically short of it, abort by hand. Aborting during the build
#     leaves the running containers alone.
#
# Nothing is pruned here: clean up old images and build cache by hand when the disk check refuses.
#
# Optional settings are read from ~/.datum-deploy.env on the server:
#   MIN_FREE_DISK_GB
#   FORCE_CLEAN_BUILD=1   build without the cache (also how system packages get refreshed); remove it afterwards
#   FULL_DEPLOY=1         rebuild and restart every service, as before; remove it afterwards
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

DEPLOYED_SHA_FILE="$HOME/.datum-deployed-sha"
HEAD_SHA=$(git rev-parse HEAD)
LAST_SHA=$(cat "$DEPLOYED_SHA_FILE" 2>/dev/null || true)

if [ "${FULL_DEPLOY:-0}" = "1" ] || [ "${FORCE_CLEAN_BUILD:-0}" = "1" ]; then
  PLAN="ALL"
else
  PLAN=$(node scripts/changed-services.js "$LAST_SHA" "$HEAD_SHA")
fi
echo "Deploy plan (last deployed ${LAST_SHA:-none} -> $HEAD_SHA): $PLAN"

if [ "$PLAN" = "NONE" ]; then
  echo "No backend service changed: nothing to rebuild or restart."
  echo "$HEAD_SHA" > "$DEPLOYED_SHA_FILE"
  echo "---- DEPLOY COMPLETE (nothing to do) ----"
  exit 0
fi

echo "Checking host resources..."
bash .github/workflows/check-build-resources.sh

BUILD_FLAGS=""
if [ "${FORCE_CLEAN_BUILD:-0}" = "1" ]; then
  echo "FORCE_CLEAN_BUILD=1: building without the cache"
  BUILD_FLAGS="--no-cache"
fi

if [ "$PLAN" = "ALL" ]; then
  echo "Building images (current containers keep running)..."
  BUILD_SEQUENTIAL=1 PRE_BUILD_CHECK=.github/workflows/check-build-resources.sh \
    node scripts/compose-stack.js -p "dashboard-prod" build $BUILD_FLAGS

  echo "Stopping containers..."
  node scripts/compose-stack.js -p "dashboard-prod" down --remove-orphans

  echo "Starting containers..."
  node scripts/compose-stack.js -p "dashboard-prod" up -d
else
  # PLAN is a space-separated list of compose service names, deliberately unquoted below.
  echo "Building only: $PLAN (every container keeps running)..."
  BUILD_SEQUENTIAL=1 PRE_BUILD_CHECK=.github/workflows/check-build-resources.sh \
    node scripts/compose-stack.js -p "dashboard-prod" build $BUILD_FLAGS $PLAN

  echo "Recreating only: $PLAN"
  # --no-deps: the services they depend on are not touched.
  node scripts/compose-stack.js -p "dashboard-prod" up -d --no-deps $PLAN

  # The gateway resolves most backends once, when nginx starts, and a recreated container can come back on another IP.
  # A reload makes it resolve them again without dropping connections. (Not needed when the gateway itself was recreated.)
  case " $PLAN " in
    *" api-gateway "*) ;;
    *)
      echo "Reloading the gateway so it picks up the new container addresses..."
      docker exec api-gateway-main openresty -s reload \
        || echo "WARNING: gateway reload failed; restart api-gateway by hand if requests return 502"
      ;;
  esac
fi

echo "$HEAD_SHA" > "$DEPLOYED_SHA_FILE"
echo "---- DEPLOY COMPLETE ----"
