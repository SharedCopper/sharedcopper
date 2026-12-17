using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text.RegularExpressions;
using System.Xml.Linq;

namespace SharedCopper.SolidWorks.Idx
{
    /// <summary>
    /// A lenient IDX reader (idx-reference.md §9.2), the add-in's side of server/src/mcad/idx.ts's Doc: elements by
    /// local name whatever the namespace version, any child order, no XSD validation; traditional and simplified
    /// hierarchies; per-value units; transforms always composed with geometry.
    /// </summary>
    public sealed class IdxReader
    {
        readonly XElement _header;
        readonly XElement _body;
        readonly List<XElement> _pis;
        readonly Dictionary<string, XElement> _byId = new Dictionary<string, XElement>();
        readonly double _unit;

        static readonly Dictionary<string, double> Units = new Dictionary<string, double>
        {
            ["mm"] = 1, ["in"] = 25.4, ["m"] = 1000, ["ft"] = 304.8, ["mil"] = 0.0254, ["microinch"] = 0.0000254,
            ["cm"] = 10, ["micrometre"] = 0.001, ["micrometer"] = 0.001, ["um"] = 0.001,
        };

        public static IdxMessage ReadFile(string path)
        {
            var bytes = File.ReadAllBytes(path);
            // .idz: a zip of one .idx (idx-reference.md §9.3 MUST 12)
            if (bytes.Length > 4 && bytes[0] == 'P' && bytes[1] == 'K')
                using (var zip = new ZipArchive(new MemoryStream(bytes)))
                {
                    var entry = zip.Entries.First(e => e.Name.EndsWith(".idx", StringComparison.OrdinalIgnoreCase));
                    using (var r = new StreamReader(entry.Open())) return Read(r.ReadToEnd());
                }
            using (var r = new StreamReader(new MemoryStream(bytes))) return Read(r.ReadToEnd());
        }

        public static IdxMessage Read(string text)
        {
            Diagnostics.LastMessage = text;
            return new IdxReader(text).Message();
        }

        IdxReader(string text)
        {
            var root = XDocument.Parse(text).Root;
            if (root.Name.LocalName == "EDMDDataSet")
            {
                _header = Kid(root, "Header");
                _body = Kid(root, "Body") ?? new XElement("Body");
                _pis = Kids(root, "ProcessInstruction").ToList();
            }
            else
            {
                _body = new XElement("Body", root);
                _pis = new List<XElement>();
            }
            foreach (var n in _body.Elements())
            {
                var id = Attr(n, "id");
                if (id != null && !_byId.ContainsKey(id)) _byId[id] = n;
            }
            _unit = UnitOf(Txt(_header, "GlobalUnitLength")) ?? 1;
        }

        // ---- XML by local name

        static XElement Kid(XElement n, string tag) => n?.Elements().FirstOrDefault(k => k.Name.LocalName == tag);
        static IEnumerable<XElement> Kids(XElement n, string tag) => n?.Elements().Where(k => k.Name.LocalName == tag) ?? Enumerable.Empty<XElement>();
        static string Txt(XElement n, string tag) => Kid(n, tag)?.Value.Trim();
        static string Attr(XElement n, string name) => n?.Attributes().FirstOrDefault(a => a.Name.LocalName == name)?.Value;

        XElement Ref(string id) => id != null && _byId.TryGetValue(id.Trim(), out var n) ? n : null;

        double? UnitOf(string id)
        {
            var f = Txt(Ref(id), "Fundamental");
            return f != null && Units.TryGetValue(f.Trim(), out var u) ? u : (double?)null;
        }

        static double? Number(string t) =>
            double.TryParse(t?.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out var v) && !double.IsNaN(v) && !double.IsInfinity(v) ? v : (double?)null;

        /// <summary>A number: a property's Value, else the element's own text.</summary>
        static double? Num(XElement n) => n == null ? null : Number(Kid(n, "Value")?.Value ?? n.Value);

        /// <summary>A length in mm, honouring a per-value Unit (idx-reference.md §6.2).</summary>
        double? Len(XElement n)
        {
            var v = Num(n);
            return v * (UnitOf(Txt(n, "Unit")) ?? _unit);
        }

