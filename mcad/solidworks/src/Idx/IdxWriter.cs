using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Xml;

namespace SharedCopper.SolidWorks.Idx
{
    /// <summary>
    /// Writes the add-in's IDX 4.5 messages in server/src/mcad/idx.ts's dialect: 4.0 namespaces, the traditional
    /// hierarchy plus geometryType, full items (IsSelfContained), outlines as CompositeCurves sharing points (outer
    /// CCW, each hole its own inverted shape element), copper areas as a Stratum with LayerPurpose PowerOrGround.
    /// </summary>
    public sealed class IdxWriter
    {
        /// <summary>The SystemScope of objects the add-in makes (a copper area drawn in SolidWorks).</summary>
        public const string AddInScope = "SHAREDCOPPER_SOLIDWORKS";
        public const string ServerScope = "SHAREDCOPPER";
        /// <summary>The add-in's version (not AddIn.Version: that would load xCAD, which this code doesn't need).</summary>
        public static string Version => typeof(IdxWriter).Assembly.GetName().Version.ToString();

        sealed class X
        {
            public string Name;
            public List<KeyValuePair<string, string>> Attrs = new List<KeyValuePair<string, string>>();
            public List<object> Kids = new List<object>();
        }

        static X E(string name, object attrs, params object[] kids)
        {
            var x = new X { Name = name };
            if (attrs is IEnumerable<KeyValuePair<string, string>> a) x.Attrs.AddRange(a.Where(kv => kv.Value != null));
            void Add(object k)
            {
                if (k == null || k is bool) return;
                if (k is string || k is X) x.Kids.Add(k);
                else if (k is System.Collections.IEnumerable e) foreach (var i in e) Add(i);
            }
            foreach (var k in kids) Add(k);
            return x;
        }

        static Dictionary<string, string> A(params string[] kv)
        {
            var d = new Dictionary<string, string>();
            for (var i = 0; i + 1 < kv.Length; i += 2) if (kv[i + 1] != null) d[kv[i]] = kv[i + 1];
            return d;
        }

        static X Value(string name, string v, Dictionary<string, string> attrs = null) => E(name, attrs, E("property:Value", null, v));
        static X Length(string name, double mm) => Value(name, Geo.Fmt(mm), A("xsi:type", "property:EDMDLengthProperty"));
        static X Logic(string name, bool v) => Value(name, v ? "true" : "false");
        static X EName(string name, string objectName, string scope = ServerScope) =>
            E(name, A("xsi:type", "foundation:EDMDName"), E("foundation:SystemScope", null, scope), E("foundation:ObjectName", null, objectName));
        static X Up(string key, string v) =>
            E("foundation:UserProperty", A("xsi:type", "property:EDMDUserSimpleProperty"), EName("property:Key", key), E("property:Value", null, v ?? ""));
        static X Ident(IdxId t, string name = "pdm:Identifier") =>
            E(name, A("xsi:type", "foundation:EDMDIdentifier"),
                E("foundation:SystemScope", null, t.Scope), E("foundation:Number", null, t.Number),
                E("foundation:Version", null, t.Version), E("foundation:Revision", null, t.Revision),
                E("foundation:Sequence", null, string.IsNullOrEmpty(t.Sequence) ? "0" : t.Sequence));

        readonly List<X> _body = new List<X>();
        readonly HashSet<string> _scopes = new HashSet<string> { ServerScope };
        readonly Dictionary<string, int> _counters = new Dictionary<string, int>();
        readonly Dictionary<string, string> _shared = new Dictionary<string, string>();

        string Add(string prefix, string name, string type, Dictionary<string, string> attrs, params object[] kids)
        {
            _counters.TryGetValue(prefix, out var n);
            _counters[prefix] = ++n;
            var id = $"{prefix}_{n}";
            var a = new Dictionary<string, string> { ["id"] = id };
            if (type != null) a["xsi:type"] = type;
            if (attrs != null) foreach (var kv in attrs) a[kv.Key] = kv.Value;
            _body.Add(E(name, a, kids));
            return id;
        }

