#!/usr/bin/env bash
set -euo pipefail

# Maven Central may rate-limit a shared hosted-runner IP. Retry only that error;
# compilation, signing and all other failures must fail immediately.
log_file=$(mktemp)
trap 'rm -f "$log_file"' EXIT
for attempt in 1 2 3 4; do
  if gradle -p apps/android "$@" --console=plain 2>&1 | tee "$log_file"; then
    exit 0
  fi
  if ! grep -Eq 'Received status code 429|Too Many Requests' "$log_file" || [ "$attempt" -eq 4 ]; then
    exit 1
  fi
  delay=$((attempt * 20))
  echo "Maven rate limit reached; retrying in ${delay}s (attempt $((attempt + 1))/4)."
  sleep "$delay"
done
