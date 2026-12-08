# ProSTEP IDX 4.5 (EDMD): implementer's reference

Working reference for the SharedCopper IDX reader/writer (TypeScript). It covers two-way ECAD-MCAD sync of the
board, stackup, components, holes, copper areas, and keepouts, plus one-way export of traces, pads, and vias.

Sources (all under `.cache/idx-4.5/`):

- **IG**: *PSI5 IDX v4.5 Implementation Guidelines*. Section numbers below are IG unless marked otherwise.
- **DR**: *IDX v4.5 Recommendation, Developer*, for protocol and processing rules (cited as DR §x).
- **XSD**: `schema/PSI5_IDXv4.5_Schema/PSI5_IDXv4.5_Schema/*.xsd`, cited by file name.
- **Samples**: `.../PSI5_IDXv4.5_Attachment_XML_Examples/`:
  - `test_idx_v4.5.idx`, a SolidWorks-generated sample called "SW sample" here.
  - The `section5-4-1*` copper samples ("copper samples").
  - `layers_baseline_4.0.idx`, `baseline_milled_cutout_4.0.idx`, and `section6.2-1-6_thermal_data.xml`.

Ground rule: **the XSD, the IG text, and the samples disagree often.** Where they disagree, this document says
what to write, which is the most widely accepted form (usually the samples, which are what tools actually emit),
and what to accept when reading, which is all of the variants.

---

## 1. Envelope

### 1.1 Namespaces

The 4.5 XSD `targetNamespace` is `http://www.prostep.org/ecad-mcad/edmd/4.0/<pkg>`. The packages and their
conventional prefixes:

| Package (path segment) | Prefix | Holds |
|---|---|---|
| `foundation` | `foundation` | DataSet, Header, Body element names, Identifier, Name, UserProperty |
| `pdm` | `pdm` | Item, ItemInstance, Transformation, ShapeElement, Stratum, KeepOut, ... |
| `geometry.d2` | `d2` | CurveSet2d, PolyLine, Arc, CircleCenter, CartesianPoint |
| `property` | `property` | Value, Unit, Key, UnitLength, LengthProperty, ... |
| `computational` | `computational` | ProcessInstruction types, Transaction, Change |
| `administration` | `administration` | Person fields, RoleOnItemInstance fields |
| `external`, `annotation`, `text`, `grouping`, `material`, `3dpart` | same | rarely needed |

Plus `xsi` = `http://www.w3.org/2001/XMLSchema-instance`.

Version mismatch, flagged:

- DR §5.6.6 lists `.../edmd/3.5/...`.
- The SW sample (which carries `IDX_VERSION`=3.0 in its header) uses `3.5`.
- The copper samples use `3.0`.
- Vendor extension namespaces vary: `http://www.ptc.com/edmd/1.0/idx` and `.../1.2.0/idx`.

Two rules follow. **Readers: match on the local package name and ignore the `edmd/x.y` version segment.**
**Writers: emit `3.0` namespaces for CircuitWorks; `4.0` is XSD-correct and is the alternative when the peer
is known to read 4.x** (section 8).

### 1.2 Root and order

```xml
<foundation:EDMDDataSet xmlns:foundation=".../foundation" xmlns:pdm=".../pdm" ... >
  <foundation:Header xsi:type="foundation:EDMDHeader"> ... </foundation:Header>   <!-- required -->
  <foundation:Body   xsi:type="foundation:EDMDDataSetBody"> ... </foundation:Body> <!-- required -->
  <foundation:ProcessInstruction xsi:type="computational:..."> ... </foundation:ProcessInstruction> <!-- 0..n, use 1 -->
</foundation:EDMDDataSet>
```

### 1.3 Header (`EDMDHeader`, foundation.xsd)

The XSD sequence, in order. Write every field marked R.

| Element | Req | Notes |
|---|---|---|
| `foundation:Description` | - | free text, e.g. "SharedCopper baseline" |
| `foundation:UserProperty` | - | `IDX_VERSION`=`3.0`/`4.5` is common (SW sample) |
| `foundation:CreatorName`, `CreatorCompany`, `CreatorSystem`, `PostProcessor`, `PostProcessorVersion` | R | strings; may be empty |
| `foundation:System` | - | IDREF to a Body `foundation:System` |
| `foundation:Creator` | - | IDREF to a Body `foundation:Person` (samples write a bare name, which is not a valid IDREF) |
| `foundation:CreationDateTime` | R (4.x XSD) | xs:dateTime with `Z`. The **same value for the whole design, in every file** (§5.3) |
| `foundation:ModifiedDateTime` | - | this file's time; a response copies the change's value (§5.3) |
| `foundation:GlobalUnitLength` | R in practice | IDREF to a Body `foundation:UnitLength` |
| `GlobalUnitAngle`, `...Amperage`, `...Capacitance`, `...Power`, `...Resistance`, `...Voltage`, `...Weight`, `...Work` | - | omit them (see 6.2) |
| `foundation:IsSelfContained` | - | `true` for full-item files (recommended, 5.1) |

The Body support objects referenced above:

```xml
<foundation:UnitLength id="UNIT_MM" xsi:type="property:EDMDUnitLength">
  <property:Fundamental>mm</property:Fundamental>   <!-- mm|in|m|ft|mil|microinch|cm|micrometre -->
</foundation:UnitLength>
<foundation:System id="SC"><foundation:GlobalName>SharedCopper</foundation:GlobalName></foundation:System>
<foundation:Person id="P1"><administration:SurName>Jane Doe</administration:SurName></foundation:Person>
```

### 1.4 ProcessInstruction (computational.xsd)

| Purpose | `xsi:type` | Content |
|---|---|---|
| Baseline (full design) | `computational:EDMDProcessInstructionSendInformation` | empty |
| Change proposal | `computational:EDMDProcessInstructionSendChanges` | `Actor`, then 1..n `Changes` |
| Response (accept/reject) | `...SendChanges` | the same as the proposal, plus `pdm:Accept` on the Body items (5.3) |
| Clearance | `...SendChanges` | the same, with `pdm:ClearanceState` on the items (5.4) |
| Request | `...RequestForInformation` | unused by real tools; ignore it |

```xml
<foundation:ProcessInstruction xsi:type="computational:EDMDProcessInstructionSendChanges">
  <computational:Actor>P1</computational:Actor>                      <!-- IDREF to Person; required -->
  <computational:Changes xsi:type="computational:EDMDTransaction">   <!-- one atomic accept/reject group -->
    <foundation:Description>optional comment</foundation:Description>
    <computational:Change> ... </computational:Change>               <!-- 0..n -->
  </computational:Changes>
</foundation:ProcessInstruction>
```

A file's type comes from the ProcessInstruction, never from the file name (§5.5).

- Files are `.idx` (XML) or `.idz` (zip/Deflate holding one `.idx`).
- Naming convention: `<design>_baseline_00.idx`, `_change_01`, `_response_01`. Order files by the Header
  timestamps.

---

## 2. Identifiers

### 2.1 `EDMDIdentifier` (foundation.xsd)

```xml
<pdm:Identifier>
  <foundation:SystemScope>SC</foundation:SystemScope> <!-- IDREF to foundation:System; required -->
  <foundation:Number>board-7f3a</foundation:Number>   <!-- required -->
  <foundation:Version>1</foundation:Version>          <!-- optional strings -->
  <foundation:Revision>0</foundation:Revision>
  <foundation:Sequence>0</foundation:Sequence>
</pdm:Identifier>
```

The identifier has optional attributes `Persistant` (spelled that way in the XSD), `OriginatorId`, and
`IsOriginator`. `EDMDName` (used for InstanceName, PackageName, ReferenceName, Key) is `SystemScope` +
`ObjectName`.

Rules:

- **The tuple (SystemScope, Number, Version, Revision, Sequence) names one immutable item state** (§5.2.1,
  DR §5.6.1). A change that edits an item gives the new state a new tuple, by convention Sequence+1.
  - Example (IG): `MGC::ExpeditionPCB_candy26::4` v1 r0 s0, then s1.
  - DR §6.4.2: resending a known tuple with a different Shape or ItemInstances is an error.
- **SystemScope belongs to the creator of the feature and never changes**, even when MCAD writes the next
  sequence (§5.2.1). Who sent the change is `computational:Actor`, not the scope.
- An item may carry several `pdm:Identifier`s, one per system (DR §5.6.2). DR §6.3.1 says a receiver should
  echo a stub carrying both, but almost nobody does. **Do not depend on receiving one.**
- The predecessor relation is **explicit only**: `computational:PredecessorItem` in a Change. Never infer it
  from similar Numbers (DR §5.6.1).
- The **`id` attribute** (xs:ID) is document-local and exists only as a target for IDREFs (Shape,
  DefiningShape, Point, Item, ...). It means nothing across files.
  - Writer: generate ids per file, deterministically (e.g. `IT_<n>`, `SH_<n>`, `CS_<n>`, `PT_<n>`).
  - Reader: resolve IDREFs within the file and throw the ids away.
