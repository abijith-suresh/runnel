#!/usr/bin/env bash
set -euo pipefail
: > "$CHANGESETS_OUTPUT"

package="@abijith-suresh/runnel"
version="$(node --print 'require("./apps/cli/package.json").version')"
tag="v$version"

# 0.0.0 is the source version before the first Version Packages PR.
if [[ "$version" == 0.0.0 ]] || GH_TOKEN="$GITHUB_TOKEN" gh release view "$tag" >/dev/null 2>&1; then
  exit 0
fi

npm run build
npm test
npm run pack:check

# Changesets skips versions that already exist on npm, including on a retry
# after npm succeeds but GitHub Release creation fails.
NPM_CONFIG_IGNORE_SCRIPTS=true npm exec -- changeset publish --tag latest --no-git-tag
# The action reads this event to create v<version> and use the changelog entry
# for the release notes. Changesets normally prefixes workspace tags with the package name.
jq -cn --arg tag "$tag" --arg name "$package" \
  '{type: "git-tag", tag: $tag, packageName: $name}' >> "$CHANGESETS_OUTPUT"
