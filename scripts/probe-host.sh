#!/usr/bin/env bash
# Print what a build host has, for planning builds.
uname -a
echo "cores: $(nproc)"
free -g | head -2
df -h . | tail -1
for t in git cmake ninja python3 gcc g++ clang make node bun docker podman pkg-config ccache lemon; do
  printf "%-10s %s\n" "$t" "$(command -v "$t" || echo -)"
done
cmake --version 2>/dev/null | head -1
gcc --version 2>/dev/null | head -1
grep -E '^(NAME|VERSION)=' /etc/os-release
echo "--- dev packages present (subset):"
for p in libwxgtk3.2-dev libboost-dev libglm-dev libcurl4-openssl-dev libocct-data-exchange-dev \
         libngspice0-dev libprotobuf-dev protobuf-compiler libnng-dev libgit2-dev libzstd-dev \
         libharfbuzz-dev libfreetype-dev libfontconfig-dev libcairo2-dev libglew-dev swig \
         libsecret-1-dev unixodbc-dev libpoppler-glib-dev; do
  if dpkg -s "$p" >/dev/null 2>&1; then echo "  + $p"; else echo "  - $p"; fi
done
echo '--- docker:'; id -nG; docker info --format '{{.ServerVersion}} {{.NCPU}}cpu' 2>&1 | head -1