- **Instances have no identifier.** An instance is addressed as (owning item identifier, InstanceName)
  (DR §5.6.1).

### 2.2 Matching across exchanges, in practice

Samples reuse one identifier for many items. Examples:

- In the layers sample every layer is `PCB` v1 r0 s0.
- In the SW sample the single items all use Number `BGEOM`/`RBGEOM`-style values.

So **readers must not key on identifier uniqueness alone.** Recommended keys:

1. **Top-level assembly item `Number` (+ SystemScope).** Store our KIID here (see 7.3), e.g. `fp:<kiid>`,
   `zone:<kiid>`, `hole:<kiid>`, `board`, `layer:<name>`. A third party will preserve Numbers it received,
   because it must reference them in its Changes.
2. Failing that, **InstanceName** under that assembly (refdes for components, layer name for layers).
3. Single (geometry) items are owned by their assembly. Match them through the assembly's
   `ItemInstance/pdm:Item`, never by their own identifier.

Keep a persistent table (design, our object) to (SystemScope, Number, current Sequence) on the server, so that
change proposals can be generated and incoming PredecessorItems validated.

---

## 3. Item model

### 3.1 Graph

There are two encodings, and **readers MUST handle both** (§4.1.2).

```
TRADITIONAL (3.0, all samples):
Item[assembly] --ItemInstance(Transformation)--> Item[single] --Shape--> Stratum|KeepOut|KeepIn|
   InterStratumFeature|AssemblyComponent|FunctionalItemShape --ShapeElement*--> ShapeElement
   --DefiningShape--> CurveSet2d --DetailedGeometricModelElement*--> PolyLine|Arc|CircleCenter|CompositeCurve
   --Point*--> CartesianPoint

SIMPLIFIED (4.0+):
Item[assembly GeometryType=X] --ItemInstance--> Item[single] --Shape--> ShapeElement --> CurveSet2d --> ...
```

- In the simplified form the third object (Stratum, KeepOut, and so on) is dropped, and its meaning moves into
  `GeometryType`.
- A **board with more than one ShapeElement** (outline plus cutouts) still needs a Stratum (§6.1.1 step 3).
- The IG recommends the simplified form for writing. **We write the traditional form plus the `GeometryType`
  attribute**: 3.0 readers ignore the unknown attribute, and 4.x readers get both.

All Body objects are siblings directly under `foundation:Body` and link by IDREF. The element name is the role
(`foundation:Item`, `foundation:ShapeElement`, `foundation:PolyLine`, `foundation:Stratum`, ...). `xsi:type` is
optional when it matches the default type, but samples always write it. Write it.

### 3.2 `foundation:Item` (`pdm:EDMDItem`) child order

1. `foundation:Name`, `foundation:Description`, (DisplayName, DisplayDescription), `foundation:UserProperty`*
2. `pdm:ItemType`: `assembly` | `single`
3. `pdm:Identifier`+ (required)
4. `pdm:PackageName` (EDMDName): footprint or padstack name
5. `pdm:ItemInstance`*: assembly only
6. `pdm:Shape`: IDREF; single only. Samples emit an empty `<pdm:Shape/>` on assemblies, so readers ignore an
   empty Shape.
7. `pdm:ShapeTransformation`, `pdm:Accept`*, `pdm:ClearanceState`, `pdm:BaseLine`
   (`<property:Value>true</property:Value>`)
8. `pdm:ReferenceName` (EDMDName): the name other items use to AssembleTo this one (layers, stackups)
9. `pdm:AssembleToName` (EDMDName): the layer or surface this item sits on
10. `pdm:PackagePin`*, then `pdm:EDMD3DModel` (IDREF)

Attribute: **`GeometryType`** (XSD, capital G). The IG text and examples write `geometryType`, and no sample
uses either.

- Write `geometryType`. That is what IG-following 4.x tools emit; the XSD-valid form is `GeometryType`.
  Pick one per peer and confirm against the SolidWorks add-in; this is open question 1 in 9.3.
- Read both.

Samples put children out of order (e.g. `pdm:Item` before `pdm:InstanceName`, `Diameter` before `Center`).
**Readers must be order-tolerant and must not validate against the XSD.**

### 3.3 `pdm:ItemInstance`

```xml
<pdm:ItemInstance zOffset="0.0">                     <!-- zOffset: optional, 4.x only (section 8) -->
  <foundation:Name>C1</foundation:Name>              <!-- refdes for components (IG Table 8) -->
  <foundation:UserProperty .../>*
  <pdm:InstanceName><foundation:SystemScope>SC</foundation:SystemScope>
                    <foundation:ObjectName>C1</foundation:ObjectName></pdm:InstanceName> <!-- required -->
  <pdm:Transformation> ... </pdm:Transformation>     <!-- optional; absent = identity -->
  <pdm:Item>IT_12</pdm:Item>                         <!-- IDREF to the single item; required -->
  <pdm:InstanceUserAreaLayerName>...</pdm:InstanceUserAreaLayerName> <!-- user areas, 3.5+ -->
</pdm:ItemInstance>
```

`zOffset` is applied after the Transformation, and positive means away from the mounting surface (§6.2.1.4).
The IG example has `zOffset="0.20"` while the text around it says 2 mm.

### 3.4 `pdm:Transformation`

Element order: `pdm:TransformationType` (`d2`|`d3`), `pdm:xx`, `pdm:xy`, [`pdm:xz`], `pdm:yx`, `pdm:yy`,
[`pdm:yz`, `pdm:zx`, `pdm:zy`, `pdm:zz`], `pdm:tx`, `pdm:ty`, [`pdm:tz`].

- The matrix entries are plain doubles.
- `tx`/`ty`/`tz` are EDMDLengthProperty, written `<pdm:tx><property:Value>12.5</property:Value></pdm:tx>`.

The mapping uses column vectors (verified against the sample images): `x' = xx*x + xy*y + tx`,
`y' = yx*x + yy*y + ty`.

- **Rotation by theta (CCW positive, Y up):** `xx=cos`, `xy=-sin`, `yx=sin`, `yy=cos`.
  - Check: C1 at "51.43 degs" in the SW sample has xx=0.62347, xy=-0.781847, yx=0.781847.
- **Angles exist only as matrix entries.** No degrees field exists anywhere. Recover the angle with
  `atan2(yx, xx)` (top side).
- The IG §6.2.1.4 example writes `TransformationType>2d<`, which is not a valid enum value. Read it as `d2`.
- The layers sample has all-zero d2 matrices with empty tx/ty. Treat an all-zero matrix as identity.

### 3.5 ShapeElement, CurveSet2d, and curves

```xml
<foundation:ShapeElement id="SE_1" xsi:type="pdm:EDMDShapeElement">
  <pdm:ShapeElementType>FeatureShapeElement</pdm:ShapeElementType>
  <pdm:Inverted>false</pdm:Inverted>          <!-- true = subtract (cutout) -->
  <pdm:DefiningShape>CS_1</pdm:DefiningShape>
</foundation:ShapeElement>
<foundation:CurveSet2d id="CS_1" xsi:type="d2:EDMDCurveSet2d">
  <pdm:ShapeDescriptionType>GeometricModel</pdm:ShapeDescriptionType>
  <d2:LowerBound><property:Value>0</property:Value></d2:LowerBound>
  <d2:UpperBound><property:Value>1.6</property:Value></d2:UpperBound>
  <d2:DetailedGeometricModelElement>PL_1</d2:DetailedGeometricModelElement>  <!-- 1..n curves -->
</foundation:CurveSet2d>
```

- **The ShapeElements of one shape are combined in document order as CSG:** `Inverted=false` adds (union), and
  `Inverted=true` subtracts. A ShapeElement may also carry a `pdm:ShapeDescriptionTransformation`; see 9.2 for
  the pad sample.
