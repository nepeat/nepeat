#!/usr/bin/env bash
# Write the dev tree's commits (tag..mpeg2_cuda) back to patches/. Unnumbered
# subjects, so adding a commit leaves the other patch files unchanged.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
tag=${FFMPEG_TAG:-n9.0.2}
tree="$root/ffmpeg"
base=$(git -C "$tree" rev-parse --verify --end-of-options "$tag^{commit}")
tip=$(git -C "$tree" rev-parse --verify 'refs/heads/mpeg2_cuda^{commit}')
git -C "$tree" merge-base --is-ancestor "$base" "$tip" || {
  echo "$tag is not an ancestor of mpeg2_cuda" >&2; exit 1;
}
range="$base..$tip"
expected=$(git -C "$tree" rev-list --count "$range")
(( expected )) || { echo "empty commit range" >&2; exit 1; }
merges=$(git -C "$tree" rev-list --count --merges "$range")
(( merges == 0 )) || { echo "merge commits cannot be exported as a linear patch series" >&2; exit 1; }
commits=$(git -C "$tree" rev-list "$range")
while read -r commit; do
  if git -C "$tree" diff-tree --quiet "$commit^" "$commit"; then
    echo "empty commit $commit cannot be replayed with git am" >&2; exit 1
  fi
done <<< "$commits"
stage=$(mktemp -d "$root/.patch-export.XXXXXX")
trap 'rm -rf -- "$stage"' EXIT

# Keep other files in patches/. Only replace the existing series once the
# exported patches have reproduced the selected commit's complete tree.
cp -a "$root/patches" "$stage/patches"
rm -f "$stage"/patches/*.patch
git -C "$tree" format-patch -q --no-numbered --binary "$range" -o "$stage/patches"
shopt -s nullglob
series=("$stage"/patches/*.patch)
(( ${#series[@]} == expected )) || {
  echo "expected $expected patches for $range, exported ${#series[@]}" >&2; exit 1;
}
export GIT_INDEX_FILE="$stage/index"
git -C "$tree" read-tree "$base"
git -C "$tree" apply --cached "${series[@]}"
[[ $(git -C "$tree" write-tree) == "$(git -C "$tree" rev-parse "$tip^{tree}")" ]] || {
  echo "exported patches differ from $tip" >&2; exit 1;
}
mv --exchange --no-copy -T "$stage/patches" "$root/patches"
ls "$root/patches"