        /// <summary>UserProperties by name: the Key's ObjectName, or its SystemScope when the two are swapped (§7.1).</summary>
        static Dictionary<string, XElement> Props(params XElement[] ns)
        {
            var out_ = new Dictionary<string, XElement>();
            foreach (var n in ns)
                foreach (var p in Kids(n, "UserProperty"))
                {
                    var key = Kid(p, "Key");
                    foreach (var name in new[] { Txt(key, "ObjectName"), Txt(key, "SystemScope") })
                        if (!string.IsNullOrEmpty(name) && !out_.ContainsKey(name)) out_[name] = p;
                }
            return out_;
        }

        static string PropValue(Dictionary<string, XElement> props, string key) => props.TryGetValue(key, out var p) ? Kid(p, "Value")?.Value ?? "" : null;

        double? PropLen(Dictionary<string, XElement> props, string key)
        {
            if (!props.TryGetValue(key, out var p)) return null;
            var v = Number(Kid(p, "Value")?.Value);
            return v * (UnitOf(Txt(p, "Unit")) ?? _unit);
        }

        Pt Point(string id)
        {
            var n = Ref(id);
            var x = Len(Kid(n, "X"));
            var y = Len(Kid(n, "Y"));
            return x.HasValue && y.HasValue ? new Pt(x.Value, y.Value) : null;
        }

        Affine Transform(XElement t)
        {
            if (t == null) return Affine.Identity;
            double V(string tag) => Num(Kid(t, tag)) ?? 0;
            var m = new Affine { Xx = V("xx"), Xy = V("xy"), Yx = V("yx"), Yy = V("yy"), Tx = Len(Kid(t, "tx")) ?? 0, Ty = Len(Kid(t, "ty")) ?? 0 };
            // The layers sample writes all-zero matrices: identity (§3.4)
            if (m.Xx == 0 && m.Xy == 0 && m.Yx == 0 && m.Yy == 0) { m.Xx = 1; m.Yy = 1; }
            return m;
        }

        /// <summary>A 3D transformation as a row-major 4x4 (mm).</summary>
        double[] Transform3(XElement t)
        {
            if (t == null) return null;
            double V(string tag, double d) => Num(Kid(t, tag)) ?? d;
            return new[]
            {
                V("xx", 1), V("xy", 0), V("xz", 0), Len(Kid(t, "tx")) ?? 0,
                V("yx", 0), V("yy", 1), V("yz", 0), Len(Kid(t, "ty")) ?? 0,
                V("zx", 0), V("zy", 0), V("zz", 1), Len(Kid(t, "tz")) ?? 0,
                0, 0, 0, 1,
            };
        }

        // ---- Curves (§3.5, §6.3)

        sealed class Curves
        {
            public readonly List<Seg> Segs = new List<Seg>();
            public readonly List<Loop> Circles = new List<Loop>();
            public readonly List<Stroke> Strokes = new List<Stroke>();
        }

        void Curve(XElement n, Curves c, int depth = 0)
        {
            if (n == null || depth > 8) return;
            var width = Len(Kid(n, "Thickness")) ?? 0;
            switch (n.Name.LocalName)
            {
                case "PolyLine":
                {
                    var pts = Kids(n, "Point").Select(p => Point(p.Value)).Where(p => p != null).ToList();
                    for (var i = 1; i < pts.Count; i++)
                        if (width > 0) c.Strokes.Add(new Stroke { A = pts[i - 1], B = pts[i], Width = width });
                        else c.Segs.Add(new Seg(pts[i - 1], pts[i]));
                    if (width > 0 && pts.Count == 1) c.Strokes.Add(new Stroke { A = pts[0], B = pts[0], Width = width });
                    break;
                }
                case "Line":
                {
                    var a = Point(Txt(n, "Point"));
                    var b = Point(Txt(n, "Point2") ?? Txt(n, "EndPoint"));
                    if (a == null || b == null) break;
                    if (width > 0) c.Strokes.Add(new Stroke { A = a, B = b, Width = width });
                    else c.Segs.Add(new Seg(a, b));
                    break;
                }
                case "Arc":
                {
                    var a = Point(Txt(n, "StartPoint"));
                    var b = Point(Txt(n, "EndPoint"));
                    var sweep = Num(Kid(n, "IncludeAngle")) ?? 0;
                    if (a == null || b == null) break;
                    if (width > 0) c.Strokes.Add(new Stroke { A = a, B = b, Sweep = sweep, Width = width });
                    // 360: a full circle about StartPoint through EndPoint (§6.3)
                    else if (Math.Abs(sweep) >= 360 - 1e-9) c.Circles.Add(Loop.Circle(a, Math.Sqrt(Math.Pow(b.X - a.X, 2) + Math.Pow(b.Y - a.Y, 2))));
                    else c.Segs.Add(new Seg(a, b, sweep));
                    break;
                }
                case "CircleCenter":
                {
                    var ctr = Point(Txt(n, "Center"));
                    var d = Len(Kid(n, "Diameter"));
                    if (ctr != null && d > 0) c.Circles.Add(Loop.Circle(ctr, d.Value / 2));
                    break;
                }
                case "Circle3Point":
                {
                    var p = new[] { "P1", "P2", "P3" }.Select(t => Point(Txt(n, t))).ToArray();
                    if (p.Any(q => q == null)) break;
                    var s = Geo.SweepThrough(p[0], p[1], p[2]);
                    if (s == 0) break;
                    var o = Geo.ArcCentre(new Seg(p[0], p[2], s));
                    c.Circles.Add(Loop.Circle(o, Math.Sqrt(Math.Pow(p[0].X - o.X, 2) + Math.Pow(p[0].Y - o.Y, 2))));
                    break;
                }
                case "CompositeCurve":
                    foreach (var k in Kids(n, "Curve")) Curve(Ref(k.Value), c, depth + 1);
                    break;
            }
        }

