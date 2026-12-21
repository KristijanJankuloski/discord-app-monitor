#!/bin/sh
# Fails if a built image contains env files, a real config, or a token-shaped string.
# A docker command that itself fails also fails the check, so it can never pass by accident.
# Usage: scripts/check-image.sh IMAGE
set -eu
IMAGE="${1:?usage: check-image.sh IMAGE}"

# Token shapes: a Sentry token env assignment with a value, Sentry token prefixes, a Discord bot token.
PATTERN='SENTRY_TOKEN_[A-Z0-9_]+=[^[:space:]]+|sntry[su]_[A-Za-z0-9]{20,}|[MNO][A-Za-z0-9_-]{23,27}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,}'

docker image inspect "$IMAGE" >/dev/null 2>&1 || { echo "FAIL: cannot inspect image $IMAGE" >&2; exit 1; }

# 1. Files that must never be in the image.
found="$(docker run --rm --entrypoint sh "$IMAGE" -c \
  "find /app /config /data -maxdepth 3 \( -name '.env' -o -name '.env.*' -o -name 'config.yaml' -o -name 'config.yml' \) 2>/dev/null; true")" \
  || { echo "FAIL: could not run $IMAGE to list files" >&2; exit 1; }
if [ -n "$found" ]; then
  echo "FAIL: image contains files that must not be baked in:" >&2
  echo "$found" >&2
  exit 1
fi

# 2. Token-shaped strings in the filesystem. Searching the running filesystem does not depend on how
#    `docker save` stores layers. grep exits 1 for "no match", which is fine; 2 or more is an error.
hits="$(docker run --rm --user 0 --entrypoint sh "$IMAGE" -c \
  "dirs=''; for d in /app /config /data /home /root /tmp; do [ -d \$d ] && dirs=\"\$dirs \$d\"; done; grep -rIlE '$PATTERN' \$dirs; rc=\$?; [ \$rc -le 1 ]")" \
  || { echo "FAIL: could not search the filesystem of $IMAGE" >&2; exit 1; }
if [ -n "$hits" ]; then
  echo "FAIL: token-shaped strings found in files:" >&2
  echo "$hits" >&2
  exit 1
fi

# 3. Token-shaped strings in the image metadata (environment, labels, build history).
meta="$( { docker image inspect "$IMAGE"; docker history --no-trunc "$IMAGE"; } 2>&1 )" \
  || { echo "FAIL: could not read metadata of $IMAGE" >&2; exit 1; }
if printf '%s' "$meta" | grep -qE "$PATTERN"; then
  echo "FAIL: token-shaped string in image metadata or build history" >&2
  exit 1
fi

echo "OK: no env files, config, or token-shaped strings found in $IMAGE"
