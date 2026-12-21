#!/usr/bin/env bash
#
# Computes the next version from Conventional Commits with git-cliff, bumps
# package.json and the Helm chart, creates the release commit and an annotated
# tag. It never pushes; the final message prints the push commands.
#
# Usage: scripts/release.sh [--dry-run]
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

dry_run=false
if [[ "${1:-}" == "--dry-run" ]]; then
  dry_run=true
fi

if [[ -n "$(git status --porcelain)" ]]; then
  echo "error: working tree is not clean" >&2
  exit 1
fi

branch=$(git rev-parse --abbrev-ref HEAD)
if [[ "$branch" != "main" ]]; then
  echo "warning: releasing from branch '$branch' instead of 'main'" >&2
fi

current=$(git describe --tags --abbrev=0 2>/dev/null || echo "none")
next=$(git cliff --offline --bumped-version)
version="${next#v}"

if [[ "$next" == "$current" ]]; then
  echo "error: no releasable changes since $current" >&2
  exit 1
fi
if git rev-parse -q --verify "refs/tags/$next" >/dev/null; then
  echo "error: tag $next already exists" >&2
  exit 1
fi

echo "current version: $current"
echo "next version:    $next"

if $dry_run; then
  echo "(dry run: package.json and helm/s3drive/Chart.yaml would be bumped, then committed and tagged)"
  exit 0
fi

# Bump package.json without reformatting it.
awk -v version="$version" '
  !done && match($0, /"version": "[^"]+"/) {
    sub(/"version": "[^"]+"/, "\"version\": \"" version "\"")
    done = 1
  }
  { print }
' package.json > package.json.tmp
mv package.json.tmp package.json

# Bump the Helm chart version and appVersion.
awk -v version="$version" '
  /^version:/ { print "version: " version; next }
  /^appVersion:/ { print "appVersion: \"" version "\""; next }
  { print }
' helm/s3drive/Chart.yaml > Chart.yaml.tmp
mv Chart.yaml.tmp helm/s3drive/Chart.yaml

git add package.json helm/s3drive/Chart.yaml
git commit -m "chore(release): $next"
git tag -a "$next" -m "$next"

echo
echo "Created release commit and tag $next."
echo "Push with:"
echo "  git push origin $branch"
echo "  git push origin $next"