        // ---- Curves

        string Point(Pt p) => Add("PT", "foundation:CartesianPoint", "d2:EDMDCartesianPoint", null, Length("d2:X", p.X), Length("d2:Y", p.Y));

        string LoopCurve(Loop l)
        {
            if (l.IsCircle)
                return Add("CC", "foundation:CircleCenter", "d2:EDMDCircleCenter", null, E("d2:Center", null, Point(l.Center)), Length("d2:Diameter", 2 * l.Radius));
            var ids = l.Segs.Select(s => Point(s.A)).ToList();
            var curves = new List<string>();
            var run = new List<string>();
            void Flush()
            {
                if (run.Count > 1) curves.Add(Add("PL", "foundation:PolyLine", "d2:EDMDPolyLine", null, run.Select(p => E("d2:Point", null, p))));
                run = new List<string>();
            }
            for (var i = 0; i < l.Segs.Count; i++)
            {
                var a = ids[i];
                var b = ids[(i + 1) % ids.Count];
                if (l.Segs[i].Sweep == 0)
                {
                    if (run.Count == 0) run.Add(a);
                    run.Add(b);
                    continue;
                }
                Flush();
                curves.Add(Add("ARC", "foundation:Arc", "d2:EDMDArc", null, E("d2:StartPoint", null, a), E("d2:EndPoint", null, b), Value("d2:IncludeAngle", Geo.Fmt(l.Segs[i].Sweep, 9))));
            }
            Flush();
            return Add("CMP", "foundation:CompositeCurve", "d2:EDMDCompositeCurve", null, curves.Select(c => E("d2:Curve", null, c)));
        }

        string CurveSet(IEnumerable<string> curves, double? lower, double? upper) =>
            Add("CS", "foundation:CurveSet2d", "d2:EDMDCurveSet2d", null,
                E("pdm:ShapeDescriptionType", null, "GeometricModel"),
                lower.HasValue ? Length("d2:LowerBound", lower.Value) : null,
                upper.HasValue ? Length("d2:UpperBound", upper.Value) : null,
                curves.Select(c => E("d2:DetailedGeometricModelElement", null, c)));

        string ShapeElement(string cs, bool inverted, string description = null) =>
            Add("SE", "foundation:ShapeElement", "pdm:EDMDShapeElement", null,
                description != null ? E("foundation:Description", null, description) : null,
                E("pdm:ShapeElementType", null, "FeatureShapeElement"),
                E("pdm:Inverted", null, inverted ? "true" : "false"),
                E("pdm:DefiningShape", null, cs));

        /// <summary>Each outer boundary filled, each hole its own inverted element (idx-reference.md §6.3).</summary>
        List<string> RegionElements(IEnumerable<Region> regions, double? lower, double? upper, string description = null)
        {
            var out_ = new List<string>();
            foreach (var r in regions)
            {
                out_.Add(ShapeElement(CurveSet(new[] { LoopCurve(Geo.Oriented(r.Outer, true)) }, lower, upper), false, description));
                foreach (var h in r.Holes) out_.Add(ShapeElement(CurveSet(new[] { LoopCurve(Geo.Oriented(h, false)) }, lower, upper), true, description));
            }
            return out_;
        }

        // ---- Items

        string Single(IdxId t, string shape, string name = null, string description = null, IEnumerable<X> props = null, string packageName = null, string model3d = null)
        {
            _scopes.Add(t.Scope);
            return Add("IT", "foundation:Item", "pdm:EDMDItem", null,
                name != null ? E("foundation:Name", null, name) : null,
                description != null ? E("foundation:Description", null, description) : null,
                props,
                E("pdm:ItemType", null, "single"),
                Ident(t),
                packageName != null ? EName("pdm:PackageName", packageName, t.Scope) : null,
                E("pdm:Shape", null, shape),
                model3d != null ? E("pdm:EDMD3DModel", null, model3d) : null);
        }

