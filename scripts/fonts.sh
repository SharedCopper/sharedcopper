#!/usr/bin/env bash
# The pinned font set every side resolves TrueType text against (kicad-cli through Fontconfig,
# core-harness native and wasm through web/font/fontconfig_web.cpp): build/fonts plus a
# fonts.conf that lists only that directory, so Fontconfig cannot see system fonts.
#
#   scripts/fonts.sh      -> build/fonts (idempotent; prints the directory)
#
# Contents: the faces the comparison corpus names (GNU FreeFont, Liberation) and Noto Sans as
# the default. Archives are sha256-pinned like the wasm dependencies.
set -euo pipefail
. "$(dirname "$0")/lib/common.sh"

F=$BUILD/fonts
DL=$CACHE/downloads
mkdir -p "$F" "$DL"

fetch() { # url sha256 file
  local url=$1 sha=$2 file=$DL/$3 got
  if [ ! -f "$file" ]; then
    curl -fsSL --retry 3 -o "$file.part" "$url"
    mv "$file.part" "$file"
  fi
  got=$(sha256sum "$file" | cut -d' ' -f1)
  if [ -z "$sha" ]; then
    echo "TOFU: $3 sha256=$got (record it in scripts/fonts.sh)" >&2
  elif [ "$got" != "$sha" ]; then
    rm -f "$file"; die "$3: sha256 mismatch ($got)"
  fi
  printf '%s' "$file"
}

stamp=$F/.set-v1
if [ ! -f "$stamp" ]; then
  rm -rf "${F:?}"/*
  # GNU FreeFont 20120503 (GPL-3.0+ with font exception): FreeMono, FreeSans, FreeSerif.
  ff=$(fetch https://ftpmirror.gnu.org/gnu/freefont/freefont-ttf-20120503.zip \
    7c85baf1bf82a1a1845d1322112bc6ca982221b484e3b3925022e25b5cae89af freefont-ttf-20120503.zip)
  t=$(mktemp -d); unzip -q "$ff" -d "$t"; cp "$t"/freefont-*/*.ttf "$F/"; rm -rf "$t"
  # Liberation 2.1.5 (OFL-1.1): Liberation Mono, Sans, Serif.
  lf=$(fetch https://github.com/liberationfonts/liberation-fonts/files/7261482/liberation-fonts-ttf-2.1.5.tar.gz \
    7191c669bf38899f73a2094ed00f7b800553364f90e2637010a69c0e268f25d0 liberation-fonts-ttf-2.1.5.tar.gz)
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
  cat >"$F/fonts.conf" <<EOF
<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <dir>$F</dir>
  <cachedir>$F/.fccache</cachedir>
</fontconfig>
EOF
  touch "$stamp"
fi
printf '%s\n' "$F"
