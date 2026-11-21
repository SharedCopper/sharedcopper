# Compiler flags shared by every wasm32 object (dependencies and KiCad), so all objects agree on
# threads (shared memory), exception handling and setjmp: docs/build/m0-recipe.md §0, §3.1.
EM_OPT=${EM_OPT:--O2}
EMFLAGS="$EM_OPT -pthread -matomics -mbulk-memory -fwasm-exceptions -sSUPPORT_LONGJMP=wasm -sWASM_LEGACY_EXCEPTIONS=1"
EM_LDFLAGS="-pthread -fwasm-exceptions -sSUPPORT_LONGJMP=wasm -sWASM_LEGACY_EXCEPTIONS=1"