        sealed class Shape
        {
            public XElement Third;
            public List<XElement> Elements = new List<XElement>();
        }

        /// <summary>The third object and shape elements of a single item; the simplified hierarchy names a ShapeElement directly (§3.1).</summary>
        Shape ShapeOf(XElement single)
        {
            var shape = Ref(Txt(single, "Shape"));
            var s = new Shape();
            if (shape == null) return s;
            if (shape.Name.LocalName == "ShapeElement") s.Elements.Add(shape);
            else if (shape.Name.LocalName == "CurveSet2d") s.Elements.Add(new XElement("ShapeElement", new XElement("DefiningShape", Attr(shape, "id"))));
            else
            {
                s.Third = shape;
                s.Elements.AddRange(Kids(shape, "ShapeElement").Select(e => Ref(e.Value)).Where(e => e != null));
            }
            return s;
        }

        sealed class Geometry
        {
            public readonly List<Loop> Solids = new List<Loop>();
            public readonly List<Loop> Cuts = new List<Loop>();
            public readonly List<Stroke> Strokes = new List<Stroke>();
            public double? Lower, Upper;
            public readonly List<string> Descriptions = new List<string>();
        }

        void AddShape(Geometry g, XElement single, Affine m)
        {
            foreach (var se in ShapeOf(single).Elements)
            {
                var cs = Ref(Txt(se, "DefiningShape"));
                var inverted = Txt(se, "Inverted") == "true";
                var lo = Len(Kid(cs, "LowerBound"));
                var hi = Len(Kid(cs, "UpperBound"));
                if (!inverted && g.Lower == null && g.Upper == null) { g.Lower = lo; g.Upper = hi; }
                var d = Txt(se, "Description");
                if (d != null) g.Descriptions.Add(d);
                var c = new Curves();
                foreach (var e in Kids(cs, "DetailedGeometricModelElement")) Curve(Ref(e.Value), c);
                foreach (var l in c.Circles.Concat(Geo.Chain(c.Segs))) (inverted ? g.Cuts : g.Solids).Add(Geo.Transformed(l, m));
                foreach (var s in c.Strokes)
                    g.Strokes.Add(new Stroke { A = m.Apply(s.A), B = m.Apply(s.B), Sweep = s.Sweep * (m.Det < 0 ? -1 : 1), Width = s.Width });
            }
        }

        /// <summary>An assembly's geometry on the board: every instance's shape, placed (§9.2).</summary>
        Geometry GeometryOf(XElement item, Affine outer = null, int depth = 0, Geometry g = null)
        {
            g = g ?? new Geometry();
            outer = outer ?? Affine.Identity;
            if (depth > 4) return g;
            var instances = Kids(item, "ItemInstance").ToList();
            if (instances.Count == 0) AddShape(g, item, outer);
            foreach (var inst in instances)
            {
                var target = Ref(Txt(inst, "Item"));
                var m = Transform(Kid(inst, "Transformation")).Then(outer);
                if (Txt(target, "ItemType") == "assembly") GeometryOf(target, m, depth + 1, g);
                else AddShape(g, target, m);
            }
            return g;
        }

