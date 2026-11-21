#!/usr/bin/env bash
# Debug helper: what the wasm wx-config reports for KiCad's component list.
set -u
W=$ROOT/build/wasm/sysroot/bin/wx-config
$W --list; $W --selected-config --static=yes
$W --static=yes --libs gl,aui,adv,html,core,net,base,propgrid,xml,stc,richtext,webview; echo "exit=$?"
$W --static=yes --cxxflags
