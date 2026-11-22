# Naming Brainstorm — Multiplayer KiCad Web Editor

Constraints applied: no `"KiCad"` in the name, reads cleanly as **"`<Name>` for KiCad"**, distinct from existing browser EDA tools (PCBJam, ZiroEDA, Flux, EasyEDA, CircuitMaker, Upverter, KiCanvas, tscircuit, atopile, HeyPCB) and prior candidates (SharedCopper, DiffPair, ViaStitch, JunctionPCB, PourHouse, CoCopper, CopperJam, Coplanar, Annular, Ratsnest, Busbar, Fanout).

---

## 1. Candidate Pool (30 Ideas)

### Copper, Etching & PCB Craft
| Name | "X for KiCad" | One-line rationale |
|---|---|---|
| **EtchDock** | EtchDock for KiCad | Where native KiCad boards dock in the browser for live editing and server offload. |
| **CopperMeld** | CopperMeld for KiCad | Melding multiple engineers' live copper edits and zone fills onto one board. |
| **EtchBench** | EtchBench for KiCad | Shared electronics workbench rooted in PCB copper etching and craft. |
| **EtchWeave** | EtchWeave for KiCad | Evokes weaving multi-layer etched copper traces together collaboratively. |
| **SilkBench** | SilkBench for KiCad | Pairs PCB silkscreen imagery with a shared hardware design bench. |
| **PadDeck** | PadDeck for KiCad | Short, tactile blend of PCB pads and a collaborative multiplayer deck. |

### Real-Time Collaboration & Presence
| Name | "X for KiCad" | One-line rationale |
|---|---|---|
| **LayerMeld** | LayerMeld for KiCad | Multi-layer PCB editing fused with real-time CRDT state merging across teammates. |
| **BoardTandem** | BoardTandem for KiCad | Hardware engineers routing one circuit board side-by-side in tandem. |
| **PairTrace** | PairTrace for KiCad | Double pun on pair programming and differential-pair PCB routing. |
| **ViaTandem** | ViaTandem for KiCad | Compact multiplayer blend pairing PCB vias with live tandem editing. |
| **BoardHuddle** | BoardHuddle for KiCad | Live hardware team huddling over one board with shared cursors and per-user undo. |
| **TraceRoom** | TraceRoom for KiCad | Multiplayer live room where teams inspect schematics and route boards together. |

### Signals, Nets & EE Metaphors
| Name | "X for KiCad" | One-line rationale |
|---|---|---|
| **TiePlane** | TiePlane for KiCad | Real EE plane-tying concept repurposed as tying teammates onto one shared board. |
| **Skewless** | Skewless for KiCad | Zero-skew signal-integrity metaphor for zero-lag multiplayer synchronization. |
| **TraceKnit** | TraceKnit for KiCad | Tactile, distinctive metaphor for knitting traces and nets together live. |
| **NetTie** | NetTie for KiCad | Real PCB primitive that cleanly joins two nets—mirroring live co-editing. |
| **ZeroSkew** | ZeroSkew for KiCad | Plain-English twin of Skewless evoking matched flight times and live state sync. |
| **StarGround** | StarGround for KiCad | Single common electrical reference point as a metaphor for one source of truth. |

### Coined & Brandable Words
| Name | "X for KiCad" | One-line rationale |
|---|---|---|
| **Cuprilo** | Cuprilo for KiCad | Coined from *cuprum* (copper); smooth, warm, distinctive, and cleanly trademarkable. |
| **Cupril** | Cupril for KiCad | Crisp 6-letter alloy-like coinage from *cuprum* (collides with an existing pharma brand). |
| **Cuprivo** | Cuprivo for KiCad | Coined from *cuprum* + *vivo* ("live copper") for real-time browser editing. |
| **Coppera** | Coppera for KiCad | Flagship-feeling coinage from *copper* with clean pronunciation. |
| **Etchio** | Etchio for KiCad | Playful 6-letter blend of *etch* + *I/O*, natural for a web-native dev tool. |
| **Soldera** | Soldera for KiCad | Brandable coinage from *solder* with unmistakable electronics grounding. |