        static X Instance(string name, string instanceName, string scope, IEnumerable<X> props, string item, Affine t = null) =>
            E("pdm:ItemInstance", A("xsi:type", "pdm:EDMDItemInstance"),
                E("foundation:Name", null, name),
                props,
                EName("pdm:InstanceName", instanceName, scope),
                t == null ? null : E("pdm:Transformation", A("xsi:type", "pdm:EDMDTransformation"),
                    E("pdm:TransformationType", null, "d2"),
                    E("pdm:xx", null, Geo.Fmt(Geo.Snap(t.Xx), 12)), E("pdm:xy", null, Geo.Fmt(Geo.Snap(t.Xy), 12)),
                    E("pdm:yx", null, Geo.Fmt(Geo.Snap(t.Yx), 12)), E("pdm:yy", null, Geo.Fmt(Geo.Snap(t.Yy), 12)),
                    Length("pdm:tx", t.Tx), Length("pdm:ty", t.Ty)),
                E("pdm:Item", null, item));

        void Assembly(IdxObject o, string geometryType, string name, X instance, bool changed, string assembleTo = null, string referenceName = null)
        {
            _scopes.Add(o.Id.Scope);
            Add("IT", "foundation:Item", "pdm:EDMDItem", A("geometryType", geometryType, "IsAttributeChanged", changed ? "true" : null),
                E("foundation:Name", null, name),
                o.Key != null ? Up("KICAD_OBJECT", o.Key) : null,
                E("pdm:ItemType", null, "assembly"),
                Ident(o.Id),
                instance,
                referenceName != null ? EName("pdm:ReferenceName", referenceName) : null,
                assembleTo != null ? EName("pdm:AssembleToName", assembleTo) : null);
        }

        /// <summary>The instance properties an object carried, updated with ours (others' tools may have added theirs).</summary>
        static IEnumerable<X> PropsOf(IdxObject o, Dictionary<string, string> ours)
        {
            var seen = new HashSet<string> { "KICAD_OBJECT" };
            foreach (var kv in ours)
            {
                seen.Add(kv.Key);
                if (kv.Value != null) yield return Up(kv.Key, kv.Value);
            }
            foreach (var p in o.Props)
                if (seen.Add(p.Key)) yield return Up(p.Key, p.Value);
        }

        void Board(BoardObj b, bool changed)
        {
            var ses = RegionElements(b.Outline, 0, b.Thickness);
            var st = Add("ST", "foundation:Stratum", "pdm:EDMDStratum", null,
                ses.Select(s => E("pdm:ShapeElement", null, s)),
                E("pdm:StratumType", null, "DesignLayerStratum"),
                E("pdm:StratumSurfaceDesignation", null, "PrimarySurface"));
            var g = Single(new IdxId(b.Id.Scope, b.Id.Number + "/shape", b.Id.Seq) { Version = b.Id.Version, Revision = b.Id.Revision }, st, "PCB", "BOARD GEOMETRY");
            var props = PropsOf(b, new Dictionary<string, string> { ["TYPE"] = "BOARDOUTLINE", ["THICKNESS"] = Geo.Fmt(b.Thickness) });
            Assembly(b, "BOARD_OUTLINE", "PCB", Instance("PCB", b.InstanceName ?? "BoardOutline", b.Id.Scope, props, g), changed, referenceName: "PCB");
        }

