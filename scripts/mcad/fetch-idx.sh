#!/usr/bin/env bash
# The ProSTEP IDX 4.5 release (free download, unchanged redistribution only: never commit it) into
# .cache/idx-4.5/: the guidelines and recommendations, and schema/ (the XSDs and the sample files that
# server/test/mcad-idx-test.ts parses). Prints the schema/ directory.
#   scripts/mcad/fetch-idx.sh
set -euo pipefail
. "$(dirname "$0")/../lib/common.sh"

URL=https://www.prostep.org/fileadmin/prod-download/PSI5_IDXv4.5_release.zip
DIR=$ROOT/.cache/idx-4.5
if [ ! -d "$DIR/schema/PSI5_IDXv4.5_Schema" ]; then
  mkdir -p "$DIR"
  log "fetching the IDX 4.5 release"
  curl -fsSL "$URL" -o "$DIR/release.zip"
  python3 -I - "$DIR/release.zip" "$DIR" <<'EOF'
import os, sys, zipfile
zip, out = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(zip) as z:
    for name in z.namelist():
        base = os.path.basename(name)
        if base:
            with z.open(name) as src, open(os.path.join(out, base), "wb") as dst:
                dst.write(src.read())
with zipfile.ZipFile(os.path.join(out, "PSI5_IDXv4.5_Schema.zip")) as z:
    z.extractall(os.path.join(out, "schema"))
EOF
  rm "$DIR/release.zip"
fi
[ -d "$DIR/schema/PSI5_IDXv4.5_Schema" ] || die "no schema/PSI5_IDXv4.5_Schema in $DIR"
echo "$DIR/schema"