        IdxId Identifier(XElement n)
        {
            var num = Txt(n, "Number");
            if (n == null || num == null) return null;
            return new IdxId { Scope = Txt(n, "SystemScope") ?? "", Number = num, Version = Txt(n, "Version") ?? "", Revision = Txt(n, "Revision") ?? "", Sequence = Txt(n, "Sequence") ?? "" };
        }

        // ---- Layers (§7.2)

        static readonly Regex CopperLayer = new Regex(@"^(F|B|In\d+)\.Cu$");

        /// <summary>A layer name from any of the places IDX puts one, as KiCad's copper layer name (idx.ts kicadLayer).</summary>
        public static string KicadLayer(string name)
        {
            if (string.IsNullOrWhiteSpace(name)) return null;
            var n = name.Trim();
            if (CopperLayer.IsMatch(n)) return n;
            var u = n.ToUpperInvariant();
            if (u == "TOP" || u == "ETCH_TOP") return "F.Cu";
            if (u == "BOTTOM" || u == "ETCH_BOTTOM") return "B.Cu";
            var m = Regex.Match(u, @"^ETCH_IN(\d+)$");
            return m.Success ? $"In{m.Groups[1].Value}.Cu" : null;
        }

        // ---- The message

        IdxMessage Message()
        {
            var msg = new IdxMessage
            {
                Description = Txt(_header, "Description"),
                Created = Txt(_header, "CreationDateTime"),
                Modified = Txt(_header, "ModifiedDateTime"),
                CreatorName = Txt(_header, "CreatorName"),
                CreatorSystem = Txt(_header, "CreatorSystem"),
                IdxVersion = PropValue(Props(_header), "IDX_VERSION"),
            };
            var piType = _pis.Select(p => Attr(p, "type") ?? "").FirstOrDefault() ?? "";
            msg.Kind = piType.EndsWith("SendInformation") ? "baseline" : piType.EndsWith("SendChanges") ? "changes" : _pis.Count > 0 ? "other" : "";

            var items = Kids(_body, "Item").ToList();
            var instanced = new HashSet<string>(items.SelectMany(i => Kids(i, "ItemInstance")).Select(i => Txt(i, "Item")).Where(s => s != null));
            BoardObj board = null;
            XElement stackup = null;
            var layerItems = new List<XElement>();
            foreach (var item in items)
            {
                var id = Identifier(Kid(item, "Identifier"));
                var accept = Kid(item, "Accept");
                if (id != null && accept != null)
                {
                    var v = (Kid(accept, "Value")?.Value ?? accept.Value).Trim().ToLowerInvariant();
                    msg.Accepts[IdxMessage.StateKey(id)] = v == "true" ? true : v == "false" ? false : (bool?)null;
                }
                if (Txt(item, "ItemType") != "assembly" || id == null) continue;
                // Layer items are instanced by the stackup; other assemblies are top-level objects
                var kind = Classify(item);
                if (kind == "layer") { layerItems.Add(item); continue; }
                if (kind == "stackup") { stackup = item; continue; }
                if (instanced.Contains(Attr(item, "id") ?? "\0")) continue;
                if (!Kids(item, "ItemInstance").Any())
                {
                    msg.Empty.Add(IdxMessage.StateKey(id));
                    continue;
                }
                var o = Parse(item, kind, id);
                if (o == null) continue;
                if (o is BoardObj b && board == null) board = b;
                msg.Objects.Add(o);
            }
            if (board != null) board.Layers = LayersOf(stackup, layerItems, board);
            else if (stackup != null)
            {
                // A stackup on its own (a proposal's board without its geometry): kept for its identifier
            }

            foreach (var pi in _pis)
                foreach (var cs in Kids(pi, "Changes"))
                {
                    var tr = new Transaction { Description = Txt(cs, "Description") };
                    foreach (var c in Kids(cs, "Change"))
                    {
                        var newItem = Identifier(Kid(c, "NewItem"));
                        if (newItem == null) continue;
                        var item = items.FirstOrDefault(i => Identifier(Kid(i, "Identifier"))?.SameState(newItem) == true);
                        tr.Changes.Add(new IdxChange
                        {
                            NewItem = newItem,
                            Predecessor = Identifier(Kid(c, "PredecessorItem")),
                            Deleted = Kids(c, "DeletedInstanceName").Select(d => Txt(d, "ObjectName") ?? d.Value.Trim()).ToList(),
                            Description = Txt(c, "Description"),
                            Key = item == null ? null : PropValue(Props(item), "KICAD_OBJECT"),
                            Name = item == null ? null : Txt(item, "Name"),
                        });
                    }
                    msg.Transactions.Add(tr);
                }
            return msg;
        }

