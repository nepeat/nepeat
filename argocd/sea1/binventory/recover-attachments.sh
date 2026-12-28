#!/bin/sh
set -eu
umask 077
export RCLONE_CONFIG=/dev/null RCLONE_LOG_LEVEL=EMERGENCY
cd /work
rclone lsf -R --files-only --include '*/complete' archive:files > file-candidates
LC_ALL=C sort -r file-candidates > newest
while IFS=/ read -r name marker; do
    [ "$marker" = complete ] || continue
    [ "${name%%-*}" \> "$CUTOFF" ] && continue
    rclone cat "archive:files/$name/complete" > ended
    finished=$(tr -d ':-' < ended)
    echo "$finished" | grep -Eq '^[0-9]{8}T[0-9]{6}Z$'
    [ "$finished" \> "$CUTOFF" ] && continue
    src="archive:files/$name/data/files"
    [ "$HOUSEHOLD" = 1 ] || src="$src/$HOUSEHOLD"
    mkdir attachments
    rclone copy --max-depth 1 "$src" attachments
    rclone check --download --max-depth 1 "$src" attachments
    echo "Verified file snapshot: ${name%%-*} through $finished"
    exit 0
done < newest
echo 'No complete file snapshot by cutoff' >&2
exit 1