### Short & Punchy Compounds
| Name | "X for KiCad" | One-line rationale |
|---|---|---|
| **ViaBench** | ViaBench for KiCad | Compact 8-letter blend of PCB *via* and shared hardware *bench*. |
| **CoPour** | CoPour for KiCad | Snappy 6-letter EE pun combining *co-* (collaborative) with *copper pour* / zone fill. |
| **ViaLoom** | ViaLoom for KiCad | Evokes weaving multi-layer traces and vias across a board like a loom. |
| **ViaDeck** | ViaDeck for KiCad | Clean 7-letter pairing of PCB *via* and collaborative *deck*. |
| **ViaMeld** | ViaMeld for KiCad | Seven-letter alternative to LayerMeld centered on multi-layer vias. |
| **Padway** | Padway for KiCad | Six-letter coinage blending PCB *pad* and *pathway* for shared routing. |

---

## 2. Top 10 Availability & Conflict Check

Checked on **2026-11-21**: `.com` via Verisign RDAP (`404` = unregistered), `.dev`/`.app`/`.io` via DNS NS lookup against `1.1.1.1` (`NXDOMAIN` = free), npm via `registry.npmjs.org/<name>` (`404` = free), GitHub via `github.com/<name>` (`404` = no user/org), plus web search for electronics/EDA/dev-tool overlap.

| # | Name | `.com` (RDAP) | `.dev` (NS) | `.app` (NS) | `.io` (NS) | npm | GitHub | Web / Trademark Notes |
|---|---|---|---|---|---|---|---|---|
| 1 | **ViaBench** | Free (404) | Free | Free | Free | Free (404) | Free (404) | Clean in EDA/dev tools. Unrelated arXiv ML paper (*VIABench*, visual-impairment video benchmark). |
| 2 | **LayerMeld** | Free (404) | Free | Free | Free | Free (404) | Free (404) | Completely clean—no products in electronics, EDA, or dev tools. |
| 3 | **CoPour** | Free (404) | Free | Free | Free | Free (404) | Free (404) | Clean—no existing products. Close to generic *"copper pour"* in early search queries. |
| 4 | **EtchDock** | Free (404) | Free | Free | Free | Free (404) | Free (404) | Completely clean—zero hits in EDA, PCB, or dev tools. |
| 5 | **TiePlane** | Free (404) | Free | Free | Free | Free (404) | Free (404) | No products. Phrase *"tie plane"* appears generically in `agentee.sh` CLI docs for pad-to-plane tying. |
| 6 | **TraceKnit** | Free (404) | Free | Free | Free | Free (404) | Free (404) | No EDA/dev tools named TraceKnit. Note: AI PCB startup **Trace** (`buildwithtrace.com`) exists; niche apparel uses "trace knit". |
| 7 | **Cuprilo** | Free (404) | Free | Free | Free | Free (404) | Free (404) | Completely clean—no companies, software, or trademarks found. (Preferred over *Cupril*, which is a Ramipril drug brand.) |
| 8 | **BoardTandem** | Free (404) | Free | Free | Free | Free (404) | Free (404) | Exact name unused, **but** active AI hardware/systems-engineering platform **Tandem** (`tandem.inc`) and **Autodesk Tandem** exist. |
| 9 | **Skewless** | Taken (200) | Free | Free | Free | Free (404) | Free (404) | No active software/EDA brand found (`skewless.com` appears unused/parked); term appears only in clock-sync papers. |
| 10 | **PairTrace** | Taken (200) | Free | Free | Free | Free (404) | Free (404) | **Conflict:** active AI dev tool **PairTrace Cairn** (`pairtrace.com`), mobile cable-wiring app *Pairtrace*, plus phonetic closeness to **DipTrace**. |

---

## 3. Ranked Final Shortlist (vs. SharedCopper)

