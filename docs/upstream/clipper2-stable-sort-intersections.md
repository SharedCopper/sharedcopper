# Draft: Clipper2 issue (NOT POSTED; needs Cameron's approval)

**Target:** https://github.com/AngusJohnson/Clipper2/issues/new
**Checked 2026-11-23** (main `4be4655`): `CPP/Clipper2Lib/src/clipper.engine.cpp:2445` still uses
`std::sort(intersect_nodes_…)`; no duplicate in issues or PRs (searched stable_sort, std::sort,
IntersectListSort, ProcessIntersectList, libc++, emscripten, deterministic). Open PRs #1115 and #1116
touch nearby code but not this sort.
**Our patch:** `patches/kicad/0020-clipper2-process-coincident-intersections-in-a-defin.patch`

---

**Title:** Output depends on the C++ standard library: `std::sort` of coincident intersections in `ProcessIntersectList`

**Body:**

`ClipperBase::ProcessIntersectList()` sorts `intersect_nodes_` with `std::sort`. When several
intersections share the same point, their relative order is unspecified, and libstdc++ and
libc++ order them differently. The order they're processed in can change the result: we see an
extra vertex or two after inflating, so the same input gives different output when built with
GCC/libstdc++ and with clang/libc++ (here: native Linux vs. Emscripten/WebAssembly). The compiler isn't the cause: a native
clang build against libstdc++ matches GCC.

We found this in KiCad's zone filler (it vendors Clipper2). Native and WebAssembly builds of the
same commit gave byte-different copper fills on 3 of 10 test boards. Switching this one call to
`std::stable_sort`, the same fix #594 made for `minima_list_`, makes them identical on all 10.

```diff
-    std::sort(intersect_nodes_.begin(), intersect_nodes_.end(), IntersectListSort);
+    std::stable_sort(intersect_nodes_.begin(), intersect_nodes_.end(), IntersectListSort);
```

Ties then keep the order in which the intersections were found, which is itself deterministic.
Happy to open a PR if that's useful.
