// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A parsed IDX file, read leniently (docs/design/idx-reference.md §9.2): elements by local name in any order, no
// schema validation, IDREFs resolved within the file, per-value units honoured, both the traditional and the
// simplified hierarchy. The same reading as the server's (server/src/mcad/idx.ts, class Doc).

using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Xml;
using System.Text.RegularExpressions;
using System.Xml.Linq;

namespace SharedCopper.Mcad.Idx;

public sealed class IdxDocument
{
    private static readonly Dictionary<string, double> Units = new()
    {
        ["mm"] = 1,
        ["cm"] = 10,
        ["m"] = 1000,
        ["in"] = 25.4,
        ["ft"] = 304.8,
        ["mil"] = 0.0254,
        ["microinch"] = 0.0000254,
        ["micrometre"] = 0.001,
        ["micrometer"] = 0.001,
        ["um"] = 0.001,
    };

    private readonly Dictionary<string, XElement> byId = new();
    private readonly double unit;

    public XElement? Header { get; }
    public XElement Body { get; }
    public IReadOnlyList<XElement> ProcessInstructions { get; }

    private IdxDocument(XElement root)
    {
        Body = Kid(root, "Body") ?? new XElement("Body");
        Header = Kid(root, "Header");
        ProcessInstructions = Kids(root, "ProcessInstruction").ToList();
        foreach (var n in Body.Elements())
        {
            var id = (string?)n.Attribute("id");
            if (id != null) byId[id] = n;
        }
        unit = UnitOf(Txt(Header, "GlobalUnitLength")) ?? 1;
    }

    private static readonly Regex Tag = new(@"<[^!?][^>]*>");
    private static readonly Regex Declaration = new(@"\sxmlns(:[\w.-]+)?\s*=\s*(""[^""]*""|'[^']*')");
    private static readonly Regex ElementPrefix = new(@"^<(/?)[\w.-]+:");
    private static readonly Regex AttributePrefix = new(@"(\s)[\w.-]+:([\w.-]+\s*=)");

    /// <summary>Every tag by local name only: no namespace declarations, no prefixes. Tools write prefixes XML
    /// forbids (the release's layers sample declares xmlns:3dpart) and use prefixes they never declare (xsi), and
    /// the reader matches local names anyway (ref §9.2), as the server's does.</summary>
    private static string LocalNames(string text) =>
        Tag.Replace(text, m => AttributePrefix.Replace(ElementPrefix.Replace(Declaration.Replace(m.Value, ""), "<$1"), "$1$2"));

