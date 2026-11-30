#!/usr/bin/env bash
# Push the pi agent settings (SYSTEM.md, prompts/, extensions/) to GitHub.
# The mirror at $MIRROR is a disposable snapshot: the local files always win,
# so the script is idempotent and one-directional (a hand edit on GitHub gets
# overwritten by the next run).
set -euo pipefail

SRC="${PI_AGENT_DIR:-$HOME/.pi/agent}"
REPO_URL="${SETTINGS_REPO_URL:-git@github.com:sovahc/my-current-pi-agent-settings.git}"
MIRROR="${SETTINGS_REPO_DIR:-$HOME/.pi/agent-settings-repo}"
BRANCH="main"
NOREPLY_EMAIL="7010920+sovahc@users.noreply.github.com"
SELF="$(readlink -f "${BASH_SOURCE[0]}")"   # resolved before the cd below

command -v rsync >/dev/null || { echo "rsync is required" >&2; exit 1; }
[ -f "$SRC/SYSTEM.md" ] || { echo "no $SRC/SYSTEM.md, wrong PI_AGENT_DIR?" >&2; exit 1; }

if [ ! -d "$MIRROR/.git" ]; then
	rm -rf "$MIRROR"
	git clone "$REPO_URL" "$MIRROR"
fi
cd "$MIRROR"

# Attribute commits to the GitHub account, not to this machine's git identity.
git config user.name "sovahc"
git config user.email "$NOREPLY_EMAIL"

if git ls-remote --exit-code --heads origin "$BRANCH" >/dev/null 2>&1; then
	git fetch --quiet origin "$BRANCH"
	git checkout --quiet -B "$BRANCH" FETCH_HEAD
else
	git checkout --quiet -B "$BRANCH"
fi

# The repo once held the extensions flat in the root; the layout now mirrors the local one.
find . -maxdepth 1 -name '*.ts' -delete

rsync -a --delete --exclude 'node_modules/' --exclude '.DS_Store' "$SRC/prompts/"    "prompts/"
rsync -a --delete --exclude 'node_modules/' --exclude '.DS_Store' "$SRC/extensions/" "extensions/"
cp "$SRC/SYSTEM.md" "SYSTEM.md"
cp "$SELF" "push-settings.sh"
chmod +x "push-settings.sh"

git add -A
if git diff --cached --quiet; then
	echo "settings unchanged, nothing to push"
	exit 0
fi

git commit --quiet -m "settings sync $(date -u +%F)"
git push --quiet origin "$BRANCH"
echo "pushed $(git rev-parse --short HEAD) ($(git diff --shortstat HEAD~1 HEAD | tr -d '\n')) -> $BRANCH of $REPO_URL"
