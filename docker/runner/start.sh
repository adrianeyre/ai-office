#!/bin/sh
# Makes this Linux machine a Runner for AI Office, or updates one
# (docs/processes/adding-a-runner.md):
#
#   docker/runner/start.sh https://ai-office.example.com THE-CODE
#
# The code comes from General Settings, Runners, and is needed only the
# first time. Needs Docker with compose, and nothing else.
set -eu

if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  echo "Usage: $0 <AI Office's address> [<code>]" >&2
  exit 2
fi
if [ "$(uname -s)" != Linux ]; then
  echo "Only a Linux machine can be a Runner: a Mac's sandboxes need a virtual machine each, which is not built yet (ADR 0038)." >&2
  exit 1
fi

here=$(cd "$(dirname "$0")" && pwd)
AI_OFFICE_URL=$1
RUNNER_CODE=${2:-}
DOCKER_GID=${DOCKER_GID:-$(stat -c %g /var/run/docker.sock)}
export AI_OFFICE_URL RUNNER_CODE DOCKER_GID

# The sandbox images, for the Runner's user (UID and GID 1000), under the
# names AI Office asks for (packages/orchestrator/src/sandbox/images.ts).
for tool in claude codex opencode; do
  image=$(sed -n "s|.*\"\(ai-office/sandbox-$tool:[^\"]*\)\".*|\1|p" \
    "$here/../../packages/orchestrator/src/sandbox/images.ts")
  docker build --tag "$image" \
    --build-arg AGENT_UID=1000 --build-arg AGENT_GID=1000 \
    "$here/../sandbox-$tool"
done

docker compose --file "$here/compose.yml" up --detach --build
docker compose --file "$here/compose.yml" logs --no-log-prefix --tail 5 runner
