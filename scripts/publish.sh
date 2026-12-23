#!/usr/bin/env bash
set -euo pipefail

# Publish the deployable static app shell from main to a Pages branch.
# Usage: bash scripts/publish.sh [branch]  (default branch: public)

cd "$(dirname "$0")/.."
REPO="$(pwd)"
BRANCH="${1:-public}"
TMP="$(mktemp -d)"

cleanup() {
  cd "$REPO"
  git worktree remove --force "$TMP" >/dev/null 2>&1 || rm -rf "$TMP"
}
trap cleanup EXIT

if git show-ref --verify --quiet "refs/heads/$BRANCH"; then
  git worktree add "$TMP" "$BRANCH" >/dev/null
else
  git worktree add --orphan -b "$BRANCH" "$TMP" >/dev/null
fi

find "$TMP" -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
cp -a index.html manifest.webmanifest sw.js .nojekyll css js icons LICENSE "$TMP"/
cd "$TMP"
git add -A

if git diff --cached --quiet; then
  echo "No app shell changes to publish to $BRANCH."
  exit 0
fi

STAMP="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
git commit -m "Publish IvritCards static PWA ($STAMP)"
git push origin "$BRANCH"
echo "Published app shell to $BRANCH."