        void Component(ComponentObj c, bool changed)
        {
            var key = PackageKey(c);
            if (!_shared.TryGetValue(key, out var pkg))
            {
                var ses = RegionElements(c.Outline, 0, c.Height);
                var ac = Add("AC", "foundation:AssemblyComponent", "pdm:EDMDAssemblyComponent", null,
                    ses.Select(s => E("pdm:ShapeElement", null, s)),
                    E("pdm:AssemblyComponentType", null, "Physical"));
                string m3d = null;
                if (c.Model != null)
                {
                    var m = c.Model.Matrix ?? new double[] { 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 };
                    var names = new[] { "x", "y", "z" };
                    m3d = Add("M3D", "foundation:Model3D", "pdm:EDMD3DModel", null,
                        E("pdm:ModelIdentifier", null, c.Model.Identifier),
                        c.Model.Location != null ? E("pdm:ModelLocation", null, c.Model.Location) : null,
                        E("pdm:MCADFormat", null, c.Model.Format ?? "STEP"),
                        E("pdm:Transformation", A("xsi:type", "pdm:EDMDTransformation"),
                            E("pdm:TransformationType", null, "d3"),
                            names.SelectMany((a, i) => names.Select((bb, j) => E($"pdm:{a}{bb}", null, Geo.Fmt(Geo.Snap(m[i * 4 + j]), 12)))),
                            names.Select((a, i) => Length($"pdm:t{a}", m[i * 4 + 3]))));
                }
                var pid = c.PackageId ?? new IdxId(ServerScope, $"package:{c.PackageName}");
                var pprops = new Dictionary<string, string> { ["HEIGHT"] = Geo.Fmt(c.Height) };
                var pp = c.PackageProps.Where(p => p.Key != "HEIGHT").Select(p => Up(p.Key, p.Value)).Prepend(Up("HEIGHT", pprops["HEIGHT"]));
                pkg = Single(pid, ac, c.PackageName, c.PackageDescription ?? "ELECTRIC COMPONENT GEOMETRY", pp, c.PackageName, m3d);
                _shared[key] = pkg;
            }
            // Bottom by AssembleToName (det +1, seen from below) is written as IDX's own bottom form, det -1
            var place = c.BottomByName ? Affine.Placement(-c.Placement.AngleDeg, true, c.Placement.Tx, c.Placement.Ty) : c.Placement;
            var props = PropsOf(c, new Dictionary<string, string> { ["REFDES"] = c.Ref, ["SIDE"] = c.Bottom ? "BOTTOM" : "TOP" });
            Assembly(c, "COMPONENT", c.Ref, Instance(c.Ref, c.InstanceName ?? c.Ref, c.Id.Scope, props, pkg, place), changed);
        }

        static string PackageKey(ComponentObj c) => (c.PackageId?.ToString() ?? c.PackageName) + "|" + Geo.Fmt(c.Height);

        void Copper(CopperObj c, bool changed)
        {
            var desc = string.IsNullOrEmpty(c.Net) ? null : $"NET=({c.Net})";
            var ses = RegionElements(c.Regions, c.HasBounds ? c.Lower : (double?)null, c.HasBounds ? c.Upper : (double?)null, desc);
            var position = c.Layer.StartsWith("F.") ? "Primary" : c.Layer.StartsWith("B.") ? "Secondary" : "Internal";
            var sttKey = "stt:" + position;
            if (!_shared.TryGetValue(sttKey, out var stt))
            {
                stt = Add("STT", "foundation:StratumTechnology", "pdm:EDMDStratumTechnology", null,
                    E("pdm:TechnologyType", null, "Design"), E("pdm:LayerPurpose", null, "PowerOrGround"), E("pdm:LayerPositionType", null, position));
                _shared[sttKey] = stt;
            }
            var shape = Add("ST", "foundation:Stratum", "pdm:EDMDStratum", null,
                ses.Select(s => E("pdm:ShapeElement", null, s)),
                E("pdm:StratumTechnology", null, stt),
                E("pdm:StratumType", null, "DesignLayerStratum"),
                E("pdm:StratumSurfaceDesignation", null, c.Layer.StartsWith("B.") ? "SecondarySurface" : "PrimarySurface"));
            var g = Single(new IdxId(c.Id.Scope, c.Id.Number + "/shape", c.Id.Seq) { Version = c.Id.Version, Revision = c.Id.Revision }, shape, description: "COPPER AREA GEOMETRY");
            var side = c.Layer.StartsWith("F.") ? "TOP" : c.Layer.StartsWith("B.") ? "BOTTOM" : "INNER";
            var mapped = c.Layer == "F.Cu" ? "ETCH_TOP" : c.Layer == "B.Cu" ? "ETCH_BOTTOM" : "ETCH_IN" + c.Layer.Substring(2).Replace(".Cu", "");
            var props = PropsOf(c, new Dictionary<string, string>
            {
                ["SIDE"] = side, ["MAPPED_LAYER"] = mapped, ["KICAD_LAYER"] = c.Layer,
                ["NET"] = string.IsNullOrEmpty(c.Net) ? null : c.Net,
            });
            Assembly(c, "COPPER_AREA", "Copper Area", Instance("Copper Area", c.InstanceName ?? c.Key ?? c.Id.Number, c.Id.Scope, props, g), changed, assembleTo: c.Layer);
        }

