#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

all_profiles=(--profile naive --profile keys --profile manual --profile restate --profile runner)

run() {
  # One example at a time: the first three share the same queue and table.
  docker compose --progress quiet "${all_profiles[@]}" down --volumes --remove-orphans
  docker compose --profile "$1" up --detach --build --quiet-pull
  docker compose --profile "$1" --profile runner run --rm runner "$1" || {
    echo "The run failed. State of the containers, and what the infrastructure logged:"
    docker compose "${all_profiles[@]}" ps --all
    docker compose "${all_profiles[@]}" logs --tail 20 postgres redis restate
    return 1
  }
}

# Lines of code, without blank lines and comments.
loc() { cat "$@" | grep -cvE '^[[:space:]]*(//|--|/\*|\*|$)'; }

loc_table() {
  echo "Lines of code per example"
  echo "  1-naive    $(loc 1-naive/*)    + shared queue consumer $(loc shared/queue.ts), Redis, Postgres"
  echo "  1b-keys    $(loc 1b-naive-with-keys/*)    + shared queue consumer $(loc shared/queue.ts), Redis, Postgres"
  echo "  2-manual   $(loc 2-manual/*)   + shared queue consumer $(loc shared/queue.ts), Redis, Postgres"
  echo "  3-restate  $(loc 3-restate/*)    + Restate"
}

case "${1:-}" in
  naive | keys | manual | restate) run "$1" ;;
  all) for example in naive keys manual restate; do run "$example"; done; loc_table ;;
  loc) loc_table ;;
  logs) docker compose --profile "${2:?which example?}" logs --follow "$2-worker" ;;
  down) docker compose "${all_profiles[@]}" down --volumes --remove-orphans ;;
  *) echo "Usage: ./demo.sh naive | keys | manual | restate | all | loc | logs <example> | down"; exit 1 ;;
esac
