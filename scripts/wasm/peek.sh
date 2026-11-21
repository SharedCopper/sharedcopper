#!/usr/bin/env bash
# Debug helper: print the first lines of a file in the emsdk image (path relative to the emsdk sysroot).
head -n "${2:-30}" "$(em-config CACHE)/sysroot/include/$1"
