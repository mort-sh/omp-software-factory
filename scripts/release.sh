#!/usr/bin/env bash
# Release omp-software-factory: bump the version, tag, publish a GitHub release, then pin
# the release in mort-market (scripts/publish-mort-market.sh).
#
# Write the CHANGELOG entry first ("## <version> - <date>" in
# plugins/omp-software-factory/CHANGELOG.md); its body becomes the release notes.
#
# Usage: scripts/release.sh <version>      e.g. scripts/release.sh 0.5.0
set -euo pipefail

REPO="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
PLUGIN="$REPO/plugins/omp-software-factory"
CHANGELOG="$PLUGIN/CHANGELOG.md"
die() { printf 'release: %s\n' "$*" >&2; exit 1; }

version="${1:-}"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "usage: scripts/release.sh <major.minor.patch>"
tag="v$version"
for tool in git gh jq bun; do command -v "$tool" >/dev/null || die "$tool is not on PATH"; done

cd "$REPO"
[[ "$(git branch --show-current)" == "main" ]] || die "not on main"
[[ -z "$(git status --porcelain --untracked-files=no)" ]] || die "uncommitted changes; commit or stash them first"
git rev-parse -q --verify "refs/tags/$tag" >/dev/null && die "$tag already exists"
notes="$(awk -v v="$version" '
	$0 ~ "^## " v " - " { on = 1; next }
	on && /^## / { exit }
	on { print }
' "$CHANGELOG" | sed -e '/./,$!d')"
[[ -n "$notes" ]] || die "no \"## $version - <date>\" entry in $CHANGELOG"

git pull --quiet --ff-only
(cd "$PLUGIN" && bun run typecheck && bun test)

# Both manifests carry the version; omp gates updates on it.
for manifest in "$PLUGIN/package.json" "$REPO/.omp-plugin/marketplace.json"; do
	sed -i.bak -E "s/(\"version\": *\")[0-9]+\.[0-9]+\.[0-9]+(\")/\1$version\2/" "$manifest"
	rm -f "$manifest.bak"
done
[[ "$(jq -r .version "$PLUGIN/package.json")" == "$version" ]] || die "package.json was not bumped"
[[ "$(jq -r '.plugins[0].version' .omp-plugin/marketplace.json)" == "$version" ]] || die "marketplace.json was not bumped"

git add "$PLUGIN/package.json" .omp-plugin/marketplace.json
git diff --cached --quiet || git commit --quiet -m "Release $version"
git tag -a "$tag" -m "$tag"
git push --quiet origin main
git push --quiet origin "$tag"
gh release create "$tag" --title "$tag" --notes "$notes" --verify-tag

"$REPO/scripts/publish-mort-market.sh" "$tag"
