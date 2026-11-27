#!/usr/bin/env bash
set -euo pipefail

image=$1
published_port=$2
container=naval-3d
backup=naval-3d-previous
has_backup=false
replace_started=false

rollback() {
  status=$?
  if (( status == 0 )); then return; fi
  set +e
  if "$replace_started"; then
    docker logs --tail 50 "$container"
    docker rm -f "$container"
  fi
  if "$has_backup"; then
    docker rename "$backup" "$container" && docker start "$container"
  fi
}

docker image inspect "$image" >/dev/null
if docker container inspect "$backup" >/dev/null 2>&1; then
  echo "Container $backup already exists; resolve the previous deployment before retrying." >&2
  exit 1
fi

trap rollback EXIT
if docker container inspect "$container" >/dev/null 2>&1; then
  docker rename "$container" "$backup"
  has_backup=true
  docker stop "$backup"
fi

replace_started=true
docker run -d --init --restart unless-stopped --name "$container" -p "$published_port" "$image"

for ((attempt = 0; attempt < 60; attempt++)); do
  status=$(docker inspect --format '{{.State.Health.Status}}' "$container")
  case "$status" in
    healthy)
      trap - EXIT
      if "$has_backup"; then docker rm "$backup"; fi
      exit 0
      ;;
    unhealthy) break ;;
  esac
  sleep 2
done

echo "Container failed its health check." >&2
exit 1
