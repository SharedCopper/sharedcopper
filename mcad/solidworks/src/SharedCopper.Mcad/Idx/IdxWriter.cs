// SPDX-License-Identifier: AGPL-3.0-or-later
//
// IDX messages the MCAD side sends (docs/design/idx-reference.md §4, §5): its change proposals and its answers to
// SharedCopper's. Written as the server writes them (server/src/mcad/idx.ts Writer): IDX 4.5 with 4.0 namespaces,
// the traditional hierarchy plus geometryType, document-local ids in the order written, full items, one transaction
// per object. Deterministic: the same input writes the same bytes.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Xml;
using System.Xml.Linq;

namespace SharedCopper.Mcad.Idx;

/// <summary>One object's change as this side proposes it: @p Now null removes @p Before; @p Before null adds
/// @p Now under its own identifier. @p Next: the new state's identifier (default: Before's at Sequence+1).</summary>
public sealed record OutgoingChange(McadObject? Before, McadObject? Now, IdxTuple? Next = null)
{
    public McadObject Object => Now ?? Before ?? throw new InvalidOperationException("a change has an object");

    public IdxTuple NewItem => Before == null ? Now!.Id : Next ?? Before.Id.Next();
}

/// <summary>Who writes, and the design's creation time (the same in every file, ref §5.3).</summary>
public sealed record WriteContext(string By, string System, string? DesignCreated, DateTime At);

public static class IdxWriter
{
    /// <summary>This side's SystemScope: the creator of the items it adds (ref §2.1).</summary>
    public const string Scope = "SOLIDWORKS";

    private static readonly XNamespace Foundation = "http://www.prostep.org/ecad-mcad/edmd/4.0/foundation";
    private static readonly XNamespace Pdm = "http://www.prostep.org/ecad-mcad/edmd/4.0/pdm";
    private static readonly XNamespace D2 = "http://www.prostep.org/ecad-mcad/edmd/4.0/geometry.d2";
    private static readonly XNamespace Property = "http://www.prostep.org/ecad-mcad/edmd/4.0/property";
    private static readonly XNamespace Computational = "http://www.prostep.org/ecad-mcad/edmd/4.0/computational";
    private static readonly XNamespace Administration = "http://www.prostep.org/ecad-mcad/edmd/4.0/administration";
    private static readonly XNamespace Xsi = "http://www.w3.org/2001/XMLSchema-instance";

