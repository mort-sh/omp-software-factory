#!/usr/bin/env bash
# Pin a released tag of omp-software-factory in the mort-market catalog and push it.
#
# mort-market (github.com/mort-sh/mort-market) holds this repo as the submodule
# plugins/omp-software-factory and lists it in .omp-plugin/marketplace.json with a
# git-subdir source pinned to a commit. Publishing a release there means: move the
# submodule to the tag's commit, set the same sha and version in the catalog, update the
# README's pinned-commit table and picture alt text, regenerate the README pictures,
# run mort-market's checks, then commit and push.
#
# Usage: scripts/publish-mort-market.sh [<tag>]     (default: the newest v* tag)
# Env:   MORT_MARKET_DIR  a clean mort-market clone (default: ../mort-market next to this
#                         repo; cloned into a temp dir when that does not exist)
set -euo pipefail

ENTRY="omp-software-factory"
SUBMODULE="plugins/omp-software-factory"
MARKET_URL="https://github.com/mort-sh/mort-market"
REPO="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
die() { printf 'publish-mort-market: %s\n' "$*" >&2; exit 1; }
say() { printf 'publish-mort-market: %s\n' "$*"; }

for tool in git jq bun omp; do command -v "$tool" >/dev/null || die "$tool is not on PATH"; done

tag="${1:-$(git -C "$REPO" tag --list 'v*' --sort=-v:refname | head -n 1)}"
[[ -n "$tag" ]] || die "no v* tag found"
sha="$(git -C "$REPO" rev-list -n 1 "$tag" 2>/dev/null)" || die "unknown tag $tag"
version="${tag#v}"
plugin_version="$(git -C "$REPO" show "$sha:plugins/omp-software-factory/package.json" | jq -r .version)"
[[ "$plugin_version" == "$version" ]] || die "$tag has package.json version $plugin_version, not $version"
git -C "$REPO" ls-remote --exit-code --tags origin "refs/tags/$tag" >/dev/null || die "$tag is not pushed to origin"

market="${MORT_MARKET_DIR:-$(dirname "$REPO")/mort-market}"
if [[ ! -d "$market/.git" ]]; then
	market="$(mktemp -d)/mort-market"
	say "cloning $MARKET_URL into $market"
	git clone --quiet "$MARKET_URL" "$market"
	git -C "$market" submodule --quiet update --init
	# mort-market's pre-push hook keeps commit identities on its allowlist.
	[[ -x "$market/plugins/identity-scrub/githooks/install.sh" ]] && (cd "$market" && ./plugins/identity-scrub/githooks/install.sh >/dev/null)
fi
cd "$market"
[[ "$(git branch --show-current)" == "main" ]] || die "$market is not on main"
[[ -z "$(git status --porcelain --untracked-files=no)" ]] || die "$market has uncommitted changes"
git pull --quiet --ff-only
git submodule --quiet update --init "$SUBMODULE"

say "pinning $ENTRY $version at ${sha:0:7} in $market"
# Fetch the tag's commit only: a mirrored tag that moved upstream would make `fetch --tags` fail.
git -C "$SUBMODULE" fetch --quiet origin "$sha"
git -C "$SUBMODULE" checkout --quiet "$sha"
git add "$SUBMODULE"

catalog=".omp-plugin/marketplace.json"
jq --arg name "$ENTRY" --arg sha "$sha" --arg version "$version" '
	(.plugins[] | select(.name == $name)) |= (.source.sha = $sha | .version = $version)
' "$catalog" > "$catalog.tmp"
mv "$catalog.tmp" "$catalog"
jq -e --arg name "$ENTRY" '.plugins | map(select(.name == $name)) | length == 1' "$catalog" >/dev/null || die "$catalog has no single $ENTRY entry"

# The pinned-commit table row and the catalog picture's alt text.
sed -i.bak -E \
	-e "s/^(\| \`$ENTRY\` \|.*\| \`)[0-9a-f]{7,40}(\` \|)$/\1${sha:0:7}\2/" \
	-e "s/$ENTRY@[0-9]+\.[0-9]+\.[0-9]+/$ENTRY@$version/g" \
	README.md
rm -f README.md.bak

bun scripts/screenshots.ts >/dev/null
bun scripts/screenshots.ts --check >/dev/null
scripts/check-pins.sh

git add "$catalog" README.md docs/images
if git diff --cached --quiet; then
	say "mort-market already pins $ENTRY $version; nothing to push"
	exit 0
fi
git commit --quiet -m "Bump $ENTRY to $version"
# The identity-scrub pre-push hook aborts once (exit 2) after rewriting commits; push again.
git push --quiet origin main || git push --quiet origin main
say "pushed $(git rev-parse --short HEAD) to $MARKET_URL"
