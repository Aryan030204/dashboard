#!/bin/bash
# Staging deploy — targets /home/ubuntu/datum-deploy/dashboard on the EC2 host.
#
# Nothing is built on the host. deploy-ec2-staging.yml builds every staging image on GitHub Actions and pushes it to
# GHCR; this script only logs in, pulls those images and (re)starts the stack under project name "dashboard-staging"
# with docker-compose.staging*.override.yml layered on top, so it never collides with the production stack.
#
# Inputs (exported by the workflow over SSH; the defaults make a manual run on the host work too):
#   DEPLOY_SHA            commit to check out; defaults to origin/staging
#   STAGING_IMAGE_PREFIX  e.g. ghcr.io/aryan030204/dashboard (image = <prefix>-<service>:<tag>)
#   STAGING_IMAGE_TAG     image tag to run; defaults to "staging" (the latest staging build)
#   GHCR_USER/GHCR_TOKEN  registry login; falls back to GIT_PERSONAL_TOKEN from .env (needs read:packages)
set -euo pipefail

echo "---- STAGING DEPLOY STARTED ----"

cd /home/ubuntu/datum-deploy/dashboard

echo "Checking out ${DEPLOY_SHA:-origin/staging}..."
GIT_SSH_COMMAND='ssh -i /home/ubuntu/.ssh/deploy_key -o IdentitiesOnly=yes' git fetch origin
git reset --hard "${DEPLOY_SHA:-origin/staging}"

export COMPOSE_ENV_SUFFIX=staging
export STAGING_IMAGE_PREFIX="${STAGING_IMAGE_PREFIX:-ghcr.io/aryan030204/dashboard}"
export STAGING_IMAGE_TAG="${STAGING_IMAGE_TAG:-staging}"
# Must match the build matrix in deploy-ec2-staging.yml. Left out on purpose: kafka-service / kafka-init (the host
# already runs production's broker) and the weekly-reports / ndd-sla services and workers (they would compete with
# production for the same jobs, and staging has no env files for them).
export STACK_SERVICES="${STACK_SERVICES:-api-gateway,auth-service,tenant-router,alerts-service,merchant-requests-service,daily-insights-service,analytics-service,sessions-service}"

compose() { node scripts/compose-stack.js -p "dashboard-staging" "$@"; }

echo "Logging in to ghcr.io..."
REGISTRY_TOKEN="${GHCR_TOKEN:-}"
REGISTRY_USER="${GHCR_USER:-datum-deploy}"
if [ -z "$REGISTRY_TOKEN" ] && [ -f .env ]; then
  REGISTRY_TOKEN="$(grep -E '^GIT_PERSONAL_TOKEN=' .env | tail -n1 | cut -d= -f2- | tr -d "\"'" || true)"
fi
if [ -z "$REGISTRY_TOKEN" ]; then
  echo "No registry token (GHCR_TOKEN or GIT_PERSONAL_TOKEN in .env)" >&2
  exit 1
fi
echo "$REGISTRY_TOKEN" | docker login ghcr.io -u "$REGISTRY_USER" --password-stdin

echo "Pulling images ${STAGING_IMAGE_PREFIX}-*:${STAGING_IMAGE_TAG}..."
compose pull

echo "Starting containers..."
compose up -d --no-build --remove-orphans

docker logout ghcr.io >/dev/null 2>&1 || true

echo "Removing older staging images..."
docker images --format '{{.Repository}}:{{.Tag}}' \
  | grep -F "${STAGING_IMAGE_PREFIX}-" \
  | grep -v -E ":(${STAGING_IMAGE_TAG}|staging)$" \
  | xargs -r docker rmi >/dev/null 2>&1 || true
docker image prune -f

echo "---- STAGING DEPLOY COMPLETE ----"