Baseline: **SharedCopper** (12 chars; `.com/.dev/.app/.io` free; immediately self-explanatory, though leans descriptive for trademarking and focuses on "copper" over schematics/full workflow).

### 1. **ViaBench** — *Best overall balance of polish, scope, and clarity*
- **Availability:** `.com`, `.dev`, `.app`, `.io`, npm, GitHub all free.
- **Pros:** Crisp 8 letters; unmistakable hardware/EE grounding (*via* + *workbench*); naturally spans schematics, PCB layout, and hosted server DRC/fill; easy to say and spell aloud; suggestive enough for solid trademark protection.
- **Cons:** Does not explicitly scream "multiplayer" on its own; shares spelling with an unrelated academic video-AI benchmark paper (*VIABench*).
- **vs. SharedCopper:** Four characters shorter, feels more like a flagship workspace ("Open it in ViaBench") than a feature description, and covers schematics + board layout rather than only copper; slightly less self-explanatory about live co-editing until paired with a tagline.

### 2. **LayerMeld** — *Best explicit multiplayer + PCB signal*
- **Availability:** `.com`, `.dev`, `.app`, `.io`, npm, GitHub all free.
- **Pros:** Directly conveys both multi-layer PCBs and seamless live CRDT state merging; zero web/trademark clutter; modern software-native cadence; reads effortlessly as *"LayerMeld for KiCad"*.
- **Cons:** Without *"for KiCad"*, "Layer" can briefly evoke graphics/image editors; leans slightly PCB-side over schematic capture.
- **vs. SharedCopper:** Matches SharedCopper's instant collaboration clarity while being 3 characters shorter, more distinctive for trademarking, and avoiding crowded "Copper*" adjacency (e.g., CopperPilot, Copperweld); slightly less immediately electronics-specific in isolation.

### 3. **CoPour** — *Shortest, punchiest EE insider pun*
- **Availability:** `.com`, `.dev`, `.app`, `.io`, npm, GitHub all free.
- **Pros:** Ultra-short 6-letter name and domain (`copour.dev` / `copour.com`); witty dual nod to real-time collaboration (*co-*) and copper pours / server-side zone fills; zero product conflicts; strong distinctive trademark potential.
- **Cons:** Spoken aloud, can be misheard as *"copper"* or *"co-pore"*; early searches may autocorrect toward *"copper pour"*; narrower metaphor than full schematic+PCB editing.
- **vs. SharedCopper:** Half the length and far punchier/more memorable as a brand mark, with identical all-green availability; trades away SharedCopper's unambiguous spelling-from-speech.

### 4. **EtchDock** — *Cleanest slate for hosted + self-hosted positioning*
- **Availability:** `.com`, `.dev`, `.app`, `.io`, npm, GitHub all free.
- **Pros:** Zero collisions anywhere on the web; *"Etch"* anchors it firmly in PCB engineering while *"Dock"* subtly reinforces browser-docking native KiCad files and self-hostable server deployment; crisp 8 letters, unambiguous spelling.
- **Cons:** *"Etch"* feels slightly fabrication-era rather than live collaborative; mild Docker association from *"Dock"*.
- **vs. SharedCopper:** Shorter, stronger trademark distinctiveness, and better aligned with the hosted/self-hosted engine architecture; weaker at immediately signaling live multiplayer cursors.

### 5. **Cuprilo** — *Strongest pure trademark (coined brand)*
- **Availability:** `.com`, `.dev`, `.app`, `.io`, npm, GitHub all free.
- **Pros:** Fanciful 7-letter coinage from Latin *cuprum* (copper) gives maximum trademark defensibility (Figma/Linear/Zed style); zero collisions globally across tech, electronics, or pharma; friendly and easy to pronounce (`coo-PREE-lo`).
- **Cons:** Carries no immediate literal hint of multiplayer or PCB editing—needs the *"for KiCad"* descriptor and tagline to do the explaining.
- **vs. SharedCopper:** Far more protectable long-term and 5 characters shorter with the same clean availability, but sacrifices SharedCopper's zero-friction instant comprehension.