        void Keepout(KeepoutObj k, bool changed)
        {
            var purposes = k.Purposes.Count > 0 ? k.Purposes : new List<string> { "Other" };
            var ses = RegionElements(k.Outline, k.Lower, k.Upper);
            var shape = Add("KO", k.KeepIn ? "foundation:KeepIn" : "foundation:KeepOut", k.KeepIn ? "pdm:EDMDKeepIn" : "pdm:EDMDKeepOut", null,
                ses.Select(s => E("pdm:ShapeElement", null, s)),
                purposes.Select(p => E("pdm:Purpose", null, p)));
            var type = TypeOf(purposes[0], k.KeepIn);
            var g = Single(new IdxId(k.Id.Scope, k.Id.Number + "/shape", k.Id.Seq) { Version = k.Id.Version, Revision = k.Id.Revision }, shape, description: $"{type} GEOMETRY");
            var props = PropsOf(k, new Dictionary<string, string>
            {
                ["TYPE"] = type, ["SIDE"] = k.Side, ["KICAD_LAYERS"] = k.Layers, ["KICAD_NAME"] = k.KicadName,
            });
            var gt = k.GeometryType ?? $"{(k.KeepIn ? "KEEPIN" : "KEEPOUT")}_AREA_{GeometrySuffix(purposes[0])}";
            Assembly(k, gt, k.KicadName ?? k.Name ?? "Keepout", Instance(k.KicadName ?? k.Name ?? "Keepout", k.InstanceName ?? k.Key ?? k.Id.Number, k.Id.Scope, props, g), changed);
        }

        static string GeometrySuffix(string purpose) =>
            purpose == "Route" ? "ROUTING" : purpose == "Via" ? "VIA" : purpose == "ComponentPlacement" ? "COMPONENT" : purpose == "TestPoint" ? "TESTPOINT" : "OTHER";

        static string TypeOf(string purpose, bool keepIn) =>
            keepIn ? (purpose == "ComponentPlacement" ? "PLACE OUTLINE" : "ROUTE OUTLINE")
            : purpose == "Route" ? "ROUTE OBSTRUCT" : purpose == "Via" ? "VIA OBSTRUCT" : purpose == "ComponentPlacement" ? "PLACE OBSTRUCT" : "OTHER OBSTRUCT";

        void Object(IdxObject o, bool changed)
        {
            switch (o)
            {
                case BoardObj b: Board(b, changed); break;
                case ComponentObj c: Component(c, changed); break;
                case CopperObj c: Copper(c, changed); break;
                case KeepoutObj k: Keepout(k, changed); break;
                default: throw new InvalidOperationException($"{o.Label} is read-only in MCAD");
            }
        }

        /// <summary>A deleted object's next state: its assembly with no instances (idx-reference.md §5.1).</summary>
        void EmptyAssembly(IdxObject o, IdxId next)
        {
            _scopes.Add(next.Scope);
            Add("IT", "foundation:Item", "pdm:EDMDItem", A("IsAttributeChanged", "true"),
                o.Key != null ? Up("KICAD_OBJECT", o.Key) : null, E("pdm:ItemType", null, "assembly"), Ident(next));
        }

        // ---- Messages

        /// <summary>The header times IDX writes (toISOString: milliseconds and Z).</summary>
        public static string Iso(DateTime utc) => utc.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", System.Globalization.CultureInfo.InvariantCulture);