        /// <summary>What an assembly item is: its GeometryType, else the 3.0 properties, else its third object (idx.ts classify).</summary>
        string Classify(XElement item)
        {
            var gt = (Attr(item, "geometryType") ?? Attr(item, "GeometryType") ?? "").ToUpperInvariant();
            var inst = Kid(item, "ItemInstance");
            var props = Props(item, inst);
            if (gt == "BOARD_OUTLINE" || PropValue(props, "TYPE")?.ToUpperInvariant() == "BOARDOUTLINE") return "board";
            if (gt.StartsWith("COMPONENT")) return "component";
            if (gt.StartsWith("HOLE_") || gt == "VIA" || gt == "FILLED_VIA") return "hole";
            if (gt == "COPPER_AREA" || gt == "COPPER_PAD" || gt == "COPPER_TRACE") return "copper";
            if (gt.StartsWith("KEEPOUT_")) return "keepout";
            if (gt.StartsWith("KEEPIN_")) return "keepin";
            if (gt == "LAYER_STACKUP") return "stackup";
            if (gt.StartsWith("LAYER_")) return "layer";
            var key = PropValue(props, "KICAD_OBJECT");
            var third = ShapeOf(Ref(Txt(inst, "Item"))).Third;
            switch (third?.Name.LocalName)
            {
                case "AssemblyComponent": return "component";
                case "InterStratumFeature": return "hole";
                case "KeepOut": return "keepout";
                case "KeepIn": return "keepin";
                case "Stratum":
                    return Txt(Ref(Txt(third, "StratumTechnology")), "LayerPurpose") != null ? "copper" : "board";
                case "FunctionalItemShape":
                {
                    var layer = PropValue(props, "MAPPED_LAYER") ?? Txt(Kid(inst, "InstanceUserAreaLayerName"), "ObjectName");
                    return Txt(third, "FunctionalItemShapeType") == "UserArea" && KicadLayer(layer) != null ? "copper" : "other";
                }
            }
            // An item with no instances (a deletion's new state): its key says what it was
            if (key == "board") return "board";
            if (key?.StartsWith("component:") == true) return "component";
            if (key?.StartsWith("hole:") == true) return "hole";
            if (key?.StartsWith("copper:") == true || key?.StartsWith("fill:") == true) return "copper";
            if (key?.StartsWith("keepout:") == true) return "keepout";
            return "other";
        }

        IdxObject Parse(XElement item, string kind, IdxId id)
        {
            var inst = Kid(item, "ItemInstance");
            var props = Props(item, inst);
            var single = Ref(Txt(inst, "Item"));
            IdxObject o;
            switch (kind)
            {
                case "board": o = ParseBoard(item, props); break;
                case "component": o = ParseComponent(item, inst, single, props); break;
                case "hole": o = ParseHole(item, inst, single, props); break;
                case "copper": o = ParseCopper(item, inst, single, props); break;
                case "keepout":
                case "keepin": o = ParseKeepout(item, inst, single, props, kind == "keepin"); break;
                default: return null;
            }
            o.Id = id;
            o.Name = Txt(item, "Name");
            o.GeometryType = Attr(item, "geometryType") ?? Attr(item, "GeometryType");
            o.InstanceName = Txt(Kid(inst, "InstanceName"), "ObjectName");
            o.Key = PropValue(props, "KICAD_OBJECT");
            foreach (var kv in props) o.Props.Add(new Prop(kv.Key, Kid(kv.Value, "Value")?.Value ?? ""));
            return o;
        }

        BoardObj ParseBoard(XElement item, Dictionary<string, XElement> props)
        {
            var g = GeometryOf(item);
            var b = new BoardObj { Outline = Geo.RegionsOf(g.Solids, g.Cuts) };
            b.Thickness = PropLen(props, "THICKNESS") ?? (g.Lower.HasValue && g.Upper.HasValue ? Math.Abs(g.Upper.Value - g.Lower.Value) : 0);
            return b;
        }

