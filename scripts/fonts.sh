#!/usr/bin/env bash
# The pinned font set every side resolves TrueType text against (kicad-cli through Fontconfig,
# core-harness native and wasm through web/font/fontconfig_web.cpp): build/fonts plus a
# fonts.conf that lists only that directory, so Fontconfig cannot see system fonts.
#
#   scripts/fonts.sh      -> build/fonts (idempotent; prints the directory)
#
# Contents: the faces the comparison corpus names (GNU FreeFont, Liberation) and Noto Sans as
# the default. Archives are sha256-pinned in fonts.lock, and fetched from our build-input mirror first
# (scripts/inputs/fetch.sh).
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"
. "$ROOT/scripts/inputs/fetch.sh"
. "$ROOT/fonts.lock"

F=$BUILD/fonts
DL=$CACHE/downloads
mkdir -p "$F" "$DL"

fetch() { # url sha256 -> the archive
  fetch_input "$2" "$DL/$(basename "$1")" "$1"
  printf '%s' "$DL/$(basename "$1")"
}

stamp=$F/.set-v1
if [ ! -f "$stamp" ]; then
  rm -rf "${F:?}"/*
  ff=$(fetch "$FREEFONT_URL" "$FREEFONT_SHA256")
  t=$(mktemp -d); unzip -q "$ff" -d "$t"; cp "$t"/freefont-*/*.ttf "$F/"; rm -rf "$t"
  lf=$(fetch "$LIBERATION_URL" "$LIBERATION_SHA256")
  t=$(mktemp -d); tar -xf "$lf" -C "$t"; cp "$t"/liberation-fonts-ttf-*/*.ttf "$F/"; rm -rf "$t"
  # Noto Sans (OFL-1.1) from the native image's dated Ubuntu snapshot, as the default face.
  # NOTO_DIR: where those files already are (the image build's fonts stage installs the same
  # snapshot's fonts-noto-core), instead of starting the native image.
  noto=(NotoSans-Regular.ttf NotoSans-Bold.ttf NotoSans-Italic.ttf NotoSans-BoldItalic.ttf)
  if [ -n "${NOTO_DIR:-}" ]; then
    for n in "${noto[@]}"; do cp "$NOTO_DIR/$n" "$F/"; done
  else
    in_image native bash -c "cd /usr/share/fonts/truetype/noto && cp ${noto[*]} '$F/'"
  fi
  touch "$stamp"
fi
# (written every time: a build directory copied from another checkout keeps that checkout's
# path, and Fontconfig then finds no fonts at all)
conf=$(cat <<EOF
<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <dir>$F</dir>
  <cachedir>$F/.fccache</cachedir>
</fontconfig>
EOF
)
[ "$(cat "$F/fonts.conf" 2>/dev/null)" = "$conf" ] || printf '%s\n' "$conf" >"$F/fonts.conf"
printf '%s\n' "$F"
