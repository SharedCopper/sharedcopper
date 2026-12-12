# Pinned build inputs (source archives, fonts, the Freerouting jar) by their sha256: from our own mirror first,
# then from their upstream URLs. Source it after scripts/lib/common.sh.
#
# The mirror is the image's own public package, ghcr.io/sharedcopper/sharedcopper: every input that
# scripts/inputs/list.sh names is a blob of the OCI artifact :inputs-<hash of that list>, pushed by CI before each
# image build (scripts/inputs/mirror.sh, .github/workflows/build.yml). A blob's digest is the file's sha256, so a
# pin alone finds its file there, whichever upstream (ftp.gnu.org, GitHub, GitLab, ...) is down or gone. The image's
# dependency stage copies this file (scripts/wasm/deps.sh), so a change here rebuilds KiCad in CI.

INPUTS_REPO=sharedcopper/sharedcopper

# fetch_input SHA256 DEST URL...: DEST, verified against SHA256 (one already there is kept if it verifies),
# from the mirror, else from the first URL that serves those bytes.
fetch_input() {
  local sha=$1 dest=$2 token url
  shift 2
  [ -n "$sha" ] || die "$dest: no sha256 pin (pin it: sha256sum of the file from $1)"
  if [ -f "$dest" ]; then
    [ "$(sha256sum "$dest" | cut -d' ' -f1)" = "$sha" ] && return 0
    log "$dest: not sha256 $sha, downloading again"
    rm -f "$dest"
  fi
  mkdir -p "$(dirname "$dest")"
  if ! command -v curl >/dev/null; then # the image's Node stages have no curl
    node "$ROOT/scripts/inputs/download.mjs" "$sha" "$dest" "$INPUTS_REPO" "$@" || die "could not get $dest (sha256 $sha)"
    return 0
  fi
  token=$(curl -fsS --retry 3 --connect-timeout 20 "https://ghcr.io/token?scope=repository:$INPUTS_REPO:pull" |
    sed -n 's/.*"token":"\([^"]*\)".*/\1/p') || token=
  for url in "ghcr.io/$INPUTS_REPO" "$@"; do
    if [ "$url" = "ghcr.io/$INPUTS_REPO" ]; then
      [ -n "$token" ] || { log "no token for ghcr.io/$INPUTS_REPO: $(basename "$dest") from upstream"; continue; }
      curl -fsSL --retry 3 --connect-timeout 20 -H "Authorization: Bearer $token" -o "$dest.part" \
        "https://ghcr.io/v2/$INPUTS_REPO/blobs/sha256:$sha" ||
        { log "$(basename "$dest") is not in the mirror (ghcr.io/$INPUTS_REPO): from upstream"; continue; }
    else
      log "downloading $url"
      curl -fsSL --retry 3 --connect-timeout 20 -o "$dest.part" "$url" || continue
    fi
    if [ "$(sha256sum "$dest.part" | cut -d' ' -f1)" = "$sha" ]; then
      mv "$dest.part" "$dest"
      return 0
    fi
    log "$url: not sha256 $sha"
  done
  rm -f "$dest.part"
  die "could not get $(basename "$dest") (sha256 $sha) from the mirror or $*"
}