        List<LayerInfo> LayersOf(XElement stackup, List<XElement> layerItems, BoardObj board)
        {
            var layers = new List<LayerInfo>();
            LayerInfo Info(string name, XElement layerItem, params XElement[] ns)
            {
                var p = Props(ns);
                return new LayerInfo
                {
                    Name = name,
                    LayerType = PropValue(p, "LayerType") ?? PropValue(p, "LayerPurpose"),
                    GeometryType = Attr(layerItem, "geometryType") ?? Attr(layerItem, "GeometryType"),
                    Lower = PropLen(p, "LowerBound") ?? 0,
                    Upper = PropLen(p, "UpperBound") ?? 0,
                    Material = PropValue(p, "MATERIAL"),
                };
            }
            if (stackup != null)
            {
                board.StackupId = Identifier(Kid(stackup, "Identifier"));
                // Bounds on the stackup's instances first, then on the layer items (§4.2)
                foreach (var inst in Kids(stackup, "ItemInstance"))
                {
                    var li = Ref(Txt(inst, "Item"));
                    var name = Txt(Kid(inst, "InstanceName"), "ObjectName") ?? Txt(li, "Name");
                    layers.Add(Info(name, li, inst, li));
                }
            }
            else
                layers.AddRange(layerItems.Select(li => Info(Txt(li, "Name"), li, li)));
            return layers;
        }

        ComponentObj ParseComponent(XElement item, XElement inst, XElement single, Dictionary<string, XElement> props)
        {
            var c = new ComponentObj
            {
                Ref = Txt(inst, "Name") ?? PropValue(props, "REFDES"),
                Kiid = PropValue(props, "KIID"),
                Placement = Transform(Kid(inst, "Transformation")),
                ZOffset = Number(Attr(inst, "zOffset")) ?? 0,
            };
            var on = Txt(Kid(item, "AssembleToName"), "ObjectName") ?? "";
            c.BottomByName = c.Placement.Det > 0 && Regex.IsMatch(on, @"^B\.|BOTTOM|SECONDARY", RegexOptions.IgnoreCase);
            // The package: a single item, or (rarely) an assembly of one
            while (single != null && Txt(single, "ItemType") == "assembly")
            {
                var i = Kid(single, "ItemInstance");
                c.Placement = Transform(Kid(i, "Transformation")).Then(c.Placement);
                single = Ref(Txt(i, "Item"));
            }
            if (single != null)
            {
                c.PackageId = Identifier(Kid(single, "Identifier"));
                c.PackageName = Txt(Kid(single, "PackageName"), "ObjectName") ?? Txt(single, "Name");
                c.PackageDescription = Txt(single, "Description");
                var pp = Props(single);
                foreach (var kv in pp) c.PackageProps.Add(new Prop(kv.Key, Kid(kv.Value, "Value")?.Value ?? ""));
                var g = new Geometry();
                AddShape(g, single, Affine.Identity);
                c.Outline = Geo.RegionsOf(g.Solids, g.Cuts);
                var h = PropLen(pp, "HEIGHT") ?? PropLen(props, "HEIGHT");
                c.Height = h ?? (g.Lower.HasValue && g.Upper.HasValue ? Math.Abs(g.Upper.Value - g.Lower.Value) : 1);
                if (c.Height <= 0) c.Height = 1;
                var m3d = Ref(Txt(single, "EDMD3DModel"));
                if (m3d != null)
                    c.Model = new Model3dRef
                    {
                        Identifier = Txt(m3d, "ModelIdentifier"),
                        Location = Txt(m3d, "ModelLocation"),
                        Format = Txt(m3d, "MCADFormat"),
                        Matrix = Transform3(Kid(m3d, "Transformation")),
                    };
            }
            return c;
        }

