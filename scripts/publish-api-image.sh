#!/usr/bin/env bash
set -euo pipefail

repository=${1:?Missing image repository}
source_url="${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}"
commit_ref="${repository}:sha-${COMMIT}"
candidate="${repository}:${GITHUB_REF_NAME}"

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

[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || fail 'Expected a full commit SHA'
number='(0|[1-9][0-9]*)'
version="v${number}[.]${number}[.]${number}"
tag_pattern="^(test-[1-9][0-9]*-rc${number}|${version}(-rc${number})?)$"
[[ "$GITHUB_REF_NAME" =~ $tag_pattern ]] || fail 'Expected a test, release candidate or stable tag'

digest=$(digest_of "$commit_ref")
existing=$(digest_of "$candidate")
if [[ -n "$existing" && "$existing" != "$digest" ]]; then
  fail 'The candidate already points to a different image'
fi

if [[ -z "$digest" ]]; then
  metadata=$(mktemp)
  trap 'rm -f "$metadata"' EXIT
  git archive "$COMMIT" | docker buildx build --platform linux/amd64 \
    --provenance=false --sbom=false --metadata-file "$metadata" \
    --label "org.opencontainers.image.source=$source_url" \
    --label "org.opencontainers.image.revision=$COMMIT" \
    --tag "$commit_ref" --push -
  digest=$(jq -er '."containerimage.digest" | select(test("^sha256:[0-9a-f]{64}$"))' "$metadata")
fi

image="${repository}@${digest}"
docker buildx imagetools inspect --format '{{json .Image}}' "$image" |
  jq -e --arg commit "$COMMIT" --arg source "$source_url" '
    .os == "linux" and .architecture == "amd64" and
    .config.Labels["org.opencontainers.image.revision"] == $commit and
    .config.Labels["org.opencontainers.image.source"] == $source
  ' >/dev/null || fail 'Unexpected image platform, source or commit'

if [[ -z "$existing" ]]; then
  # Copy the manifest as-is. Wrapping it in an index would change the digest.
  docker buildx imagetools create --prefer-index=false --tag "$candidate" "$image"
fi
[[ "$(digest_of "$commit_ref")" == "$digest" && "$(digest_of "$candidate")" == "$digest" ]] ||
  fail 'The published references do not match the validated image'

printf 'image=%s\ndigest=%s\n' "$image" "$digest" >> "$GITHUB_OUTPUT"
printf '### API image\n\n- Tag `%s`\n- Commit `%s`\n- Image `%s`\n' \
  "$GITHUB_REF_NAME" "$COMMIT" "$image" >> "$GITHUB_STEP_SUMMARY"
