# Removing the images later builds won't use. Source it after lib/common.sh.
# It isn't in lib/ because the Dockerfile's first stage copies that directory: an edit there rebuilds every
# dependency and KiCad.
#
# (An image whose only tag moves to a new build is gone by itself: the build host's Docker drops it.)
# Removing an image leaves its layers in BuildKit's cache for the next build; the host's BuildKit limit bounds that.
# Don't prune our layers from it with a filter: removing one unused layer makes the next build miss the layers that
# stay (plans/build-cleanup.md). Nothing is removed by force: docker refuses while a container uses the image.

# Leave the build record out of the images: it has the time in it, so an unchanged build would still be a new image.
export BUILDX_NO_DEFAULT_ATTESTATIONS=1

# remove_older <reference pattern> <n> <keep>...: removes the images matching the pattern, except the <keep> ones and
# the <n> newest others.
remove_older() {
  local pattern=$1 n=$2 ref
  shift 2
  while read -r ref; do
    [[ " $* " != *" $ref "* ]] || continue
    n=$((n - 1))
    [ "$n" -lt 0 ] || continue
    remove_image "$ref"
  done < <(docker image ls --filter "reference=$pattern" --format '{{.Repository}}:{{.Tag}}') # newest first
}

remove_image() {
  log "removing $1, which later builds won't use"
  docker image rm "$1" >&2 || log "$1 stays (docker's reason is above)"
}
