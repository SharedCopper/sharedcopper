# The schematic corpus (M7) and how to copy one of its projects. Source it; don't run it.
# Paths are relative to the KiCad tree ($SRC: build/src/kicad).

SCH_CORPUS=(
  demos/complex_hierarchy/complex_hierarchy.kicad_sch
  demos/pic_programmer/pic_programmer.kicad_sch
  demos/video/video.kicad_sch
  demos/kit-dev-coldfire-xilinx_5213/kit-dev-coldfire-xilinx_5213.kicad_sch
  demos/ecc83/ecc83-pp.kicad_sch
  demos/interf_u/interf_u.kicad_sch
  demos/multichannel/multichannel_mixer.kicad_sch
  demos/stickhub/StickHub.kicad_sch
  demos/vme-wren/vme-wren.kicad_sch
  qa/data/eeschema/api_kitchen_sink.kicad_sch
  qa/data/eeschema/erc_label_test.kicad_sch
  qa/data/eeschema/erc_multiple_pin_to_pin.kicad_sch
  qa/data/eeschema/erc_wire_endpoints.kicad_sch
  qa/data/eeschema/ERC_dynamic_power_symbol_test.kicad_sch
  qa/data/eeschema/ground_pin_test_error.kicad_sch
  qa/data/eeschema/groups_load_save.kicad_sch
  qa/data/eeschema/issue10926_1.kicad_sch
  qa/data/eeschema/issue12814.kicad_sch
  qa/data/eeschema/issue13212.kicad_sch
  qa/data/eeschema/NoConnectOnLine.kicad_sch
  qa/data/eeschema/incremental_test.kicad_sch
)

# A fresh copy of a schematic project: a demo's whole directory; for the flat qa/data/eeschema
# directory, the files whose names start with the root's stem (its subsheets and project file).
copy_project() { # root dest
  local root=$1 dest=$2 dir stem
  dir=$(dirname "$SRC/$root")
  stem=$(basename "$root" .kicad_sch)
  mkdir -p "$dest"
  if [ "$(dirname "$root")" = qa/data/eeschema ]; then
    find "$dir" -maxdepth 1 -type f -name "$stem*" \( -name '*.kicad_sch' -o -name '*.kicad_pro' \) \
      -exec cp {} "$dest/" \;
  else
    cp -r "$dir/." "$dest/"
  fi
}
