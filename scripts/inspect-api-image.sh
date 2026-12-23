#!/usr/bin/env bash
set -euo pipefail

fail() {
  echo "$1" >&2
  exit 1
}

# Authentication, connectivity and malformed responses must never trigger a build.
digest_of() {
  local manifest
  if manifest=$(docker buildx imagetools inspect --format '{{json .Manifest}}' "$1" 2>&1); then
    jq -er '.digest | select(test("^sha256:[0-9a-f]{64}$"))' <<< "$manifest"
  elif [[ "$manifest" != "ERROR: $1: not found" ]]; then
    fail "$manifest"
  fi
}

verify_image() {
  local image=$1
  docker buildx imagetools inspect --format '{{json .Image}}' "$image" |
    jq -e --arg commit "$COMMIT" --arg source "$source_url" '
      .os == "linux" and .architecture == "amd64" and
      .config.Labels["org.opencontainers.image.revision"] == $commit and
      .config.Labels["org.opencontainers.image.source"] == $source
    ' >/dev/null || fail 'Unexpected image platform, source or commit'
}

# Called directly by the manual rehearsal. Never build or publish a missing image.
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  repository=${1:?}
  tag=${2:?}
  COMMIT=${3:?}
  source_url="${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}"
  digest=$(digest_of "${repository}:sha-${COMMIT}")
  [[ -n "$digest" && "$(digest_of "${repository}:${tag}")" == "$digest" ]] ||
    fail 'No matching image for this tag and commit'
  verify_image "${repository}@${digest}"
  printf '%s\n' "$digest"
fi