        HoleObj ParseHole(XElement item, XElement inst, XElement single, Dictionary<string, XElement> props)
        {
            var gt = (Attr(item, "geometryType") ?? Attr(item, "GeometryType") ?? "").ToUpperInvariant();
            var h = new HoleObj
            {
                Placement = Transform(Kid(inst, "Transformation")),
                Padstack = PropValue(props, "PADSTACK") ?? Txt(Kid(single, "PackageName"), "ObjectName"),
                PadstackId = Identifier(Kid(single, "Identifier")),
                Owner = PropValue(props, "ICMIDX_ATTRIBUTE_HOLE_ASSOCIATED_PART") ?? PropValue(props, "Associated part"),
            };
            var shape = ShapeOf(single);
            h.FeatureType = Txt(shape.Third, "InterStratumFeatureType");
            h.ShapeElementType = shape.Elements.Select(e => Txt(e, "ShapeElementType")).FirstOrDefault();
            h.Via = gt == "VIA" || gt == "FILLED_VIA" || h.FeatureType == "Via" || h.FeatureType == "FilledVia";
            h.Plated = h.Via || (h.FeatureType ?? gt).IndexOf("Plated", StringComparison.OrdinalIgnoreCase) >= 0 && gt != "HOLE_NON_PLATED" && gt != "HOLE_NONPLATED_MILLED" && h.FeatureType != "Cutout";
            var g = new Geometry();
            AddShape(g, single, Affine.Identity);
            h.Loops.AddRange(g.Solids.Concat(g.Cuts));
            h.Strokes.AddRange(g.Strokes);
            return h;
        }

        CopperObj ParseCopper(XElement item, XElement inst, XElement single, Dictionary<string, XElement> props)
        {
            var gt = (Attr(item, "geometryType") ?? Attr(item, "GeometryType") ?? "").ToUpperInvariant();
            var g = GeometryOf(item);
            var shape = ShapeOf(single);
            var c = new CopperObj
            {
                Layer = KicadLayer(PropValue(props, "KICAD_LAYER")) ?? KicadLayer(Txt(Kid(item, "AssembleToName"), "ObjectName")) ??
                        KicadLayer(Txt(Kid(inst, "InstanceUserAreaLayerName"), "ObjectName")) ?? KicadLayer(PropValue(props, "MAPPED_LAYER")),
                Regions = Geo.RegionsOf(g.Solids, g.Cuts),
                Strokes = g.Strokes,
                KicadClass = PropValue(props, "KICAD_CLASS"),
                UserArea = shape.Third?.Name.LocalName == "FunctionalItemShape",
            };
            if (g.Lower.HasValue && g.Upper.HasValue) { c.Lower = g.Lower.Value; c.Upper = g.Upper.Value; c.HasBounds = true; }
            // The net: the NET property, else NET=(name) in a ShapeElement Description (§7.3)
            var net = PropValue(props, "NET");
            if (net != null) c.Net = Regex.Replace(net, @"^\(?""?|""?\)?$", "");
            else
                foreach (var d in g.Descriptions)
                {
                    var m = Regex.Match(d, @"NET=\(?""?([^)"",]*)");
                    if (m.Success) { c.Net = m.Groups[1].Value; break; }
                }
            c.Pin = g.Descriptions.Select(d => Regex.Match(d, @"PIN_NUMBER=(.+)$")).FirstOrDefault(m => m.Success)?.Groups[1].Value.Trim();
            var purpose = Txt(Ref(Txt(shape.Third, "StratumTechnology")), "LayerPurpose");
            var area = gt == "COPPER_AREA" || (gt == "" && (purpose == "PowerOrGround" || c.UserArea));
            if (gt == "") c.GeometryType = area ? "COPPER_AREA" : purpose == "LandsOnly" ? "COPPER_PAD" : "COPPER_TRACE";
            var key = PropValue(props, "KICAD_OBJECT") ?? "";
            c.IsEditable = area && PropValue(props, "KICAD_READONLY") != "true" && !key.StartsWith("fill:") && c.Strokes.Count == 0;
            return c;
        }

        KeepoutObj ParseKeepout(XElement item, XElement inst, XElement single, Dictionary<string, XElement> props, bool keepIn)
        {
            var g = GeometryOf(item);
            var third = ShapeOf(single).Third;
            var k = new KeepoutObj
            {
                KeepIn = keepIn,
                Purposes = Kids(third, "Purpose").Select(p => p.Value.Trim()).ToList(),
                Layers = PropValue(props, "KICAD_LAYERS"),
                Side = PropValue(props, "SIDE"),
                KicadName = PropValue(props, "KICAD_NAME"),
                Lower = g.Lower,
                Upper = g.Upper,
                Outline = Geo.RegionsOf(g.Solids, g.Cuts),
            };
            return k;
        }
    }
}
