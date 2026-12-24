#!/usr/bin/env bash
set -euo pipefail

test "$GITHUB_EVENT_NAME" = pull_request
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
RUNNER_TEMP=$(mktemp -d)
export RUNNER_TEMP
trap 'rm -rf "$RUNNER_TEMP"' EXIT

# Give the validator an isolated ref store. The checkout and GitHub keep their tags.
objects=$(git rev-parse --path-format=absolute --git-path objects)
git init -q --bare "$RUNNER_TEMP/git"
export GIT_DIR="$RUNNER_TEMP/git" GIT_ALTERNATE_OBJECT_DIRECTORIES="$objects"
export GITHUB_EVENT_NAME=push GITHUB_REF="refs/tags/test-${PR_NUMBER}-rc0"
export GITHUB_EVENT_PATH="$RUNNER_TEMP/event.json" GITHUB_OUTPUT="$RUNNER_TEMP/result"
git update-ref HEAD "$GITHUB_SHA"
git update-ref refs/remotes/origin/pr "$GITHUB_SHA"
git update-ref "$GITHUB_REF" "$GITHUB_SHA"
jq -n --arg ref "$GITHUB_REF" --arg after "$GITHUB_SHA" \
  '{ref:$ref, after:$after, created:true, forced:false, deleted:false}' > "$GITHUB_EVENT_PATH"
echo '## PR rehearsal — isolated DEV tag, no registry push or deployment' >> "$GITHUB_STEP_SUMMARY"
node scripts/resolve-release-tag.mjs
grep -qx 'target=test' "$GITHUB_OUTPUT"
grep -qx "commit=$GITHUB_SHA" "$GITHUB_OUTPUT"

# Build the exact Git archive on the runner. Never log in to a registry.
git archive "$GITHUB_SHA" | docker buildx build --platform linux/amd64 --load \
  --provenance=false --sbom=false --metadata-file "$RUNNER_TEMP/image.json" -
digest=$(jq -er '."containerimage.digest"' "$RUNNER_TEMP/image.json")
export IMAGE_DIGEST="$digest" TESTED_IMAGE="ghcr.io/sabsab93/epolia-back@$digest"
export TESTED_COMMIT="$GITHUB_SHA" CHECKS=success
node scripts/api-deployment-plan.mjs plan
APPROVED_PLAN=$(sed -n 's/^plan=//p' "$GITHUB_OUTPUT")
export APPROVED_PLAN
node scripts/api-deployment-plan.mjs apply
jq -e --arg sha "$GITHUB_SHA" '.verified == true and .commit == $sha' "$RUNNER_TEMP/api-dev-result.json"