- **The CurveSet2d is a 2.5D extrusion** of its curves from LowerBound to UpperBound.
  - The bounds are absolute z (z=0 is the board's bottom face), except for keepouts with an AssembleToName,
    where they are relative to that surface (§6.5).
  - Lower=Upper=0 on a hole or cutout means "through all" (§6.1.1).
  - An omitted bound on a keepout means unbounded (minus or plus infinity) (§6.5).
- **Several closed curves in one CurveSet2d** are allowed. Treat each closed loop as its own region, filled.
  Holes inside a region need a separate inverted ShapeElement (6.5).

The curves (geometry.d2.xsd). Every curve's optional `d2:Thickness` comes **first** in its sequence.

| Element / type | Children | Meaning |
|---|---|---|
| `foundation:CartesianPoint` / `d2:EDMDCartesianPoint` | `d2:X`, `d2:Y` (each `<property:Value>`), [`d2:Z`] | a point; Z is ignored in 2D |
| `foundation:PolyLine` / `d2:EDMDPolyLine` | [`d2:Thickness`], `d2:Point`+ (IDREFs) | no Thickness: a closed polygon. Thickness > 0: an open path swept with round ends (trace, milled path) |
| `foundation:Arc` / `d2:EDMDArc` | `d2:StartPoint`, `d2:EndPoint`, `d2:IncludeAngle` | sweep in degrees: positive CCW, negative CW. 360 = full circle |
| `foundation:CircleCenter` / `d2:EDMDCircleCenter` | `d2:Center`, `d2:Diameter` | circle |
| `foundation:Circle3Point` | `d2:P1`, `d2:P2`, `d2:P3` | circle through three points |
| `foundation:CompositeCurve` / `d2:EDMDCompositeCurve` | `d2:Curve`+ (IDREFs) | a chain joined end to end, e.g. PolyLine, Arc, PolyLine |
| `Line`, `BSplineCurve`, `Ellipse`, `Parabola`, `Hyperbola`, `OffsetCurve`, `TrimmedCurve` | - | not in conformance class 1 (§7, Table 10). Never write them; read only if trivial |

### 3.6 Enumeration values we use

`GeometryType` (pdm.xsd; the IG spellings are wrong in places, see 9.1):

| Value | Meaning |
|---|---|
| `BOARD_OUTLINE` | board body: outline plus thickness, with cutouts as inverted elements |
| `BOARD_AREA_RIGID` / `_FLEXIBLE` / `_STIFFENER` | board zone (rigid-flex) |
| `HOLE_PLATED` / `HOLE_NON_PLATED` | round drilled hole |
| `HOLE_PLATED_MILLED` / `HOLE_NONPLATED_MILLED` | slot or routed cutout (the XSD docs for these two are swapped) |
| `VIA` / `FILLED_VIA` | via |
| `COMPONENT` / `COMPONENT_MECHANICAL` | placed part / mechanical part |
| `COPPER_PAD` / `COPPER_TRACE` / `COPPER_AREA` | copper features |
| `SOLDERMASK` / `SILKSCREEN` | mask or silk geometry |
| `KEEPOUT_AREA_ROUTING`/`_COMPONENT`/`_VIA`/`_TESTPOINT`/`_OTHER` | keepout |
| `KEEPIN_AREA_ROUTING`/`_COMPONENT`/`_VIA`/`_TESTPOINT`/`_OTHER` | keepin |
| `PLACEMENT_GROUP_AREA`, `OTHER_OUTLINE`, `BEND` | room/group, user area, flex bend |
| `LAYER_STACKUP` | stackup: ordered instances of the layer items |
| `LAYER_OTHERSIGNAL`, `LAYER_POWERORGROUND`, `LAYER_LANDSONLY` | copper layers (signal, plane, pads only) |
| `LAYER_DIELECTRIC` | core/prepreg (4.x only) |
| `LAYER_SOLDERMASK`, `LAYER_SILKSCREEN`, `LAYER_SOLDERPASTE`, `LAYER_PASTEMASK` | mask, silk, paste |
| `LAYER_GLUE`, `LAYER_GLUEMASK`, `LAYER_GENERIC`, `LAYER_STIFFENER`, `LAYER_LOGICAL`, `LAYER_EMBEDDED_CAP_DIELECTRIC`, `LAYER_EMBEDDED_RESISTOR` | other layers |

`pdm:ItemType`: `assembly`, `single`.

`pdm:ShapeElementType`:

- `FeatureShapeElement` is used for most things.
- `PartMountingFeature` is used for vias and plated mill paths.
- `NonFeatureShapeElement`, `PartFeature`, `ComponentTerminal`, `Land`, `Package`, `PackageTerminal`,
  `ViaTerminal`, `ConnectionZone`, `ThermalFeature`, `FiducialPartFeature`, `TestPointPartFeature`, and
  `PartToolingFeature` exist and are rarely needed.

`pdm:InterStratumFeatureType`:

| Value | Use |
|---|---|
| `PlatedCutout` | plated hole |
| `Cutout` | non-plated hole |
| `Via` / `FilledVia` | via |
| `MilledCutout` | non-plated slot |
| `PartiallyPlatedCutout` | plated slot (the IG's `PlatedMilledCutout` is not in the XSD) |
| `BoardCutout`, `PlatedPassage`, `ComponentTerminationPassage` | rare |

The other three enums:

- **`pdm:AssemblyComponentType`:** `Physical` for components. Also `Padstack`, `ThermalComponent`,
  `LaminateComponent`, and `AssemblyGroupComponent`. The IG says `MechanicalItem` for mechanical parts, but
  that value is not in this enum. Use `Physical` plus GeometryType `COMPONENT_MECHANICAL`.
- **`pdm:FunctionalItemShapeType`:** `RigidArea`, `FlexibleArea`, `Stiffener`, `UserArea`,
  `PlacementGroupArea`, `MechanicalItem`.
- **`pdm:Purpose`** (KeepOut/KeepIn, 0..n): `Route`, `Via`, `ComponentPlacement`, `TestPoint`, `Thermal`,
  `GenericClearance`, `Shock`, `Vibration`, `ElectromagneticCompatibility`, `ValueLimit`, `Plane`, `Other`.

`pdm:StratumTechnology`:

- **TechnologyType:** `Design` or `Documentation`.
- **LayerPurpose:** `OtherSignal` (traces), `PowerOrGround` (planes, copper areas), `LandsOnly` (pads),
  `SolderMask`, `SilkScreen`, `SolderPaste`, `PasteMask`, `Glue`, `GlueMask`, `GenericLayer`, `Dielectric`,
  `EmbeddedPassiveCapacitorDielectric`, `EmbeddedPassiveResistor`.
- **LayerPositionType:** `Primary`, `Secondary`, `All`, `External`, `Internal`.

`pdm:Stratum`:

- **StratumType:** `DesignLayerStratum` or `DocumentationLayerStratum`.
- **StratumSurfaceDesignation:** `PrimarySurface`, `SecondarySurface`, `AverageSurface`.
- IG Table 8 says these three Stratum fields "can be deprecated". Write them anyway for 3.0.

UserProperty `LayerType` values (IG Table 4) map one to one to the `LAYER_*` GeometryType values:

- `SolderMask`, `SolderPaste`, `SilkScreen`, `Generic`, `Glue`, `GlueMask`, `PasteMask`, `OtherSignal`,
  `LandsOnly`, `PowerOrGround`, `Dielectric`.
- `Dielectric` is 4.x only.
- The IG §6.1.2.1 example writes `Signal`.

---

## 4. Skeletons per object

These are abbreviated:

- `<foundation:Identifier>`, `<pdm:Identifier>`, and `<pdm:InstanceName>` are written as `ID(...)` and
  `NAME(...)`.
- `UP(k=v)` is a UserProperty (7.1).
- `LEN(v)` is `<property:Value>v</property:Value>`.

Every top-level assembly item carries `<pdm:BaseLine><property:Value>true</property:Value></pdm:BaseLine>` in a
baseline.

### 4.1 Board outline, thickness, cutout, and round hole (§6.1.1)

```xml
<foundation:Item id="IT_BOARD" geometryType="BOARD_OUTLINE">
  <foundation:Name>PCB</foundation:Name><foundation:Description>BOARD ASSEMBLY</foundation:Description>
  <pdm:ItemType>assembly</pdm:ItemType> ID(SC, board, 1,0,0)
  <pdm:ItemInstance>
    UP(TYPE=BOARDOUTLINE) UP(THICKNESS=1.6)                         <!-- 3.0 convention -->
    NAME(BoardOutline) <pdm:Item>IT_BOARD_G</pdm:Item>
  </pdm:ItemInstance>
  <pdm:BaseLine><property:Value>true</property:Value></pdm:BaseLine>
  <pdm:ReferenceName>NAME-content(PCB)</pdm:ReferenceName>          <!-- optional; lets holes AssembleTo PCB -->
</foundation:Item>
<foundation:Item id="IT_BOARD_G"><pdm:ItemType>single</pdm:ItemType> ID(SC, board-g, 1,0,0)
  <pdm:Shape>ST_BOARD</pdm:Shape></foundation:Item>
<foundation:Stratum id="ST_BOARD" xsi:type="pdm:EDMDStratum">
  <pdm:ShapeElement>SE_OUTLINE</pdm:ShapeElement>   <!-- Inverted=false, CS 0..1.6, closed outline -->
  <pdm:ShapeElement>SE_CUT1</pdm:ShapeElement>      <!-- Inverted=true,  CS 0..1.6, closed polygon cutout -->
  <pdm:ShapeElement>SE_HOLE1</pdm:ShapeElement>     <!-- Inverted=true,  CS 0..1.6, CircleCenter -->
  <pdm:StratumType>DesignLayerStratum</pdm:StratumType>
  <pdm:StratumSurfaceDesignation>PrimarySurface</pdm:StratumSurfaceDesignation>
</foundation:Stratum>
```

- **Thickness = UpperBound - LowerBound of the outline CurveSet2d** (normally 0..T). Also write the instance
  `THICKNESS` property for 3.0 readers.
- A cutout's depth may be partial (e.g. 1.05..1.595, for a pocket).
- Holes that are drilled features (pads, mounting holes) should instead be separate hole items (4.3), so they
  carry an owner and plating. **Only edge cutouts and unowned board openings go into the board Stratum.**

### 4.2 Layers and stackup (§6.1.2)

```xml
<!-- one per physical layer, top to bottom -->
<foundation:Item id="IT_L_FCU" geometryType="LAYER_OTHERSIGNAL">
  <foundation:Name>F.Cu</foundation:Name>
  UP(LayerType=OtherSignal) UP(LowerBound=1.565) UP(UpperBound=1.6)   <!-- absolute z, file units -->
  <pdm:ItemType>assembly</pdm:ItemType> ID(SC, layer:F.Cu, 1,0,0)
  <pdm:ReferenceName>NAME(F.Cu)</pdm:ReferenceName>                   <!-- the AssembleToName target -->
</foundation:Item>
<!-- ... F.Mask (LAYER_SOLDERMASK, 1.6..1.62), F.SilkS (LAYER_SILKSCREEN, on top of mask),
         dielectric_1 (LAYER_DIELECTRIC, 0.035..1.565), B.Cu (LAYER_OTHERSIGNAL, 0..0.035),
         B.Mask (LAYER_SOLDERMASK, -0.02..0), B.SilkS (LAYER_SILKSCREEN, below that) ... -->
<foundation:Item id="IT_STACK" geometryType="LAYER_STACKUP">
  <foundation:Name>PCB</foundation:Name><pdm:ItemType>assembly</pdm:ItemType> ID(SC, stackup, 1,0,0)
  <pdm:ItemInstance>NAME(F.Cu) <pdm:Item>IT_L_FCU</pdm:Item>
    UP(LayerType=OtherSignal) UP(LowerBound=1.565) UP(UpperBound=1.6)</pdm:ItemInstance>
  ...                                                                  <!-- one instance per layer -->
  <pdm:ReferenceName>NAME(PCB)</pdm:ReferenceName>
</foundation:Item>
```

- Bounds go on the layer item, on the stackup instance, or on both (Table 8). **Write both. Read the instance
  first and fall back to the item.**
- Layer thickness = UpperBound - LowerBound. Layers below the board's bottom face have negative z, and layers
  above its top face have z > T.
- **Layer items have no Shape in the samples.** They are named z-slabs. A layer zone (rigid or flex area)
  references the stackup by AssembleToName and uses a FunctionalItemShape (§6.1.2.3).
- The copper samples use another convention: surface items `TOP`, `BOTTOM`, and `INNER_Layer_n` carrying only
  a ReferenceName, and stackup instances with d3 identity transforms (`BOTTOM` with zz=-1). Accept both.
- Layer items, LAYER_STACKUP, and `Dielectric` are 3.5/4.x constructs. CircuitWorks ignores them (section 8),
  so board thickness must also be on the board (4.1).

### 4.3 Drilled hole: plated or non-plated, pad or via, with owner (§6.3, §6.1.2.6)

```xml
<foundation:Item id="IT_H1" geometryType="HOLE_PLATED">       <!-- or HOLE_NON_PLATED -->
  <foundation:Name>Hole</foundation:Name><pdm:ItemType>assembly</pdm:ItemType> ID(SC, hole:<kiid>, 1,0,0)
  <pdm:ItemInstance>
    UP(PADSTACK=PTH_1.0) UP(ICMIDX_ATTRIBUTE_HOLE_ASSOCIATED_PART=J1)   <!-- owner refdes | BOARD -->
    UP(Associated part=J1) UP(Hole type=PIN) UP(Plating style=PTH)     <!-- legacy (Table 11) -->
    NAME(J1-1)
    <pdm:Transformation> d2 identity, tx=x, ty=y </pdm:Transformation>
    <pdm:Item>IT_H1_G</pdm:Item>
  </pdm:ItemInstance>
  <pdm:AssembleToName>NAME(PCB)</pdm:AssembleToName>                   <!-- optional -->
</foundation:Item>
<foundation:Item id="IT_H1_G"><foundation:Description>Reusable Padstack</foundation:Description>
  <pdm:ItemType>single</pdm:ItemType> ID(SC, padstack:PTH_1.0, 1,0,0)
  <pdm:PackageName>NAME(PTH_1.0)</pdm:PackageName><pdm:Shape>ISF_H1</pdm:Shape></foundation:Item>
<foundation:InterStratumFeature id="ISF_H1" xsi:type="pdm:EDMDInterStratumFeature">
  <pdm:ShapeElement>SE_H1</pdm:ShapeElement>
  <pdm:InterStratumFeatureType>PlatedCutout</pdm:InterStratumFeatureType>   <!-- Cutout = NPTH -->
</foundation:InterStratumFeature>
<!-- SE_H1: FeatureShapeElement, Inverted=false (the 4.5 sample; Table 8 says true, see 9.2) -> CS 0..0 ->
     CircleCenter Center=(0,0) Diameter=1.0 (the finished hole size) -->
```

- **Owner:** `ICMIDX_ATTRIBUTE_HOLE_ASSOCIATED_PART` (Cadence) or the legacy `Associated part`:
  - a refdes for a pad hole
  - `BOARD` for a mounting hole
  - `VIA` / `NOREFDES` for a via
- **Hole type:** `PIN`, `VIA`, `MTG`, or `TOOL`.
- **Via:** the same structure, with GeometryType `VIA`, InterStratumFeatureType `Via`, ShapeElementType
  `PartMountingFeature`, PackageName = via padstack, and AssembleToName = the stackup or span ReferenceName.
  The coppervia sample spans `layers_1_span_4`. Its CS runs 0..board thickness and its circle sits at the
  origin.
- The SW sample puts the instance transform at 0,0 and the circle at the absolute x,y. **Readers must compose
  transform and geometry, never assume one of them is zero.** We write the circle at 0,0 plus the transform,
  so that holes can share one padstack item.
- `XInterStratumFeature/pdm:Stratum` is 1..n in the XSD but absent in every sample. Omit it.

### 4.4 Component: top and bottom, outline, height, 3D model (§6.2)

```xml
<foundation:Item id="IT_C1" geometryType="COMPONENT">
  <foundation:Name>C1</foundation:Name><pdm:ItemType>assembly</pdm:ItemType> ID(SC, fp:<kiid>, 1,0,0)
  <pdm:ItemInstance>
    <foundation:Name>C1</foundation:Name>                          <!-- refdes -->
    UP(REFDES=C1) UP(PARTNUM=GRM188R71C104KA01) UP(PKGNAME=C_0603_1608Metric) UP(Placed=true)
    UP(VALUE=100n) UP(KIID=<uuid>) UP(SIDE=TOP)                    <!-- ours; harmless to others -->
    NAME(C1)
    <pdm:Transformation> d2: xx=cos xy=-sin yx=sin yy=cos tx=x ty=y </pdm:Transformation>
    <pdm:Item>IT_PKG_C0603</pdm:Item>
  </pdm:ItemInstance>
  <pdm:BaseLine><property:Value>true</property:Value></pdm:BaseLine>
</foundation:Item>
<foundation:Item id="IT_PKG_C0603"><pdm:ItemType>single</pdm:ItemType> ID(SC, pkg:<lib:fp>, 1,0,0)
  UP(PARTNUM=...) UP(HEIGHT=0.9)
  <pdm:PackageName>NAME(C_0603_1608Metric)</pdm:PackageName>
  <pdm:Shape>AC_C0603</pdm:Shape>
  <pdm:EDMD3DModel>M3D_C0603</pdm:EDMD3DModel>                     <!-- optional, 4.x -->
</foundation:Item>
<foundation:AssemblyComponent id="AC_C0603" xsi:type="pdm:EDMDAssemblyComponent">
  <pdm:ShapeElement>SE_C0603</pdm:ShapeElement>                    <!-- FeatureShapeElement, Inverted=false -->
  <pdm:AssemblyComponentType>Physical</pdm:AssemblyComponentType>
</foundation:AssemblyComponent>
<!-- SE_C0603 -> CS LowerBound=0 UpperBound=0.9 (relative to the mounting surface) -> closed body outline
     in footprint-local coordinates (a courtyard or 3D-body projection) -->
<foundation:Model3D id="M3D_C0603" xsi:type="pdm:EDMD3DModel">
  <pdm:ModelIdentifier>C_0603_1608Metric.step</pdm:ModelIdentifier>  <!-- required -->
  <pdm:ModelLocation>${KICAD9_3DMODEL_DIR}/Capacitor_SMD.3dshapes/</pdm:ModelLocation>
  <pdm:MCADFormat>STEP</pdm:MCADFormat>                              <!-- required -->
  <pdm:Transformation> d3 offset/rotation/scale of the model vs the footprint </pdm:Transformation>
</foundation:Model3D>
```

- **Package items are shared:** one single item per (footprint, height, outline), instanced by many
  assemblies.
- **The component outline's CurveSet2d bounds are 0..height relative to the mounting surface** for both sides.
  (The SW sample writes 0..H for top and bottom parts alike; the placement supplies z.)
- **Top side:** the d2 rotation matrix has det = +1. The part sits on z = T, right way up (§4.1.1).
- **Bottom side (SW sample, U1-U7; IG §6.2.1.4 example U14):** the d2 matrix has **det = -1**, which is
  `R(theta) * diag(1,-1)`: the part is mirrored about its local X axis (y to -y), then rotated.
  - Example, U1 at 0 degrees: xx=1, xy=0, yx=0, yy=-1.
  - The part is "inserted upside-down at z=0". The MCAD side derives z and the flip from det < 0.
  - The SW sample has no SIDE property and no AssembleToName on components. **The determinant is the
    side.**
  - Recover theta for a bottom part as `atan2(yx, xx)`. That is the angle of the mirrored part's local X axis
    in board coordinates.
- **KiCad conversion:**
  - KiCad stores a bottom footprint's items mirrored about its local X axis (`FOOTPRINT::Flip` flips every
    child `TOP_BOTTOM` about the footprint's position, negates the orientation, and only then rotates 180
    degrees for a left-right flip). So a bottom footprint maps local to board as `R(theta) * diag(1,-1)`, the
    same form as IDX, with theta the angle KiCad shows.
  - The Y flip to IDX conjugates both factors by `diag(1,-1)`, which leaves them as they are: `M_idx =
    R(theta_kicad) * diag(1,-1)`, with no 180 degree offset (`server/src/mcad/idx.ts`).
  - Still check it with an asymmetric part in SolidWorks (open question 3).
- **Alternative bottom encoding (§4.1.1.1, §6.1.2.5):** keep det = +1 and set
  `AssembleToName` = `BOTTOM` (or the bottom layer's ReferenceName), optionally with `zOffset`. The surface is
  the one furthest from the board centre. **Readers must accept both.** Writers use det = -1, because 3.0 and
  CircuitWorks understand it.
- Thermal and electrical properties (§6.2.1.6, §6.2.1.7) are numeric, with no unit suffix:
  - `POWER_OPR`, `POWER_MAX` [W]
  - `THERM_COND` [W/m-C]
  - `THETA_JB`, `THETA_JC` [C/W]
  - `RESISTANCE` [ohm], `CAPACITANCE` [F], `INDUCTANCE` [H], `TOLERANCE` [%]
  - IG §9 Table 11 gives uF and mW instead. Ignore those units.

### 4.5 Keepout / keepin (§6.5)

```xml
<foundation:Item id="IT_KO1" geometryType="KEEPOUT_AREA_ROUTING">
  <foundation:Name>Keepout Instance</foundation:Name><pdm:ItemType>assembly</pdm:ItemType> ID(SC, ko:<kiid>, 1,0,0)
  <pdm:ItemInstance>
    UP(TYPE=ROUTE OBSTRUCT) UP(SIDE=TOP) UP(KICAD_LAYERS=F.Cu,In1.Cu)     <!-- 3.0 / SW sample convention -->
    NAME(Route_Keepout 1-All) <pdm:Item>IT_KO1_G</pdm:Item>
  </pdm:ItemInstance>
  <pdm:AssembleToName>NAME(F.Cu)</pdm:AssembleToName>     <!-- optional; makes the bounds relative -->
</foundation:Item>
<foundation:Item id="IT_KO1_G"><foundation:Description>ROUTE OBSTRUCT GEOMETRY</foundation:Description>
  <pdm:ItemType>single</pdm:ItemType> ID(SC, ko-g:<kiid>, 1,0,0)<pdm:Shape>KO_1</pdm:Shape></foundation:Item>
<foundation:KeepOut id="KO_1" xsi:type="pdm:EDMDKeepOut">                <!-- or foundation:KeepIn -->
  <pdm:ShapeElement>SE_KO1</pdm:ShapeElement>
  <pdm:Purpose>Route</pdm:Purpose>              <!-- Route|Via|ComponentPlacement|TestPoint|Other ... -->
</foundation:KeepOut>
<!-- SE_KO1 -> CS: bounds = the height range (omitted = infinite) -> closed polygon(s) -->
```

| KiCad rule-area flag | GeometryType | Purpose | SW-sample `TYPE` |
|---|---|---|---|
| tracks | `KEEPOUT_AREA_ROUTING` | `Route` | `ROUTE OBSTRUCT` |
| vias | `KEEPOUT_AREA_VIA` | `Via` | `VIA OBSTRUCT` (presumed) |
| footprints | `KEEPOUT_AREA_COMPONENT` | `ComponentPlacement` | `PLACE OBSTRUCT` (presumed) |
| pads / copper pour | `KEEPOUT_AREA_OTHER` | `Other` (+ `Plane` for pours) | - |
| (keepin) | `KEEPIN_AREA_*` | same | `ROUTE OUTLINE`, `PLACE OUTLINE` |

- One KiCad rule area with several flags becomes **several Purpose children on one KeepOut**. The XSD allows
  this. GeometryType then names the first flag, and 3.0 readers see only TYPE, so emit one item per flag when
  writing for 3.0.
- **The layer set has no structured home.**
  - Use AssembleToName for a single layer.
  - Use the instance `SIDE` = `TOP` | `BOTTOM` | `ALL` (SW sample) for the coarse 3.0 meaning.
  - Use a custom property (`KICAD_LAYERS`) for the exact set.
- **Heights in the SW sample are absolute and signed by side**, with no AssembleToName:
  - top component keepin: Lower=1.5748 (T), Upper=26.9748
  - bottom component keepin: **Lower=0, Upper=-5.08** (UpperBound < LowerBound)
  - top place keepout: 1.5748..1.5748 (zero height at the surface)
  - route keepouts: 0..0
  - Readers: normalise as `[min, max]`, and treat a zero-height range at a surface as "unbounded away from that
    surface".
- **Placement groups** (§6.6): FunctionalItemShape `PlacementGroupArea`. **User areas** (§6.7): `UserArea` plus
  `InstanceUserAreaLayerName`. Neither is synced.

### 4.6 Copper area: polygon with arcs and cutouts, layer, net; editable both ways (§6.8, §6.7)

The IG's own example models a copper area as an **Other Outline/UserArea**, not as `COPPER_AREA`. This is the
form that 3.0 tools exchange:

```xml
<foundation:Item id="IT_Z1" geometryType="COPPER_AREA">     <!-- the IG example: OTHER_OUTLINE / no attr -->
  <foundation:Name>Copper Area</foundation:Name><pdm:ItemType>assembly</pdm:ItemType> ID(SC, zone:<kiid>, 1,0,0)
  <pdm:ItemInstance>
    UP(SIDE=TOP) UP(MAPPED_LAYER=ETCH_TOP)            <!-- 3.0 workaround for the layer -->
    UP(NET=GND) UP(KIID=<uuid>) UP(KICAD_LAYER=F.Cu)  <!-- ours; see 7.2 -->
    NAME(OtherOutline1)
    <pdm:Item>IT_Z1_G</pdm:Item>
    <pdm:InstanceUserAreaLayerName>NAME(F.Cu)</pdm:InstanceUserAreaLayerName>   <!-- 3.5+ -->
  </pdm:ItemInstance>
  <pdm:AssembleToName>NAME(F.Cu)</pdm:AssembleToName>      <!-- 4.x layer item ReferenceName -->
</foundation:Item>
<foundation:Item id="IT_Z1_G"><pdm:ItemType>single</pdm:ItemType> ID(SC, zone-g:<kiid>, 1,0,0)
  <pdm:Shape>FIS_Z1</pdm:Shape></foundation:Item>
<foundation:FunctionalItemShape id="FIS_Z1" xsi:type="pdm:EDMDFunctionalItemShape">
  <pdm:ShapeElement>SE_Z1_OUT</pdm:ShapeElement>   <!-- Inverted=false: outer boundary (PolyLine/Arc CompositeCurve) -->
  <pdm:ShapeElement>SE_Z1_H1</pdm:ShapeElement>    <!-- Inverted=true:  each hole in the area -->
  <pdm:FunctionalItemShapeType>UserArea</pdm:FunctionalItemShapeType>
</foundation:FunctionalItemShape>
<!-- CS bounds: the IG example uses 0..0. Better: the copper layer's z range (1.565..1.6). -->
```

- The IG §6.8 text instead describes copper areas the way it describes copper geometry: a Stratum with
  StratumTechnology `PowerOrGround`, layer bounds, and holes as inverted elements "like the board". Table 8
  maps `COPPER_AREA` to Stratum + `PowerOrGround`. **The text, the table, and the example disagree.**
  - **Read all three:**
    - a FunctionalItemShape UserArea whose layer is named by MAPPED_LAYER or InstanceUserAreaLayerName
    - a Stratum with LayerPurpose PowerOrGround
    - any item with `COPPER_AREA`
  - **Write** GeometryType `COPPER_AREA` with a Stratum (TechnologyType Design, LayerPurpose PowerOrGround,
    LayerPositionType Primary|Secondary|Internal) when the peer is 4.x. For 3.0 and CircuitWorks, write the
    UserArea form above.
  - Confirm which form the SolidWorks add-in round-trips; this is open question 2 in 9.3.
- **Net: there is no schema field** (see 7.2).
- **Sync the zone outline, not the filled copper.**
  - The outline is what MCAD edits. The filled polygons are ECAD output and go one way, as `COPPER_AREA`
    geometry or Stratum copper.
  - An accepted MCAD change to the outline triggers a refill on our side.
- Arcs: use `CompositeCurve` of PolyLine and Arc segments, or a PolyLine with Arcs chained by shared
  CartesianPoints (6.3).

### 4.7 Trace, pad, and via copper: ECAD to MCAD only (§6.8, the copper samples)

```xml
<foundation:Item id="IT_T1" geometryType="COPPER_TRACE">   <!-- COPPER_PAD for pads -->
  <pdm:ItemType>assembly</pdm:ItemType> ID(SC, track:<kiid>, 1,0,0)
  <pdm:ItemInstance> UP(SIDE=TOP) UP(THICKNESS=0.254) UP(NET=GND) NAME(T1) <pdm:Item>IT_T1_G</pdm:Item>
  </pdm:ItemInstance>
  <pdm:AssembleToName>NAME(F.Cu)</pdm:AssembleToName>
</foundation:Item>
<foundation:Item id="IT_T1_G"><foundation:Description>NEW COPPER GEOMETRY</foundation:Description>
  <pdm:ItemType>single</pdm:ItemType> ID(SC, track-g:<kiid>, 1,0,0)<pdm:Shape>ST_T1</pdm:Shape></foundation:Item>
<foundation:Stratum id="ST_T1" xsi:type="pdm:EDMDStratum">
  <pdm:ShapeElement>SE_T1</pdm:ShapeElement>
  <pdm:StratumTechnology>STT_SIG</pdm:StratumTechnology>
  <pdm:StratumType>DesignLayerStratum</pdm:StratumType>
  <pdm:StratumSurfaceDesignation>PrimarySurface</pdm:StratumSurfaceDesignation>
</foundation:Stratum>
<foundation:StratumTechnology id="STT_SIG" xsi:type="pdm:EDMDStratumTechnology">
  <pdm:TechnologyType>Design</pdm:TechnologyType>
  <pdm:LayerPurpose>OtherSignal</pdm:LayerPurpose>       <!-- LandsOnly for pads, PowerOrGround for fills -->
  <pdm:LayerPositionType>Primary</pdm:LayerPositionType>
</foundation:StratumTechnology>
<!-- SE_T1 (FeatureShapeElement; Description "NET=(GND)") -> CS 1.565..1.6 ->
     PolyLine with <d2:Thickness>0.254</d2:Thickness>, open centreline -->
```

- **Pads** are closed polygons in absolute board coordinates. The sample's Description is
  `NET=(Net0), PIN_NUMBER=U1.13`. Group them per footprint, or one item per pad.
- **Vias** are 4.3.
- **The schema has no read-only marker** (§6.8). Copper is ECAD to MCAD only by convention.
  - Reject any incoming Change whose NewItem or PredecessorItem resolves to a trace, pad, or via item:
    answer with Accept=false and a comment.
  - Better still, mark these items non-collaborative with `foundation:RoleOnItemInstance` (§4.1.3; see 9.2).
- **Send copper as a separate "copper baseline"** (5.5). Volume is large, and many MCAD tools choke on
  thousands of items.

---

## 5. Changes, responses, clearance, and baselines

### 5.1 Change proposal (§5.2, DR §6.4.3)

One `EDMDTransaction` per user-level edit, so that it is accepted or rejected atomically. Every Change in a
transaction lives or dies together.

| Op | `computational:Change` | Body contains |
|---|---|---|
| **Add** | `NewItem` = the new assembly's identifier (a new tuple) | the new assembly item and its whole subtree |
| **Modify / move** | `NewItem` = (same Number, Sequence+1), plus `PredecessorItem` = the old tuple | the full new state of that item: Shape, all ItemInstances, PackageName, properties, and any new geometry items |
| **Delete** | `NewItem` = (same Number, Sequence+1), `PredecessorItem` = old, `DeletedInstanceName`+ = the removed instance names | (nothing for the deleted item; see below) |

```xml
<computational:Change>
  <computational:NewItem>ID(SC, fp:<kiid>, 1,0,1)</computational:NewItem>
  <computational:PredecessorItem>ID(SC, fp:<kiid>, 1,0,0)</computational:PredecessorItem>
  <computational:DeletedInstanceName>NAME(C1)</computational:DeletedInstanceName>  <!-- deletes only -->
</computational:Change>
```

- **DR merge rules:**
  - Instances in the message replace predecessor instances with the same InstanceName.
  - `DeletedInstanceName` removes instances.
  - Unmentioned instances are copied from the predecessor.
  - Shape and PackageName are copied when absent.
  - **Accept is taken only from the message.**
- **The XSD allows delta or full data.** **Send full items** (IsSelfContained=true). File exchange is
  asynchronous, and third-party readers rarely implement the merge. DR also says a changed NewItem must contain
  all of its changed sub-elements.
- **Delete, practical form:** every sample instance is its own top-level assembly. So deleting component C1
  means a Change with `NewItem` = C1's assembly at s+1, `PredecessorItem` = s, and
  `DeletedInstanceName` = C1, with the s+1 item in the Body holding no ItemInstance.
  - IG Fig 22, the delete example, is missing from the text. This shape is inferred from the DR rules.
  - Readers also accept a Change whose NewItem has no Body item, meaning "removed".
- **Move:** in the samples' model, the component assembly's s+1 differs only in its Transformation.
  - IG §8 test cases list the parent board assembly as well, as pairs like (PCB, PCB*).
  - **Do not send a parent assembly**; nobody nests components under the board in practice.
  - Readers tolerate one if it arrives.
- The DR processing order: items in the Body that no Change references are processed as SendInformation first.
  Then the Changes are processed in order, transactionally per message. A NewItem tuple that already exists is
  an error.
- `IsAttributeChanged="true"` on changed objects is optional and advisory. Write it on changed objects; ignore
  it when reading.
- Header `ModifiedDateTime` = now; `CreationDateTime` = the design's original value.

### 5.2 What must be resent, by edit (our objects)

| Edit | Changed item(s) |
|---|---|
| Move or rotate a component, or flip its side | the component assembly (new Transformation) |
| Change a component's footprint or height | the component assembly; plus a new package single item and its shape chain |
| Board outline or cutout | the board assembly; plus a new single item, Stratum, and every ShapeElement/CurveSet (all resent) |
| Board thickness | the board assembly (the THICKNESS property and the outline CS bounds); the stackup |
| Hole move, resize, or plating | the hole assembly (and a padstack single item if the size changed) |
| Copper area outline | the zone assembly, plus its geometry chain |
| Keepout | the keepout assembly, plus its chain |
| Stackup | the stackup assembly, plus each changed layer item |

### 5.3 Response: accept or reject (§5.2.2, §3.1.1)

The response is a copy of the proposal (Header, Body, and the same SendChanges/Changes/Change list). Each
item named by a NewItem carries Accept:

```xml
<foundation:Item id="IT_C1"> ... ID(SC, fp:<kiid>, 1,0,1) ...
  <pdm:ShapeTransformation>...</pdm:ShapeTransformation>     <!-- if present -->
  <pdm:Accept><property:Value>false</property:Value></pdm:Accept>   <!-- after ShapeTransformation, before BaseLine -->
  ...
</foundation:Item>
<!-- in the ProcessInstruction: -->
<computational:Changes xsi:type="computational:EDMDTransaction">
  <foundation:Description>Not a good location: conflicts with the standoff</foundation:Description>
  <computational:Change> ...unchanged from the proposal... </computational:Change>
</computational:Changes>
```

- **The comment** goes in `foundation:Description` on `computational:Changes`. The IG calls it "the Description
  attribute within the Changes object", but it is an element. A per-Change Description is allowed too.
  Readers: take the Change Description, then the Changes Description.
- `CreationDateTime` and `ModifiedDateTime` are **copied from the change being answered**; that is how the
  response is matched to its change (§5.3). Also match by NewItem tuples.
- Accept is per item, but the transaction is atomic. **If any item in a transaction is rejected, treat the
  whole transaction as rejected.** Writers send all-true or all-false per transaction.
- **On rejection, the proposer MUST undo** its local proposal (§3.1.1). For us: proposals are not committed to
  the design until accepted. On reject, drop the pending state and keep the old Sequence.
- IG Fig 23, the response example, is missing from the text.

### 5.4 Clearance file (§3.1.2.2)

This is the same structure as a response, but each item carries a ClearanceState instead of Accept. It is used
to announce "free to edit" or locks. Few tools support it. **Read it and log it; do not write it.**

```xml
<pdm:ClearanceState>
  <property:StateName>...</property:StateName>   <!-- the IG example writes pdm:StateName / pdm:Accept -->
  <property:Accept>true</property:Accept>        <!-- the XSD puts both in the property namespace -->
</pdm:ClearanceState>
```

### 5.5 Design baseline vs copper baseline (§3.1.2.1)

- A **baseline** (SendInformation) replaces the receiver's entire state for the design.
- A **supplementary ("copper") baseline** adds items, usually copper, to the existing baseline without replacing
  anything.
- **The format cannot tell them apart** (§3.1.2.1).
  - Tools use a heuristic: a baseline with no `BOARD_OUTLINE` item is supplementary. Some prompt the user.
  - The SW sample carries a Mentor convention: a Body `foundation:ExternalSource` "IDX_DESIGN_SUMMARY" with
    UserProperties `IDX_DESIGN_TYPE`=`IDX_DESIGN_SUMMARY_TYPE_PCBLAYOUT`,
    `IDX_DESIGN_UNITS`=`IDX_DESIGN_SUMMARY_UNITS_MM`, and `IDX_DESIGN_ID`=`IDX_DESIGN_BASELINE` |
    `IDX_DESIGN_CURRENT`.
- **We write:**
  - a design baseline (board, stackup, components, holes, keepouts, copper areas)
  - an optional separate copper baseline with no board item (traces, pads, vias, filled copper)
- **We read:** no board outline means supplementary; we merge it by identifier and never delete.
- Copper items never take part in change proposals.

---

## 6. Units, coordinates, and conventions

### 6.1 Coordinates

- **Right-handed, X right, Y up, Z up out of the top face.** z = 0 is the board's **bottom** face, so a 1.6 mm
  board occupies 0..1.6 (§4.1.1). This was confirmed against the sample images (angles are CCW).
- **KiCad has Y down.** Convert with `y_idx = -y_kicad` (optionally re-origin to the board's lower-left
  corner). Every angle negates: `theta_idx = -theta_kicad` (KiCad's displayed angle is CCW on screen, but the
  internal angle is in the Y-down frame; check which value you hold).
- **Arc direction flips under the Y flip:** a KiCad CW arc becomes CCW.
- Bottom mask and silk layers have negative z; top mask and silk layers have z > T.

### 6.2 Units

- Every length is in `GlobalUnitLength`. **We write `mm`.** A `property:Unit` IDREF on a value overrides it:
  the layers sample uses `UNIT_UM` on its bounds. Readers must honour per-value Unit.
- **Angles are degrees** (`IncludeAngle`), and positive is CCW.
  - `GlobalUnitAngle` would be an IDREF, but the Body has no UnitAngle element (the misnamed `AngleLength` is
    a property, not a unit).
  - The SW sample writes `<property:Unit>degrees</property:Unit>`, a dangling IDREF.
  - Assume degrees always; never write a unit on angles.
- Rotations are matrices (3.4), never angles.

### 6.3 Curves

- **Arc:** StartPoint, EndPoint, IncludeAngle.
  - Recover the centre from the chord and the sweep: for chord length c and sweep phi, radius
    `r = c / (2 sin(|phi|/2))`, with the centre on the left of start-to-end when phi > 0.
  - `IncludeAngle = 360` gives a full circle with **centre = StartPoint** and EndPoint on the circle (geometry.d2
    docs). Prefer CircleCenter for full circles.
  - 0 means a straight segment.
  - For KiCad arcs (start, mid, end): sweep = the signed angle from start to end through mid, in the Y-up
    frame.
- **Closure:** a closed profile is a PolyLine whose last point equals its first, or a CompositeCurve whose
  last segment ends at the start of the first.
  - The XSD says to close by **reusing the same CartesianPoint IDREF**. Samples instead repeat a new point with
    identical coordinates, or build a loop out of many separate 2-point PolyLines and Arcs listed in the
    CurveSet.
  - **Write:** a CompositeCurve whose segments share CartesianPoint ids, closing on the first point's id.
  - **Read:** collect every curve in the CurveSet into segments and chain them end to end with a tolerance
    (1e-4 mm) to form loops.
- **Orientation:** no rule is specified. Accept either winding and normalise on read (outer CCW, holes CW).
  Write outer boundaries CCW.
- **Holes in polygons:** never as a second loop with opposite winding. **Each hole is its own ShapeElement with
  Inverted=true** (board: §6.1.1; copper area: §6.8). Readers that find several closed loops in one CurveSet
  treat them as separate filled regions.
- **Thickness polylines** (traces, mill paths) are open centrelines with round caps and round joins (§7.1). A
  PolyLine with Thickness is never a closed area, even if its endpoints coincide (§6.8).

### 6.4 Precision

The XSD types are xs:double/xs:decimal with no precision rule.

- Samples use 4 to 6 decimal places (1.5748 = 62 mil).
- **Write mm with 6 decimals**, which is the KiCad nm grid rounded, with trailing zeros stripped. Never use
  exponent notation.
- Compare with 1e-4 mm tolerance.
- Matrix entries need 9 or more significant digits. Snap |v| < 1e-12 to 0, and v within 1e-9 of 1 to 1.

---

## 7. Properties

### 7.1 Structure (property.xsd)

```xml
<foundation:UserProperty xsi:type="property:EDMDUserSimpleProperty" IsChanged="false" IsNew="false">
  <property:Key>
    <foundation:SystemScope>SC</foundation:SystemScope>   <!-- sample: ECADSYSTEM / a free string -->
    <foundation:ObjectName>REFDES</foundation:ObjectName>  <!-- the property name -->
  </property:Key>
  <property:Value>C1</property:Value>
  <property:Unit>UNIT_MM</property:Unit>                   <!-- optional IDREF -->
</foundation:UserProperty>
```

- The Key's `SystemScope` is a string in practice (samples write `ECADSYSTEM`), although formally it is an
  IDREF. **Match on ObjectName only.**
- The layers sample swaps them (SystemScope=`UpperBound`, ObjectName=`ECADSYSTEM`). A lenient reader checks both
  fields against known names.
- `EDMDUserAnyProperty` holds embedded XML; the SW sample uses it for an `IDX_HISTORY` `idx:History` block.
  Preserve it opaquely, or ignore it.
- UserProperty can appear on Header, Item, ItemInstance, ShapeElement, and most other objects (every
  ExtensibleObject).

### 7.2 Names

| Purpose | Standard or conventional name | Where | Source |
|---|---|---|---|
| Board thickness | `THICKNESS` (+ `TYPE`=`BOARDOUTLINE`) | board instance | 3.0, SW sample |
| Part height | `HEIGHT` | package single item | §6.2, SW sample (written twice there) |
| Refdes | `foundation:Name` on the ItemInstance (Table 8); `REFDES` property | instance | §6.1.2.5, SW sample |
| Part number | `PARTNUM` | instance and/or package | §6.1.2.5 |
| Footprint | `pdm:PackageName` (schema field); `PKGNAME` property | package / instance | §6.2 |
| Value | none standard; use `VALUE` | instance | ours |
| Side | `SIDE` = `TOP`/`BOTTOM`/`ALL`/`INNER` | instance | §6.8, SW sample |
| Layer (copper, user area) | `MAPPED_LAYER` (3.0), `InstanceUserAreaLayerName`, `AssembleToName` | instance / item | §6.7, §6.8 |
| Layer kind and bounds | `LayerType`, `LowerBound`, `UpperBound` | layer item / stackup instance | §6.1.2 |
| Hole | `PADSTACK`, `MHNAME`, `ICMIDX_ATTRIBUTE_HOLE_ASSOCIATED_PART`, `ICMIDX_ATTRIBUTE_HOLE_TYPE_USER_DEFINED`, `Associated part`, `Hole type`, `Plating style` | instance | §6.3, Table 11 |
| Placement lock | `Placed` | instance | §6.2 |
| **Net** | **none.** Free text `NET=(name)` in a ShapeElement `foundation:Description` (copper samples); the IG §6.8 trace text uses `NET="NAME"` | ShapeElement | samples, §6.8 |
| **KIID** | none. Store it in the assembly identifier Number, and as a `KIID` property | item / instance | ours |
| Format version | `IDX_VERSION` | Header | SW sample |

### 7.3 Our convention

- Write the **net** as a `NET` UserProperty on the instance **and** as `NET=(name)` in the ShapeElement
  Description, which is what other tools emit and parse.
  - Readers: try the property, then `/NET=\(?"?([^)",]+)/` on the Descriptions.
  - Nothing guarantees a third-party MCAD tool preserves either through an edit. **If a returned copper area has
    no net, keep the predecessor's net.**
- **The KIID goes in the identifier `Number`** (`fp:<kiid>`), which survives because Changes must reference it.
  The `KIID` property is a fallback.
- Property names we invent use a `KICAD_` prefix, except for well-known names (`NET`, `VALUE`, `KIID`).

---

## 8. IDX 3.0 compatibility (CircuitWorks, which reads 3.0 and below)

3.0 readers do not understand the following. A strict 3.0 reader may reject them; a lenient one ignores them.

| 3.5/4.x construct | 3.0 behaviour | Our 3.0-compatible write |
|---|---|---|
| `edmd/4.0/...` namespaces | the file may be rejected as a whole | use `edmd/3.0/...` namespaces |
| simplified hierarchy (no third object) | items appear with no geometry | traditional hierarchy always (3.1) |
| the `geometryType` attribute | ignored | write it anyway, plus the traditional third objects and the 3.0 properties (`TYPE`, `SIDE`, `THICKNESS`) |
| `LAYER_*` items, `LAYER_STACKUP`, `LayerType=Dielectric` | ignored or confusing | write board thickness on the board; send layer items only to 4.x peers (keep the stackup out of 3.0 files) |
| `zOffset` | ignored | do not rely on it; bake z into the placement |
| bottom side via AssembleToName | not understood | det = -1 mirrored d2 transform (4.4) |
| `pdm:EDMD3DModel`, `foundation:Model3D`, `PackagePin` | rejected or ignored | omit them for 3.0 peers |
| `InstanceUserAreaLayerName` | not understood (3.5+) | also write `MAPPED_LAYER` |
| `CreationDateTime` / `ModifiedDateTime` | possibly unknown | write them (required by 4.x); the SW 3.0-tagged sample omits them, so readers must not require them |
| `d3` transforms | supported, but write d2 | d2 for placements; d3 only where required |
| curves outside class 1 | not supported | PolyLine, Arc, CircleCenter, CompositeCurve only |

**Recommendation:** one writer with a `target: '3.0' | '4.5'` switch.

- `3.0` is the default for CircuitWorks and the SolidWorks add-in (whose own output is tagged 3.0 and uses
  3.5 namespaces).
- `4.5` adds layers, stackup, GeometryType-only items, 3D models, and AssembleToName side.
- Test each output against the 3.0 XSD (not in the cache; obtain it) and against CircuitWorks itself.

---

## 9. Gotchas and MUSTs

### 9.1 Spec-internal contradictions (IG vs XSD)

| IG says | XSD says | Do |
|---|---|---|
| `geometryType` (§6 throughout) | `GeometryType` (pdm.xsd) | read both; write per peer (open question 1 in 9.3) |
| `KEEPOUT_AREA_ROUTE`, `KEEPIN_AREA_ROUTE` (Tables 6, 7) | `..._ROUTING` | write the XSD value; read both |
| `KEEPOUT_AREA_THERMAL`, `KEEPIN_AREA_THERMAL` | absent | `_OTHER` + Purpose `Thermal` |
| `KEEPIn_AREA_OTHER` | `KEEPIN_AREA_OTHER` | case-insensitive read |
| `HOLE_NONPLATED` (Table 5) | `HOLE_NON_PLATED` | read both |
| `PlatedMilledCutout` (Table 5) | absent | `PartiallyPlatedCutout` |
| `MechanicalItem` as AssemblyComponentType | only in FunctionalItemShapeType | `Physical` + `COMPONENT_MECHANICAL` |
| LayerType `Signal` (§6.1.2.1 example) | `OtherSignal` | read both |
| `PLACEMENT_GROUP_AREA` (§6.7.1.2, the user-area example) | should be `OTHER_OUTLINE` | ignore |
| `TransformationType` `2d` (§6.2.1.4) | `d2`/`d3` | read `2d` as `d2` |
| `</pdm:3DModel>` (§6.2.1.3) | the element is `foundation:Model3D`, the type `pdm:EDMD3DModel` | use the XSD names |
| ClearanceState children `pdm:StateName`/`pdm:Accept` | `property:` | read both |
| The milled-docs `HOLE_PLATED_MILLED` text | swapped with `HOLE_NONPLATED_MILLED` in the XSD docs | trust the names |

### 9.2 Sample contradictions and traps

- **The pad sample's ShapeDescriptionTransformation double-counts.**
  - The polyline points are already absolute (about 46.31, 50.646). The d3 ShapeDescriptionTransformation
    *also* has tx=46.31, ty=50.65 and a 135 degree rotation.
  - **Never write a ShapeDescriptionTransformation.**
  - On read, apply it only if the untransformed geometry is not already near (tx, ty). Log either way.
- **Hole ShapeElement `Inverted`:** the SW sample has `false`, while IG Table 8 says `true`. Inverted only has
  meaning inside a combined shape, so **ignore Inverted on InterStratumFeature holes**: a hole is a hole.
- **Milled cutout ShapeElementType:** the IG text says FeatureShapeElement for non-plated and
  PartMountingFeature for plated (it also contradicts itself near §6.4). The sample uses PartMountingFeature for
  a non-plated slot. **Plating comes from InterStratumFeatureType, never from ShapeElementType.**
- **The coordinate split varies by sample:**
  - holes put absolute geometry under an identity transform (SW sample)
  - components put local geometry under a placement
  - vias put local geometry under a d3 placement
  - **Always compose the transform with the geometry.**
- **Identifiers are reused across distinct items** (layers all `PCB` 1/0/0). Key by Number plus InstanceName (2.2).
- **`<pdm:Shape/>` is empty on assemblies.** Order violations (`pdm:Item` before `InstanceName`; `Diameter`
  before `Center`). `Creator` is a bare name instead of an IDREF. `CreationDateTime` is missing.
  `property:Unit` holds a non-IDREF (`degrees`). **The reader must be lenient**: no XSD validation, resolve by
  local name, order-independent.
- **Layers sample:**
  - swapped Key fields
  - `LayerPurpose` used as the property key instead of `LayerType`
  - micrometre values
  - `SM_TOP` labelled `OtherSignal`
  - all-zero d2 matrices
  - `d2:Z` on points
- **Copper sample stackup:** `TOP` spans 0..1.595 (the whole board) while `INNER_Layer_1` spans 1.577..1.595 (the
  actual top copper). Do not use a surface item's span as its copper thickness.
- **Keepout bounds in the SW sample are absolute and signed** (bottom: 0 to -5.08) even without
  AssembleToName, although §6.5 says bounds are relative to AssembleToName. Normalise to `[min, max]`.
- **Fig 22 (delete) and Fig 23 (response) are missing** from the IG text. Their shapes in 5.1 and 5.3 come from
  the DR rules and the response prose.
- **Non-collaborative items** (copper we do not accept changes to) can be marked with `foundation:RoleOnItemInstance`
  (§4.1.3): `administration:RoleName`, RoleType `owner`, Category `Electrical`, Function `Design`, Context =
  ItemInstance id. Support for this is rare, so still enforce it server-side (4.7).

### 9.3 MUSTs and SHOULDs we implement

1. Readers MUST handle both the traditional and the simplified hierarchy (§4.1.2).
2. A new item state MUST have a new identifier tuple. A NewItem that already exists is an error (§5.2.1,
   DR §6.4.3).
3. SystemScope MUST stay the creator's scope across sequences (§5.2.1).
4. The predecessor MUST be explicit (`PredecessorItem`); never infer it (DR §5.6.1).
5. A rejected proposal MUST be undone by its proposer (§3.1.1). We never apply our own proposal before the
   accept arrives.
6. A response MUST reuse the change's CreationDateTime and ModifiedDateTime (§5.3). CreationDateTime SHOULD be
   constant for the design (§5.3).
7. A transaction is atomic: accept or reject all of it (computational.xsd, DR §6.4).
8. Item states are immutable: resending a known tuple with different content is an error (DR §6.4.2).
9. Hole bounds 0..0 mean through-all (§6.1.1). Undefined keepout bounds mean infinite (§6.5).
10. A thickness polyline is open, swept with round ends (§6.8, §7.1).
11. Determine the file's role from the ProcessInstruction and timestamps, never the file name (§5.5).
12. `.idz` is a zip of one `.idx` (§5.5). Support it on read; write `.idx`.

Open questions, to settle by testing the SolidWorks add-in:

1. `GeometryType` vs `geometryType` on write. Recommendation: emit `geometryType`, as the IG does, after
   confirming the add-in ignores or accepts it.
2. The copper-area form (UserArea vs Stratum/PowerOrGround). Recommendation: UserArea for 3.0 and Stratum for
   4.5, after a round trip test.
3. The bottom-side angle mapping (4.4): settled from KiCad's source (no 180 degree offset). Recommendation: still
   check with an asymmetric part at 0, 90, and 30 degrees on the bottom in the add-in.
4. Whether CircuitWorks accepts 3.5 namespaces (the SW add-in's own output) or needs 3.0. Recommendation: try
   3.0 first.