    public static IdxDocument Parse(string text)
    {
        text = LocalNames(text);
        // No DTDs, no external entities: a message is data
        var settings = new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null };
        using var reader = XmlReader.Create(new StringReader(text), settings);
        var root = XDocument.Load(reader).Root ?? throw new IdxException("not an IDX file: no root element");
        if (root.Name.LocalName != "EDMDDataSet") throw new IdxException($"not an IDX file: the root is <{root.Name.LocalName}>");
        return new IdxDocument(root);
    }

    // ---- Elements by local name

    public static XElement? Kid(XElement? n, string tag) => n?.Elements().FirstOrDefault(e => e.Name.LocalName == tag);

    public static IEnumerable<XElement> Kids(XElement? n, string tag) => n?.Elements().Where(e => e.Name.LocalName == tag) ?? Enumerable.Empty<XElement>();

    public static string? Txt(XElement? n, string tag) => Kid(n, tag)?.Value.Trim();

    public XElement? Ref(string? id) => id != null && byId.TryGetValue(id.Trim(), out var n) ? n : null;

    /// <summary>The kind of message (ref §1.4): from its ProcessInstruction, never its file name.</summary>
    public string Instruction
    {
        get
        {
            var pi = ProcessInstructions.FirstOrDefault();
            var type = (string?)pi?.Attributes().FirstOrDefault(a => a.Name.LocalName == "type") ?? "";
            return type.Substring(type.IndexOf(':') + 1);
        }
    }

    public bool IsBaseline => Instruction.EndsWith("SendInformation", StringComparison.Ordinal) || ProcessInstructions.Count == 0;

    // ---- Numbers and lengths

    private double? UnitOf(string? id)
    {
        var f = Txt(Ref(id), "Fundamental");
        return f != null && Units.TryGetValue(f, out var u) ? u : null;
    }

    /// <summary>A number: a property's Value, else the element's own text.</summary>
    public static double? Num(XElement? n)
    {
        if (n == null) return null;
        var t = (Kid(n, "Value") ?? n).Value.Trim();
        return double.TryParse(t, NumberStyles.Float, CultureInfo.InvariantCulture, out var v) && !double.IsNaN(v) && !double.IsInfinity(v) ? v : null;
    }

    /// <summary>A length in mm, honouring a per-value Unit (ref §6.2).</summary>
    public double? Len(XElement? n)
    {
        var v = Num(n);
        return v * (UnitOf(Txt(n, "Unit")) ?? unit);
    }

    /// <summary>UserProperties by name: the Key's ObjectName, or its SystemScope when the two are swapped (ref §7.1).
    /// The first element given wins.</summary>
    public static Dictionary<string, (string Value, XElement Node)> Props(params XElement?[] ns)
    {
        var out_ = new Dictionary<string, (string, XElement)>();
        foreach (var n in ns)
            foreach (var p in Kids(n, "UserProperty"))
            {
                var key = Kid(p, "Key");
                var v = (Kid(p, "Value")?.Value ?? "", p);
                foreach (var name in new[] { Txt(key, "ObjectName"), Txt(key, "SystemScope") })
                    if (name != null && !out_.ContainsKey(name)) out_[name] = v;
            }
        return out_;
    }

    public double? PropLen(Dictionary<string, (string Value, XElement Node)> props, string name)
    {
        if (!props.TryGetValue(name, out var p)) return null;
        return double.TryParse(p.Value.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out var v) ? v * (UnitOf(Txt(p.Node, "Unit")) ?? unit) : null;
    }

    public static string? Prop(Dictionary<string, (string Value, XElement Node)> props, string name) => props.TryGetValue(name, out var p) ? p.Value.Trim() : null;

    // ---- Geometry

    public Pt? Point(string? id)
    {
        var n = Ref(id);
        var x = Len(Kid(n, "X"));
        var y = Len(Kid(n, "Y"));
        return x.HasValue && y.HasValue ? new Pt(x.Value, y.Value) : null;
    }

    public Affine Transform(XElement? t)
    {
        if (t == null) return Affine.Identity;
        double V(string tag) => Num(Kid(t, tag)) ?? 0;
        var m = new Affine(V("xx"), V("xy"), V("yx"), V("yy"), Len(Kid(t, "tx")) ?? 0, Len(Kid(t, "ty")) ?? 0);
        // The layers sample writes all-zero matrices: identity (ref §3.4)
        return m.Xx == 0 && m.Xy == 0 && m.Yx == 0 && m.Yy == 0 ? Affine.Identity with { Tx = m.Tx, Ty = m.Ty } : m;
    }

    /// <summary>A curve's closed segments and circles; a thickness (open) path goes to @p traces instead.</summary>
    private void Curve(XElement? n, List<Seg> segs, List<Loop> circles, List<Trace> traces, int depth = 0)
    {
        if (n == null || depth > 8) return;
        double width = Len(Kid(n, "Thickness")) ?? 0;
        switch (n.Name.LocalName)
        {
            case "PolyLine":
            {
                var pts = Kids(n, "Point").Select(p => Point(p.Value)).Where(p => p.HasValue).Select(p => p!.Value).ToList();
                for (int i = 1; i < pts.Count; i++)
                    if (width > 0) traces.Add(new Trace(pts[i - 1], pts[i], 0, width));
                    else segs.Add(new Seg(pts[i - 1], pts[i], 0));
                return;
            }
            case "Line":
            {
                var a = Point(Txt(n, "Point"));
                var b = Point(Txt(n, "Point2") ?? Txt(n, "EndPoint"));
                if (a.HasValue && b.HasValue)
                    if (width > 0) traces.Add(new Trace(a.Value, b.Value, 0, width));
                    else segs.Add(new Seg(a.Value, b.Value, 0));
                return;
            }
            case "Arc":
            {
                var a = Point(Txt(n, "StartPoint"));
                var b = Point(Txt(n, "EndPoint"));
                double sweep = Num(Kid(n, "IncludeAngle")) ?? 0;
                if (!a.HasValue || !b.HasValue) return;
                if (width > 0) traces.Add(new Trace(a.Value, b.Value, sweep, width));
                // 360: a full circle about StartPoint through EndPoint (ref §6.3)
                else if (Math.Abs(sweep) >= 360 - 1e-9) circles.Add(Loop.Circle(a.Value, (b.Value - a.Value).Length));
                else segs.Add(new Seg(a.Value, b.Value, sweep));
                return;
            }
            case "CircleCenter":
            {
                var c = Point(Txt(n, "Center"));
                var d = Len(Kid(n, "Diameter"));
                if (c.HasValue && d is > 0 && width == 0) circles.Add(Loop.Circle(c.Value, d.Value / 2));
                return;
            }
            case "Circle3Point":
            {
                var p = new[] { "P1", "P2", "P3" }.Select(t => Point(Txt(n, t))).ToArray();
                if (p.Any(q => !q.HasValue) || width > 0) return;
                double s = Geo.SweepThrough(p[0]!.Value, p[1]!.Value, p[2]!.Value);
                if (s == 0) return;
                var o = new Seg(p[0]!.Value, p[2]!.Value, s).Centre;
                circles.Add(Loop.Circle(o, (p[0]!.Value - o).Length));
                return;
            }
            case "CompositeCurve":
            {
                var mine = new List<Seg>();
                var mineTraces = new List<Trace>();
                foreach (var c in Kids(n, "Curve")) Curve(Ref(c.Value), mine, circles, mineTraces, depth + 1);
                if (width > 0) traces.AddRange(mine.Select(s => new Trace(s.A, s.B, s.Sweep, width)));
                else segs.AddRange(mine);
                traces.AddRange(mineTraces);
                return;
            }
        }
    }

    /// <summary>A CurveSet2d's closed loops (chained end to end; several loops are several regions) and open
    /// thickness paths.</summary>
    public (List<Loop> Loops, List<Trace> Traces) Loops(XElement? cs)
    {
        var segs = new List<Seg>();
        var circles = new List<Loop>();
        var traces = new List<Trace>();
        foreach (var e in Kids(cs, "DetailedGeometricModelElement")) Curve(Ref(e.Value), segs, circles, traces);
        circles.AddRange(Geo.Chain(segs));
        return (circles, traces);
    }

    /// <summary>A single item's third object (Stratum, KeepOut, ...) and shape elements; the simplified hierarchy's
    /// Shape names a ShapeElement or a CurveSet2d directly (ref §3.1).</summary>
    public (XElement? Third, List<XElement> Elements) ShapeOf(XElement? single)
    {
        var shape = Ref(Txt(single, "Shape"));
        if (shape == null) return (null, new List<XElement>());
        if (shape.Name.LocalName == "ShapeElement") return (null, new List<XElement> { shape });
        if (shape.Name.LocalName == "CurveSet2d")
            return (null, new List<XElement> { new XElement("ShapeElement", new XElement("DefiningShape", (string?)shape.Attribute("id") ?? "")) });
        return (shape, Kids(shape, "ShapeElement").Select(s => Ref(s.Value)).Where(s => s != null).Select(s => s!).ToList());
    }

    /// <summary>The single items an assembly places, each with its placement on the board (nested assemblies
    /// composed; ref §9.2: always compose the transform with the geometry). An item with no instances is its own.</summary>
    public List<(XElement Instance, XElement Single, Affine Placement)> Placed(XElement item, Affine? outer = null, int depth = 0)
    {
        var out_ = new List<(XElement, XElement, Affine)>();
        var o = outer ?? Affine.Identity;
        if (depth > 4) return out_;
        var instances = Kids(item, "ItemInstance").ToList();
        if (instances.Count == 0) out_.Add((item, item, o));
        foreach (var inst in instances)
        {
            var target = Ref(Txt(inst, "Item"));
            if (target == null) continue;
            var m = o.Compose(Transform(Kid(inst, "Transformation")));
            if (Txt(target, "ItemType") == "assembly") out_.AddRange(Placed(target, m, depth + 1));
            else out_.Add((inst, target, m));
        }
        return out_;
    }

    /// <summary>A single item's geometry in its own frame: filled loops, inverted loops, open paths, and the first
    /// filled element's z bounds.</summary>
    public Shape ShapeGeometry(XElement single)
    {
        var g = new Shape();
        foreach (var se in ShapeOf(single).Elements)
        {
            var cs = Ref(Txt(se, "DefiningShape"));
            var lo = Len(Kid(cs, "LowerBound"));
            var hi = Len(Kid(cs, "UpperBound"));
            bool inverted = Txt(se, "Inverted") == "true";
            if (!g.HasBounds && !inverted && (lo.HasValue || hi.HasValue))
            {
                g.Lower = lo;
                g.Upper = hi;
                g.HasBounds = true;
            }
            var (loops, traces) = Loops(cs);
            (inverted ? g.Cuts : g.Solids).AddRange(loops);
            g.Traces.AddRange(traces);
            g.Description ??= Txt(se, "Description");
        }
        return g;
    }

    /// <summary>An assembly's geometry on the board: every placed single item's shape, transformed.</summary>
    public Shape Geometry(XElement item)
    {
        var g = new Shape();
        foreach (var (_, single, m) in Placed(item))
        {
            var s = ShapeGeometry(single);
            g.Solids.AddRange(s.Solids.Select(l => l.Transformed(m)));
            g.Cuts.AddRange(s.Cuts.Select(l => l.Transformed(m)));
            g.Traces.AddRange(s.Traces.Select(t => new Trace(m.Apply(t.A), m.Apply(t.B), t.Sweep * (m.Det < 0 ? -1 : 1), t.Width)));
            if (!g.HasBounds && s.HasBounds)
            {
                g.Lower = s.Lower;
                g.Upper = s.Upper;
                g.HasBounds = true;
            }
            g.Description ??= s.Description;
        }
        return g;
    }

    public IEnumerable<XElement> Items() => Kids(Body, "Item");

    public static IdxTuple? Identifier(XElement? n)
    {
        var num = Txt(n, "Number");
        if (n == null || num == null) return null;
        return new IdxTuple(Txt(n, "SystemScope") ?? "", num, Txt(n, "Version") ?? "", Txt(n, "Revision") ?? "", Txt(n, "Sequence") ?? "");
    }

    public static IdxTuple? ItemId(XElement item) => Identifier(Kid(item, "Identifier"));

    /// <summary>The Body item a NewItem names (assemblies first; a single item stands for the assembly that places it).</summary>
    public XElement? FindItem(IdxTuple t)
    {
        var all = Items().Where(n => ItemId(n) == t).ToList();
        var item = all.FirstOrDefault(n => Txt(n, "ItemType") == "assembly") ?? all.FirstOrDefault();
        if (item != null && Txt(item, "ItemType") == "single" && (string?)item.Attribute("id") is { } id)
            return Items().FirstOrDefault(a => Kids(a, "ItemInstance").Any(i => Txt(i, "Item") == id)) ?? item;
        return item;
    }

    public sealed record Change(IdxTuple NewItem, IdxTuple? Predecessor, IReadOnlyList<string> Deleted, string? Description);

    public sealed record Transaction(string? Description, IReadOnlyList<Change> Changes);

    public IReadOnlyList<Transaction> Transactions() =>
        ProcessInstructions.SelectMany(pi => Kids(pi, "Changes").Select(cs => new Transaction(
            Txt(cs, "Description"),
            Kids(cs, "Change").Select(c =>
            {
                var newItem = Identifier(Kid(c, "NewItem"));
                return newItem == null
                    ? null
                    : new Change(newItem, Identifier(Kid(c, "PredecessorItem")), Kids(c, "DeletedInstanceName").Select(d => Txt(d, "ObjectName") ?? d.Value.Trim()).ToList(), Txt(c, "Description"));
            }).Where(c => c != null).Select(c => c!).ToList()))).ToList();
}

/// <summary>Geometry read from IDX shape elements.</summary>
public sealed class Shape
{
    public List<Loop> Solids { get; } = new();
    public List<Loop> Cuts { get; } = new();
    public List<Trace> Traces { get; } = new();
    public double? Lower { get; set; }
    public double? Upper { get; set; }
    public bool HasBounds { get; set; }
    public string? Description { get; set; }

    public List<Region> Regions() => Geo.Regions(Solids, Cuts);
}

public sealed class IdxException : Exception
{
    public IdxException(string message) : base(message)
    {
    }
}