        string Document(string description, string by, string created, string modified, bool selfContained, X pi)
        {
            var ns = new Dictionary<string, string>();
            foreach (var p in new[] { ("foundation", "foundation"), ("pdm", "pdm"), ("d2", "geometry.d2"), ("property", "property"), ("computational", "computational"), ("administration", "administration") })
                ns["xmlns:" + p.Item1] = $"http://www.prostep.org/ecad-mcad/edmd/4.0/{p.Item2}";
            ns["xmlns:xsi"] = "http://www.w3.org/2001/XMLSchema-instance";
            var header = E("foundation:Header", A("xsi:type", "foundation:EDMDHeader"),
                description != null ? E("foundation:Description", null, description) : null,
                Up("IDX_VERSION", "4.5"),
                E("foundation:CreatorName", null, by),
                E("foundation:CreatorCompany", null),
                E("foundation:CreatorSystem", null, "SOLIDWORKS"),
                E("foundation:PostProcessor", null, "SharedCopper SolidWorks add-in"),
                E("foundation:PostProcessorVersion", null, Version),
                E("foundation:System", null, AddInScope),
                E("foundation:Creator", null, "P1"),
                created != null ? E("foundation:CreationDateTime", null, created) : null,
                modified != null ? E("foundation:ModifiedDateTime", null, modified) : null,
                E("foundation:GlobalUnitLength", null, "UNIT_MM"),
                E("foundation:IsSelfContained", null, selfContained ? "true" : "false"));
            _scopes.Add(AddInScope);
            var support = _scopes.OrderBy(s => s == ServerScope ? "" : s, StringComparer.Ordinal)
                .Select(s => E("foundation:System", A("id", s, "xsi:type", "foundation:EDMDSystem"),
                    E("foundation:GlobalName", null, s == ServerScope ? "SharedCopper" : s == AddInScope ? "SharedCopper SolidWorks add-in" : s)))
                .Concat(new[]
                {
                    E("foundation:Person", A("id", "P1", "xsi:type", "administration:EDMDPerson"), E("administration:SurName", null, by)),
                    E("foundation:UnitLength", A("id", "UNIT_MM", "xsi:type", "property:EDMDUnitLength"), E("property:Fundamental", null, "mm")),
                }).ToList();
            var root = E("foundation:EDMDDataSet", ns, header, E("foundation:Body", A("xsi:type", "foundation:EDMDDataSetBody"), support, _body), pi);
            var sb = new StringBuilder("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
            Serialize(root, "", sb);
            return sb.ToString();
        }

        static string Esc(string s, bool attr)
        {
            var sb = new StringBuilder();
            foreach (var ch in s)
            {
                if (ch < 0x20 && ch != '\t' && ch != '\n' && ch != '\r' || ch == '￾' || ch == '￿') continue;
                sb.Append(ch == '&' ? "&amp;" : ch == '<' ? "&lt;" : ch == '>' ? "&gt;" : attr && ch == '"' ? "&quot;" : ch.ToString());
            }
            return sb.ToString();
        }

        static void Serialize(X e, string indent, StringBuilder sb)
        {
            var open = "<" + e.Name + string.Concat(e.Attrs.Select(kv => $" {kv.Key}=\"{Esc(kv.Value, true)}\""));
            if (e.Kids.Count == 0) sb.Append(indent).Append(open).Append("/>\n");
            else if (e.Kids.All(k => k is string)) sb.Append(indent).Append(open).Append('>').Append(Esc(string.Concat(e.Kids), false)).Append("</").Append(e.Name).Append(">\n");
            else
            {
                sb.Append(indent).Append(open).Append(">\n");
                foreach (var k in e.Kids.OfType<X>()) Serialize(k, indent + "  ", sb);
                sb.Append(indent).Append("</").Append(e.Name).Append(">\n");
            }
        }

        /// <summary>One change in a proposal: the object's new state (null: deleted) and the state it replaces (null: new).</summary>
        public sealed class Edit
        {
            public IdxObject Now;
            public IdxObject Before;
        }

        /// <summary>
        /// A change proposal (SendChanges, idx-reference.md §5.1): one transaction per object; an edit's NewItem is the
        /// same identifier at Sequence + 1 with the old state as PredecessorItem; a new object starts at Sequence 0; a
        /// deletion is its next state with no instances, naming the removed instance. Edit.Now's Id must already be
        /// the new state. The proposal's id is its ModifiedDateTime (the answer copies it).
        /// </summary>
        public static string Proposal(IEnumerable<Edit> edits, string by, string created, string modified, string comment)
        {
            var w = new IdxWriter();
            var transactions = new List<X>();
            foreach (var e in edits)
            {
                var items = new List<X>();
                if (e.Now != null)
                {
                    w.Object(e.Now, true);
                    items.Add(E("computational:Change", null,
                        Ident(e.Now.Id, "computational:NewItem"),
                        e.Before != null ? Ident(e.Before.Id, "computational:PredecessorItem") : null));
                }
                else
                {
                    var next = e.Before.Id.WithSequence(e.Before.Id.Seq + 1);
                    w.EmptyAssembly(e.Before, next);
                    items.Add(E("computational:Change", null,
                        Ident(next, "computational:NewItem"),
                        Ident(e.Before.Id, "computational:PredecessorItem"),
                        EName("computational:DeletedInstanceName", e.Before.InstanceName ?? e.Before.Key ?? e.Before.Id.Number, e.Before.Id.Scope)));
                }
                transactions.Add(E("computational:Changes", A("xsi:type", "computational:EDMDTransaction"), items));
            }
            return w.Document(comment, by, created, modified, true,
                E("foundation:ProcessInstruction", A("xsi:type", "computational:EDMDProcessInstructionSendChanges"),
                    E("computational:Actor", null, "P1"), transactions));
        }

        /// <summary>
        /// The answer to a proposal (idx-reference.md §5.3): its change list as sent, each item answered by a stub
        /// with its identifier and Accept, one value per transaction; header times copied from the proposal.
        /// </summary>
        public static string Answer(IdxMessage proposal, IList<bool> acceptPerTransaction, IList<string> comments, string by)
        {
            var w = new IdxWriter();
            var transactions = new List<X>();
            for (var i = 0; i < proposal.Transactions.Count; i++)
            {
                var tr = proposal.Transactions[i];
                var ok = i < acceptPerTransaction.Count && acceptPerTransaction[i] && tr.Changes.Count > 0;
                var comment = comments != null && i < comments.Count ? comments[i] : null;
                var changes = new List<X>();
                foreach (var c in tr.Changes)
                {
                    w._scopes.Add(c.NewItem.Scope);
                    w.Add("IT", "foundation:Item", "pdm:EDMDItem", null,
                        c.Name != null ? E("foundation:Name", null, c.Name) : null,
                        c.Key != null ? Up("KICAD_OBJECT", c.Key) : null,
                        E("pdm:ItemType", null, "assembly"),
                        Ident(c.NewItem),
                        Logic("pdm:Accept", ok));
                    changes.Add(E("computational:Change", null,
                        Ident(c.NewItem, "computational:NewItem"),
                        c.Predecessor != null ? Ident(c.Predecessor, "computational:PredecessorItem") : null,
                        c.Deleted.Select(n => EName("computational:DeletedInstanceName", n, c.Predecessor?.Scope ?? c.NewItem.Scope))));
                }
                var description = comment ?? tr.Description;
                transactions.Add(E("computational:Changes", A("xsi:type", "computational:EDMDTransaction"),
                    description != null ? E("foundation:Description", null, description) : null, changes));
            }
            return w.Document(null, by, proposal.Created, proposal.Modified, false,
                E("foundation:ProcessInstruction", A("xsi:type", "computational:EDMDProcessInstructionSendChanges"),
                    E("computational:Actor", null, "P1"), transactions));
        }
    }
}