    public static string Iso(DateTime t) => t.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);

    /// <summary>A change proposal (SendChanges): one transaction per change. Returns its id (the header's
    /// ModifiedDateTime, which the answer copies) and its text.</summary>
    public static (string Id, string Text) WriteProposal(IReadOnlyList<OutgoingChange> changes, Design design, WriteContext ctx, string? comment = null)
    {
        var w = new Body(design);
        var transactions = new List<XElement>();
        foreach (var c in changes)
        {
            var o = c.Object;
            var items = new List<XElement>();
            if (c.Before == null)
            {
                // New: its own identifier, no predecessor
                w.Object(c.Now!, c.Now!.Id);
                items.Add(new XElement(Computational + "Change", Ident(c.Now!.Id, Computational + "NewItem")));
            }
            else
            {
                var next = c.NewItem;
                if (c.Now != null) w.Object(c.Now, next);
                else w.EmptyAssembly(next, c.Before.Key);
                items.Add(new XElement(
                    Computational + "Change",
                    Ident(next, Computational + "NewItem"),
                    Ident(c.Before.Id, Computational + "PredecessorItem"),
                    c.Now == null && c.Before.Instance != null ? Name(Computational + "DeletedInstanceName", c.Before.Instance, c.Before.Id.Scope) : null));
            }
            transactions.Add(new XElement(Computational + "Changes", Type("computational:EDMDTransaction"), items));
        }
        var id = Iso(ctx.At);
        var pi = new XElement(Foundation + "ProcessInstruction", Type("computational:EDMDProcessInstructionSendChanges"), new XElement(Computational + "Actor", "P1"), transactions);
        return (id, Document(w, ctx, comment ?? $"{design.Name} (SOLIDWORKS change)", ctx.DesignCreated ?? id, id, true, pi));
    }

    /// <summary>An answer to @p proposal (ref §5.3): a copy of its changes, each NewItem a stub carrying Accept,
    /// whole transactions accepted or rejected, and the proposal's header times.</summary>
    public static string WriteAnswer(IncomingProposal proposal, Func<IncomingTransaction, bool> accept, Func<IncomingTransaction, string?> comment, Design design, WriteContext ctx)
    {
        var w = new Body(design);
        var transactions = new List<XElement>();
        foreach (var tr in proposal.Transactions)
        {
            bool ok = tr.Changes.Count > 0 && accept(tr);
            var changes = new List<XElement>();
            foreach (var c in tr.Changes)
            {
                w.Scopes.Add(c.NewItem.Scope);
                w.Add("IT", Foundation + "Item", "pdm:EDMDItem", null, new XElement(Pdm + "ItemType", "assembly"), Ident(c.NewItem), Logic(Pdm + "Accept", ok));
                changes.Add(new XElement(
                    Computational + "Change",
                    Ident(c.NewItem, Computational + "NewItem"),
                    c.Predecessor != null ? Ident(c.Predecessor, Computational + "PredecessorItem") : null,
                    c.Deleted.Select(n => Name(Computational + "DeletedInstanceName", n, c.Predecessor?.Scope ?? c.NewItem.Scope))));
            }
            var description = comment(tr) ?? tr.Description;
            transactions.Add(new XElement(Computational + "Changes", Type("computational:EDMDTransaction"), description != null ? new XElement(Foundation + "Description", description) : null, changes));
        }
        var pi = new XElement(Foundation + "ProcessInstruction", Type("computational:EDMDProcessInstructionSendChanges"), new XElement(Computational + "Actor", "P1"), transactions);
        // Copied from the change answered: that is how the proposer matches the response (ref §5.3)
        return Document(w, ctx, $"{design.Name} (SOLIDWORKS response)", proposal.Created, proposal.Modified, false, pi);
    }

    // ---- Small builders

    private static XAttribute Type(string t) => new(Xsi + "type", t);

    private static XElement Value(XName name, string v, string? type = null) => new(name, type != null ? Type(type) : null, new XElement(Property + "Value", v));

    private static XElement Length(XName name, double mm) => Value(name, Geo.Fmt(mm), "property:EDMDLengthProperty");

    private static XElement Logic(XName name, bool v) => Value(name, v ? "true" : "false");

    private static XElement Name(XName name, string objectName, string scope) =>
        new(name, Type("foundation:EDMDName"), new XElement(Foundation + "SystemScope", scope), new XElement(Foundation + "ObjectName", objectName));

    private static XElement Up(string key, string v, string scope) =>
        new(Foundation + "UserProperty", Type("property:EDMDUserSimpleProperty"), Name(Property + "Key", key, scope), new XElement(Property + "Value", v));

    private static XElement Ident(IdxTuple t, XName? name = null) => new(
        name ?? Pdm + "Identifier",
        Type("foundation:EDMDIdentifier"),
        new XElement(Foundation + "SystemScope", t.Scope),
        new XElement(Foundation + "Number", t.Number),
        new XElement(Foundation + "Version", t.Version),
        new XElement(Foundation + "Revision", t.Revision),
        new XElement(Foundation + "Sequence", t.Sequence));

    private static string Document(Body w, WriteContext ctx, string description, string? created, string? modified, bool selfContained, XElement pi)
    {
        var header = new XElement(
            Foundation + "Header",
            Type("foundation:EDMDHeader"),
            new XElement(Foundation + "Description", description),
            Up("IDX_VERSION", "4.5", Scope),
            new XElement(Foundation + "CreatorName", ctx.By),
            new XElement(Foundation + "CreatorCompany"),
            new XElement(Foundation + "CreatorSystem", ctx.System),
            new XElement(Foundation + "PostProcessor", "SharedCopper for SOLIDWORKS"),
            new XElement(Foundation + "PostProcessorVersion", typeof(IdxWriter).Assembly.GetName().Version?.ToString() ?? "0"),
            new XElement(Foundation + "System", Scope),
            new XElement(Foundation + "Creator", "P1"),
            created != null ? new XElement(Foundation + "CreationDateTime", created) : null,
            modified != null ? new XElement(Foundation + "ModifiedDateTime", modified) : null,
            new XElement(Foundation + "GlobalUnitLength", "UNIT_MM"),
            new XElement(Foundation + "IsSelfContained", selfContained ? "true" : "false"));
        w.Scopes.Add(Scope);
        var support = w.Scopes.OrderBy(s => s == Scope ? 0 : 1).ThenBy(s => s, StringComparer.Ordinal)
            .Select(s => new XElement(Foundation + "System", new XAttribute("id", s), Type("foundation:EDMDSystem"), new XElement(Foundation + "GlobalName", s == Scope ? "SOLIDWORKS" : s == IdxReader.SharedCopperScope ? "SharedCopper" : s)))
            .Concat(new[]
            {
                new XElement(Foundation + "Person", new XAttribute("id", "P1"), Type("administration:EDMDPerson"), new XElement(Administration + "SurName", ctx.By)),
                new XElement(Foundation + "UnitLength", new XAttribute("id", "UNIT_MM"), Type("property:EDMDUnitLength"), new XElement(Property + "Fundamental", "mm")),
            });
        var root = new XElement(
            Foundation + "EDMDDataSet",
            new XAttribute(XNamespace.Xmlns + "foundation", Foundation),
            new XAttribute(XNamespace.Xmlns + "pdm", Pdm),
            new XAttribute(XNamespace.Xmlns + "d2", D2),
            new XAttribute(XNamespace.Xmlns + "property", Property),
            new XAttribute(XNamespace.Xmlns + "computational", Computational),
            new XAttribute(XNamespace.Xmlns + "administration", Administration),
            new XAttribute(XNamespace.Xmlns + "xsi", Xsi),
            header,
            new XElement(Foundation + "Body", Type("foundation:EDMDDataSetBody"), support, w.Elements),
            pi);
        var sb = new StringBuilder();
        var settings = new XmlWriterSettings { Indent = true, IndentChars = "  ", Encoding = new UTF8Encoding(false), NewLineChars = "\n", OmitXmlDeclaration = true };
        using (var xw = XmlWriter.Create(new StringWriter(sb, CultureInfo.InvariantCulture), settings)) root.WriteTo(xw);
        return "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n" + sb + "\n";
    }

    /// <summary>The Body being written: its elements, ids, and the SystemScopes its identifiers name.</summary>
    private sealed class Body
    {
        private readonly Dictionary<string, int> counters = new();
        private readonly Dictionary<string, string> shared = new();
        private readonly Design design;
        public List<XElement> Elements { get; } = new();
        public SortedSet<string> Scopes { get; } = new(StringComparer.Ordinal);

        public Body(Design design) => this.design = design;

        private string NextId(string prefix)
        {
            counters.TryGetValue(prefix, out var n);
            counters[prefix] = ++n;
            return $"{prefix}_{n}";
        }

        public string Add(string prefix, XName name, string type, IEnumerable<XAttribute>? attrs, params object?[] kids)
        {
            var id = NextId(prefix);
            Elements.Add(new XElement(name, new XAttribute("id", id), Type(type), attrs, kids));
            return id;
        }

        private string Point(Pt p) => Add("PT", Foundation + "CartesianPoint", "d2:EDMDCartesianPoint", null, Length(D2 + "X", p.X), Length(D2 + "Y", p.Y));

        /// <summary>A closed loop: a CircleCenter, or a CompositeCurve of PolyLines and Arcs sharing points, closing
        /// on the first point's id (ref §6.3).</summary>
        private string Loop(Loop l)
        {
            if (l.IsCircle)
                return Add("CC", Foundation + "CircleCenter", "d2:EDMDCircleCenter", null, new XElement(D2 + "Center", Point(l.CircleCentre!.Value)), Length(D2 + "Diameter", 2 * l.CircleRadius));
            var ids = l.Segs.Select(s => Point(s.A)).ToList();
            var curves = new List<string>();
            var run = new List<string>();
            void Flush()
            {
                if (run.Count > 1) curves.Add(Add("PL", Foundation + "PolyLine", "d2:EDMDPolyLine", null, run.Select(p => new XElement(D2 + "Point", p)).ToArray()));
                run.Clear();
            }
            for (int i = 0; i < l.Segs.Count; i++)
            {
                var s = l.Segs[i];
                string a = ids[i], b = ids[(i + 1) % ids.Count];
                if (s.Sweep == 0)
                {
                    if (run.Count == 0) run.Add(a);
                    run.Add(b);
                    continue;
                }
                Flush();
                curves.Add(Add("ARC", Foundation + "Arc", "d2:EDMDArc", null, new XElement(D2 + "StartPoint", a), new XElement(D2 + "EndPoint", b), Value(D2 + "IncludeAngle", Geo.Fmt(s.Sweep, 9))));
            }
            Flush();
            return Add("CMP", Foundation + "CompositeCurve", "d2:EDMDCompositeCurve", null, curves.Select(c => new XElement(D2 + "Curve", c)).ToArray());
        }

        private string CurveSet(string curve, double? lower, double? upper) => Add(
            "CS",
            Foundation + "CurveSet2d",
            "d2:EDMDCurveSet2d",
            null,
            new XElement(Pdm + "ShapeDescriptionType", "GeometricModel"),
            lower.HasValue ? Length(D2 + "LowerBound", lower.Value) : null,
            upper.HasValue ? Length(D2 + "UpperBound", upper.Value) : null,
            new XElement(D2 + "DetailedGeometricModelElement", curve));

        private string ShapeElement(string cs, bool inverted, string? description = null) => Add(
            "SE",
            Foundation + "ShapeElement",
            "pdm:EDMDShapeElement",
            null,
            description != null ? new XElement(Foundation + "Description", description) : null,
            new XElement(Pdm + "ShapeElementType", "FeatureShapeElement"),
            new XElement(Pdm + "Inverted", inverted ? "true" : "false"),
            new XElement(Pdm + "DefiningShape", cs));

        /// <summary>Each outer boundary filled, each hole its own inverted element (ref §6.3).</summary>
        private List<string> RegionElements(IEnumerable<Region> regions, double? lower, double? upper, string? description = null)
        {
            var out_ = new List<string>();
            foreach (var r in regions)
            {
                out_.Add(ShapeElement(CurveSet(Loop(r.Outer.Oriented(true)), lower, upper), false, description));
                foreach (var h in r.Holes) out_.Add(ShapeElement(CurveSet(Loop(h.Oriented(false)), lower, upper), true, description));
            }
            return out_;
        }

        private string Single(IdxTuple t, string shape, string? name = null, string? description = null, XElement[]? props = null, string? packageName = null)
        {
            Scopes.Add(t.Scope);
            return Add(
                "IT",
                Foundation + "Item",
                "pdm:EDMDItem",
                null,
                name != null ? new XElement(Foundation + "Name", name) : null,
                description != null ? new XElement(Foundation + "Description", description) : null,
                props,
                new XElement(Pdm + "ItemType", "single"),
                Ident(t),
                packageName != null ? Name(Pdm + "PackageName", packageName, t.Scope) : null,
                new XElement(Pdm + "Shape", shape));
        }

        private static XElement Instance(string name, string instanceName, string scope, IEnumerable<XElement> props, string item, Affine? m = null) => new(
            Pdm + "ItemInstance",
            Type("pdm:EDMDItemInstance"),
            new XElement(Foundation + "Name", name),
            props,
            Name(Pdm + "InstanceName", instanceName, scope),
            m.HasValue
                ? new XElement(
                    Pdm + "Transformation",
                    Type("pdm:EDMDTransformation"),
                    new XElement(Pdm + "TransformationType", "d2"),
                    new XElement(Pdm + "xx", Geo.Fmt(Geo.Snap(m.Value.Xx), 12)),
                    new XElement(Pdm + "xy", Geo.Fmt(Geo.Snap(m.Value.Xy), 12)),
                    new XElement(Pdm + "yx", Geo.Fmt(Geo.Snap(m.Value.Yx), 12)),
                    new XElement(Pdm + "yy", Geo.Fmt(Geo.Snap(m.Value.Yy), 12)),
                    Length(Pdm + "tx", m.Value.Tx),
                    Length(Pdm + "ty", m.Value.Ty))
                : null,
            new XElement(Pdm + "Item", item));

        private void Assembly(IdxTuple t, string? key, string geometryType, string name, XElement instance, string? assembleTo = null)
        {
            Scopes.Add(t.Scope);
            Add(
                "IT",
                Foundation + "Item",
                "pdm:EDMDItem",
                new[] { new XAttribute("geometryType", geometryType), new XAttribute("IsAttributeChanged", "true") },
                new XElement(Foundation + "Name", name),
                key != null ? Up("KICAD_OBJECT", key, Scope) : null,
                new XElement(Pdm + "ItemType", "assembly"),
                Ident(t),
                instance,
                assembleTo != null ? Name(Pdm + "AssembleToName", assembleTo, t.Scope) : null);
        }

        /// <summary>The new state of an object a change removes: its assembly with no instances (ref §5.1).</summary>
        public void EmptyAssembly(IdxTuple t, string? key)
        {
            Scopes.Add(t.Scope);
            Add("IT", Foundation + "Item", "pdm:EDMDItem", new[] { new XAttribute("IsAttributeChanged", "true") }, key != null ? Up("KICAD_OBJECT", key, Scope) : null, new XElement(Pdm + "ItemType", "assembly"), Ident(t));
        }

        public void Object(McadObject o, IdxTuple t)
        {
            switch (o)
            {
                case BoardObject b:
                    Board(b, t);
                    break;
                case ComponentObject c:
                    Component(c, t);
                    break;
                case CopperObject c:
                    Copper(c, t);
                    break;
                case KeepoutObject k:
                    Keepout(k, t);
                    break;
                default:
                    throw new InvalidOperationException($"{o.Kind} is read-only in MCAD: it can't be proposed");
            }
        }

        private void Board(BoardObject b, IdxTuple t)
        {
            var ses = RegionElements(b.Outline, 0, b.Thickness);
            var st = Add(
                "ST",
                Foundation + "Stratum",
                "pdm:EDMDStratum",
                null,
                ses.Select(s => new XElement(Pdm + "ShapeElement", s)).ToArray(),
                new XElement(Pdm + "StratumType", "DesignLayerStratum"),
                new XElement(Pdm + "StratumSurfaceDesignation", "PrimarySurface"));
            var g = Single(t with { Number = t.Number + "/shape" }, st, "PCB", "BOARD GEOMETRY");
            var inst = Instance("PCB", b.Instance ?? "BoardOutline", t.Scope, new[] { Up("TYPE", "BOARDOUTLINE", Scope), Up("THICKNESS", Geo.Fmt(b.Thickness), Scope) }, g);
            Assembly(t, b.Key, "BOARD_OUTLINE", "PCB", inst);
        }

        private void Component(ComponentObject c, IdxTuple t)
        {
            var p = c.Package;
            if (!shared.TryGetValue("package:" + p.Number, out var pkg))
            {
                var ses = RegionElements(p.Outline, 0, p.Height);
                var ac = Add(
                    "AC",
                    Foundation + "AssemblyComponent",
                    "pdm:EDMDAssemblyComponent",
                    null,
                    ses.Select(s => new XElement(Pdm + "ShapeElement", s)).ToArray(),
                    new XElement(Pdm + "AssemblyComponentType", "Physical"));
                var scope = t.Scope;
                pkg = Single(new IdxTuple(scope, p.Number, "1", "0", "0"), ac, p.Name, "ELECTRIC COMPONENT GEOMETRY", new[] { Up("HEIGHT", Geo.Fmt(p.Height), Scope) }, p.Name);
                shared["package:" + p.Number] = pkg;
            }
            var props = new List<XElement>
            {
                Up("REFDES", c.Ref, Scope),
                Up("VALUE", c.Value, Scope),
                Up("PKGNAME", c.Footprint, Scope),
                Up("SIDE", c.Side == Side.Top ? "TOP" : "BOTTOM", Scope),
                Up("Placed", c.Locked ? "true" : "false", Scope),
            };
            Assembly(t, c.Key, "COMPONENT", c.Ref, Instance(c.Ref, c.Instance ?? c.Ref, t.Scope, props, pkg, c.Placement));
        }

        private static string Mapped(string layer) =>
            layer == "F.Cu" ? "ETCH_TOP" : layer == "B.Cu" ? "ETCH_BOTTOM" : layer.StartsWith("In", StringComparison.Ordinal) ? "ETCH_IN" + layer.Substring(2, layer.IndexOf('.') - 2) : layer;

        private static string SideOf(string layer) => layer.StartsWith("F.", StringComparison.Ordinal) ? "TOP" : layer.StartsWith("B.", StringComparison.Ordinal) ? "BOTTOM" : "INNER";

        private void Copper(CopperObject c, IdxTuple t)
        {
            if (!c.Editable) throw new InvalidOperationException($"{c.Name} is read-only in MCAD: it can't be proposed");
            var (lo, hi) = design.CopperZ(c.Layer);
            var netText = c.Net != null ? $"NET=({c.Net})" : null;
            var ses = RegionElements(c.Regions, lo, hi, netText);
            string position = c.Layer.StartsWith("F.", StringComparison.Ordinal) ? "Primary" : c.Layer.StartsWith("B.", StringComparison.Ordinal) ? "Secondary" : "Internal";
            if (!shared.TryGetValue("stt:" + position, out var stt))
            {
                stt = Add(
                    "STT",
                    Foundation + "StratumTechnology",
                    "pdm:EDMDStratumTechnology",
                    null,
                    new XElement(Pdm + "TechnologyType", "Design"),
                    new XElement(Pdm + "LayerPurpose", "PowerOrGround"),
                    new XElement(Pdm + "LayerPositionType", position));
                shared["stt:" + position] = stt;
            }
            var st = Add(
                "ST",
                Foundation + "Stratum",
                "pdm:EDMDStratum",
                null,
                ses.Select(s => new XElement(Pdm + "ShapeElement", s)).ToArray(),
                new XElement(Pdm + "StratumTechnology", stt),
                new XElement(Pdm + "StratumType", "DesignLayerStratum"),
                new XElement(Pdm + "StratumSurfaceDesignation", c.Layer.StartsWith("B.", StringComparison.Ordinal) ? "SecondarySurface" : "PrimarySurface"));
            var g = Single(t with { Number = t.Number + "/shape" }, st, description: "COPPER AREA GEOMETRY");
            var props = new List<XElement> { Up("SIDE", SideOf(c.Layer), Scope), Up("MAPPED_LAYER", Mapped(c.Layer), Scope), Up("KICAD_LAYER", c.Layer, Scope) };
            if (c.Net != null) props.Add(Up("NET", c.Net, Scope));
            Assembly(t, c.Key, "COPPER_AREA", "Copper Area", Instance("Copper Area", c.Instance ?? t.Number, t.Scope, props, g), c.Layer);
        }

        private static readonly Dictionary<string, (string GeometryType, string Type)> Purposes = new()
        {
            ["Route"] = ("KEEPOUT_AREA_ROUTING", "ROUTE OBSTRUCT"),
            ["Via"] = ("KEEPOUT_AREA_VIA", "VIA OBSTRUCT"),
            ["ComponentPlacement"] = ("KEEPOUT_AREA_COMPONENT", "PLACE OBSTRUCT"),
            ["Other"] = ("KEEPOUT_AREA_OTHER", "OTHER OBSTRUCT"),
            ["Plane"] = ("KEEPOUT_AREA_OTHER", "OTHER OBSTRUCT"),
        };

        private void Keepout(KeepoutObject k, IdxTuple t)
        {
            var purposes = k.Purposes.Count > 0 ? k.Purposes : new[] { "Other" };
            var first = Purposes.TryGetValue(purposes[0], out var f) ? f : Purposes["Other"];
            bool top = k.Layers.Any(l => l.StartsWith("F.", StringComparison.Ordinal) || l.StartsWith("In", StringComparison.Ordinal) || l == "*.Cu");
            bool bottom = k.Layers.Any(l => l.StartsWith("B.", StringComparison.Ordinal) || l.StartsWith("In", StringComparison.Ordinal) || l == "*.Cu");
            var side = top && bottom ? "ALL" : bottom ? "BOTTOM" : "TOP";
            double T = design.Thickness;
            var (lo, hi) = side == "TOP" ? (T, T) : side == "BOTTOM" ? (0.0, 0.0) : (0.0, T);
            var ses = RegionElements(new[] { k.Outline }, lo, hi);
            var shape = Add(
                "KO",
                Foundation + "KeepOut",
                "pdm:EDMDKeepOut",
                null,
                ses.Select(s => new XElement(Pdm + "ShapeElement", s)).ToArray(),
                purposes.Select(p => new XElement(Pdm + "Purpose", p)).ToArray());
            var g = Single(t with { Number = t.Number + "/shape" }, shape, description: $"{first.Type} GEOMETRY");
            var props = new List<XElement> { Up("TYPE", first.Type, Scope), Up("SIDE", side, Scope), Up("KICAD_LAYERS", string.Join(",", k.Layers), Scope) };
            if (!string.IsNullOrEmpty(k.Label) && k.Label != "Keepout") props.Add(Up("KICAD_NAME", k.Label, Scope));
            Assembly(t, k.Key, first.GeometryType, string.IsNullOrEmpty(k.Label) ? "Keepout" : k.Label, Instance(k.Label, k.Instance ?? t.Number, t.Scope, props, g));
        }
    }
}
