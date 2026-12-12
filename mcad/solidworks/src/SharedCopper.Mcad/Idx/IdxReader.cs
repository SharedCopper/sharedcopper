// SPDX-License-Identifier: AGPL-3.0-or-later
//
// IDX messages as the MCAD side takes them: a baseline as a design, a proposal as changes to objects, an answer as
// accept or reject per change (docs/design/idx-reference.md §4, §5). Objects are classified as the server does
// (server/src/mcad/idx.ts classify): GeometryType, then the 3.0 properties, then the third object.

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using static SharedCopper.Mcad.Idx.IdxDocument;

namespace SharedCopper.Mcad.Idx;

/// <summary>One change of a proposal: the item's new state (@p Now), or its removal. Neither: an item that is not
/// an object of the design (the stackup and its layers travel with the board).</summary>
public sealed record IncomingChange(IdxTuple NewItem, IdxTuple? Predecessor, IReadOnlyList<string> Deleted, bool Removed, McadObject? Now, string What)
{
    /// <summary>The object it changes: its predecessor's external id, else its own.</summary>
    public string Target => (Predecessor ?? NewItem).External;
}

public sealed record IncomingTransaction(string? Description, IReadOnlyList<IncomingChange> Changes);

/// <summary>A proposal (SendChanges): its header times (a response copies them, ref §5.3) and its transactions.</summary>
public sealed record IncomingProposal(string? Created, string? Modified, string? Comment, IReadOnlyList<IncomingTransaction> Transactions);

/// <summary>An answer to one of our proposals: accept or reject per NewItem (by external id), with comments.</summary>
public sealed record IncomingAnswer(string? Created, string? Modified, IReadOnlyDictionary<string, bool> Accepted, IReadOnlyDictionary<string, string> Comments);

public static class IdxReader
{
    public const string SharedCopperScope = "SHAREDCOPPER";

    private static readonly Regex CopperLayer = new(@"^(F|B|In\d+)\.Cu$");

    /// <summary>Our object keys: the Number without "#purpose" or "/shape".</summary>
    public static string StripSuffix(string number) => Regex.Replace(number, "[#/].*$", "");

    /// <summary>A copper layer name from any of the places IDX puts one, as KiCad's (F.Cu, In1.Cu, B.Cu).</summary>
    public static string? KicadLayer(string? name)
    {
        if (string.IsNullOrWhiteSpace(name)) return null;
        var n = name!.Trim();
        if (CopperLayer.IsMatch(n)) return n;
        var u = n.ToUpperInvariant();
        if (u is "TOP" or "ETCH_TOP") return "F.Cu";
        if (u is "BOTTOM" or "ETCH_BOTTOM") return "B.Cu";
        var m = Regex.Match(u, @"^ETCH_IN(\d+)$");
        return m.Success ? $"In{m.Groups[1].Value}.Cu" : null;
    }

    public static Design ReadBaseline(string text)
    {
        var d = IdxDocument.Parse(text);
        if (!d.IsBaseline) throw new IdxException($"not a baseline: its process instruction is {d.Instruction}");
        var design = new Design
        {
            Name = Regex.Replace(Txt(d.Header, "Description") ?? "", @"\s*\(SharedCopper [a-z]+\)$", ""),
            Created = Txt(d.Header, "CreationDateTime"),
        };
        var stackup = d.Items().FirstOrDefault(i => Txt(i, "ItemType") == "assembly" && Classify(d, i) == Kind.Stackup);
        if (stackup != null) design.Stackup.AddRange(StackupOf(d, stackup));
        double thickness = BoardThickness(d) ?? 1.6;
        foreach (var item in d.Items().Where(i => Txt(i, "ItemType") == "assembly"))
        {
            var o = ObjectOf(d, item, design, thickness);
            if (o != null) design.Put(o);
        }
        if (design.Board == null) throw new IdxException("the baseline has no board outline");
        return design;
    }

    /// <summary>A proposal's changes, each read against @p current (what this side holds) for its z ranges.</summary>
    public static IncomingProposal ReadProposal(string text, Design current)
    {
        var d = IdxDocument.Parse(text);
        double thickness = BoardThickness(d) ?? current.Thickness;
        var transactions = d.Transactions().Select(tr => new IncomingTransaction(tr.Description, tr.Changes.Select(c =>
        {
            var item = d.FindItem(c.NewItem);
            // Removed: no item, or one with no instances (ref §5.1; layer items never have any)
            var kind = item == null ? Kind.Other : Classify(d, item);
            bool removed = item == null || (!Kids(item, "ItemInstance").Any() && kind is not Kind.Layer and not Kind.Stackup);
            var now = removed ? null : ObjectOf(d, item!, current, thickness);
            string what = removed ? "Remove " + Describe(current, c.Predecessor ?? c.NewItem) : now == null ? $"Change {(kind is Kind.Stackup or Kind.Layer ? "stackup" : Txt(item, "Name") ?? c.NewItem.Number)}" : Verb(current, now) + " " + now.Name;
            return new IncomingChange(c.NewItem, c.Predecessor, c.Deleted, removed, now, what);
        }).ToList())).ToList();
        var note = Txt(d.Header, "Description")?.Trim();
        return new IncomingProposal(Txt(d.Header, "CreationDateTime"), Txt(d.Header, "ModifiedDateTime"), note, transactions);
    }

    public static IncomingAnswer ReadAnswer(string text)
    {
        var d = IdxDocument.Parse(text);
        var accepted = new Dictionary<string, bool>();
        var comments = new Dictionary<string, string>();
        foreach (var tr in d.Transactions())
        {
            bool yes = false, no = false;
            foreach (var c in tr.Changes)
            {
                var item = d.FindItem(c.NewItem);
                var accept = Kid(item, "Accept");
                var v = (Kid(accept, "Value") ?? accept)?.Value.Trim().ToLowerInvariant();
                if (v == "true") yes = true;
                if (v == "false") no = true;
            }
            // Atomic: any reject rejects the transaction (ref §5.3)
            foreach (var c in tr.Changes)
            {
                accepted[c.NewItem.External] = yes && !no;
                var comment = c.Description ?? tr.Description;
                if (!string.IsNullOrEmpty(comment)) comments[c.NewItem.External] = comment!;
            }
        }
        return new IncomingAnswer(Txt(d.Header, "CreationDateTime"), Txt(d.Header, "ModifiedDateTime"), accepted, comments);
    }

    // ---- Objects

    private enum Kind
    {
        Board,
        Component,
        Hole,
        CopperArea,
        CopperOther,
        Keepout,
        Keepin,
        Stackup,
        Layer,
        Other,
    }

    private static Kind Classify(IdxDocument d, XElement item)
    {
        var gt = ((string?)item.Attribute("geometryType") ?? (string?)item.Attribute("GeometryType") ?? "").ToUpperInvariant();
        var inst = Kid(item, "ItemInstance");
        var props = Props(item, inst);
        if (gt == "BOARD_OUTLINE" || Prop(props, "TYPE")?.ToUpperInvariant() == "BOARDOUTLINE") return Kind.Board;
        if (gt.StartsWith("COMPONENT", StringComparison.Ordinal)) return Kind.Component;
        if (gt.StartsWith("HOLE_", StringComparison.Ordinal) || gt is "VIA" or "FILLED_VIA") return Kind.Hole;
        if (gt == "COPPER_AREA") return Kind.CopperArea;
        if (gt is "COPPER_PAD" or "COPPER_TRACE") return Kind.CopperOther;
        if (gt.StartsWith("KEEPOUT_", StringComparison.Ordinal)) return Kind.Keepout;
        if (gt.StartsWith("KEEPIN_", StringComparison.Ordinal)) return Kind.Keepin;
        if (gt == "LAYER_STACKUP") return Kind.Stackup;
        if (gt.StartsWith("LAYER_", StringComparison.Ordinal)) return Kind.Layer;
        var third = d.ShapeOf(d.Ref(Txt(inst, "Item"))).Third;
        switch (third?.Name.LocalName)
        {
            case "AssemblyComponent":
                return Kind.Component;
            case "InterStratumFeature":
                return Kind.Hole;
            case "KeepOut":
                return Kind.Keepout;
            case "KeepIn":
                return Kind.Keepin;
            case "Stratum":
            {
                var purpose = Txt(d.Ref(Txt(third, "StratumTechnology")), "LayerPurpose");
                return purpose == "PowerOrGround" ? Kind.CopperArea : purpose != null ? Kind.CopperOther : Kind.Board;
            }
            case "FunctionalItemShape":
            {
                var layer = Prop(props, "MAPPED_LAYER") ?? Txt(Kid(inst, "InstanceUserAreaLayerName"), "ObjectName");
                return Txt(third, "FunctionalItemShapeType") == "UserArea" && KicadLayer(layer) != null ? Kind.CopperArea : Kind.Other;
            }
        }
        return Kind.Other;
    }

    private static string? KeyOf(XElement item, IdxTuple id) =>
        Prop(Props(item), "KICAD_OBJECT") is { } k ? StripSuffix(k) : id.Scope == SharedCopperScope ? StripSuffix(id.Number) : null;

    private static double? BoardThickness(IdxDocument d)
    {
        var board = d.Items().FirstOrDefault(i => Txt(i, "ItemType") == "assembly" && Classify(d, i) == Kind.Board);
        if (board == null) return null;
        var t = d.PropLen(Props(board, Kid(board, "ItemInstance")), "THICKNESS");
        if (t > 0) return t;
        var g = d.Geometry(board);
        return g.Lower.HasValue && g.Upper.HasValue ? Math.Abs(g.Upper.Value - g.Lower.Value) : null;
    }

    private static IEnumerable<StackupLayer> StackupOf(IdxDocument d, XElement stackup)
    {
        foreach (var inst in Kids(stackup, "ItemInstance"))
        {
            var layer = d.Ref(Txt(inst, "Item"));
            var props = Props(inst, layer);
            var name = Txt(Kid(inst, "InstanceName"), "ObjectName") ?? Txt(layer, "Name") ?? "";
            var lo = d.PropLen(props, "LowerBound");
            var hi = d.PropLen(props, "UpperBound");
            if (lo.HasValue && hi.HasValue) yield return new StackupLayer(name, Prop(props, "LayerType") ?? "", Math.Min(lo.Value, hi.Value), Math.Max(lo.Value, hi.Value));
        }
    }

    private static McadObject? ObjectOf(IdxDocument d, XElement item, Design context, double thickness)
    {
        var id = ItemId(item);
        if (id == null) return null;
        var key = KeyOf(item, id);
        var inst = Kid(item, "ItemInstance");
        var props = Props(item, inst);
        var o = Read(d, item, id, key, props, context, thickness);
        return o == null ? null : o with { Instance = Txt(Kid(inst, "InstanceName"), "ObjectName") };
    }

    private static McadObject? Read(IdxDocument d, XElement item, IdxTuple id, string? key, Dictionary<string, (string Value, XElement Node)> props, Design context, double thickness)
    {
        switch (Classify(d, item))
        {
            case Kind.Board:
            {
                var g = d.Geometry(item);
                var regions = g.Regions();
                if (regions.Count == 0) return null;
                double t = d.PropLen(props, "THICKNESS") ?? (g.Lower.HasValue && g.Upper.HasValue ? Math.Abs(g.Upper.Value - g.Lower.Value) : thickness);
                return new BoardObject(id, key, t, regions);
            }
            case Kind.Component:
                return ComponentOf(d, item, id, key, props);
            case Kind.Hole:
                return HoleOf(d, item, id, key, props);
            case Kind.CopperArea:
            case Kind.CopperOther:
                return CopperOf(d, item, id, key, props, context, thickness);
            case Kind.Keepout:
                return KeepoutOf(d, item, id, key, props, context, thickness);
            default:
                return null;
        }
    }

    private static ComponentObject? ComponentOf(IdxDocument d, XElement item, IdxTuple id, string? key, Dictionary<string, (string Value, XElement Node)> props)
    {
        var inst = Kid(item, "ItemInstance");
        var single = d.Ref(Txt(inst, "Item"));
        if (inst == null || single == null) return null;
        var m = d.Transform(Kid(inst, "Transformation"));
        // The alternative bottom encoding (ref §4.4): det +1 and AssembleToName naming the bottom, seen from below
        var on = Txt(Kid(item, "AssembleToName"), "ObjectName") ?? "";
        if (m.Det > 0 && Regex.IsMatch(on, "^B\\.|BOTTOM|SECONDARY", RegexOptions.IgnoreCase)) m = m.Compose(new Affine(1, 0, 0, -1, 0, 0));
        var shape = d.ShapeGeometry(single);
        var sprops = Props(single);
        double height = d.PropLen(sprops, "HEIGHT") ?? (shape.Upper.HasValue ? Math.Abs(shape.Upper.Value - (shape.Lower ?? 0)) : 1);
        var model = Model3dOf(d, d.Ref(Txt(single, "EDMD3DModel")));
        var pkgName = Txt(Kid(single, "PackageName"), "ObjectName") ?? Txt(single, "Name") ?? Prop(props, "PKGNAME") ?? "";
        var pkg = new PackageShape(ItemId(single)?.Number ?? pkgName, pkgName, shape.Regions(), height, model);
        var refdes = Txt(inst, "Name") ?? Prop(props, "REFDES") ?? Txt(Kid(inst, "InstanceName"), "ObjectName") ?? id.Number;
        return new ComponentObject(id, key, refdes, Prop(props, "VALUE") ?? "", Prop(props, "PKGNAME") ?? pkgName, m, Prop(props, "Placed") == "true", pkg);
    }

    private static Model3dRef? Model3dOf(IdxDocument d, XElement? m)
    {
        if (m == null) return null;
        var t = Kid(m, "Transformation");
        var matrix = new double[12];
        var names = new[] { "x", "y", "z" };
        for (int i = 0; i < 3; i++)
        {
            for (int j = 0; j < 3; j++) matrix[i * 4 + j] = Num(Kid(t, $"{names[i]}{names[j]}")) ?? (i == j ? 1 : 0);
            matrix[i * 4 + 3] = d.Len(Kid(t, $"t{names[i]}")) ?? 0;
        }
        return new Model3dRef(Txt(m, "ModelIdentifier") ?? "", Txt(m, "ModelLocation") ?? "", Txt(m, "MCADFormat") ?? "", matrix);
    }

    private static HoleObject? HoleOf(IdxDocument d, XElement item, IdxTuple id, string? key, Dictionary<string, (string Value, XElement Node)> props)
    {
        var gt = ((string?)item.Attribute("geometryType") ?? (string?)item.Attribute("GeometryType") ?? "").ToUpperInvariant();
        var placed = d.Placed(item).FirstOrDefault();
        if (placed.Single == null) return null;
        var shape = d.ShapeGeometry(placed.Single);
        var third = d.ShapeOf(placed.Single).Third;
        var isf = Txt(third, "InterStratumFeatureType") ?? "";
        bool via = gt is "VIA" or "FILLED_VIA" || isf is "Via" or "FilledVia";
        bool plated = via || isf is "PlatedCutout" or "PartiallyPlatedCutout" || gt is "HOLE_PLATED" or "HOLE_PLATED_MILLED" || Prop(props, "Plating style") == "PTH";
        var owner = Prop(props, "ICMIDX_ATTRIBUTE_HOLE_ASSOCIATED_PART") ?? Prop(props, "Associated part") ?? (via ? "VIA" : "BOARD");
        var m = placed.Placement;
        var circle = shape.Solids.Concat(shape.Cuts).FirstOrDefault(l => l.IsCircle);
        if (circle != null)
        {
            var c = m.Apply(circle.CircleCentre!.Value);
            return new HoleObject(id, key, owner, plated, via, new Affine(1, 0, 0, 1, c.X, c.Y), circle.CircleRadius * 2, circle.CircleRadius * 2);
        }
        var trace = shape.Traces.FirstOrDefault();
        if (trace == null) return null;
        // A slot: a thickness path between two centres (ref §4.3), as a placement along it
        var a = m.Apply(trace.A);
        var b = m.Apply(trace.B);
        var mid = new Pt((a.X + b.X) / 2, (a.Y + b.Y) / 2);
        double len = (b - a).Length;
        double ang = Math.Atan2(b.Y - a.Y, b.X - a.X);
        return new HoleObject(id, key, owner, plated, via, new Affine(Math.Cos(ang), -Math.Sin(ang), Math.Sin(ang), Math.Cos(ang), mid.X, mid.Y), len + trace.Width, trace.Width);
    }

    private static string? LayerOf(XElement item, Dictionary<string, (string Value, XElement Node)> props)
    {
        var inst = Kid(item, "ItemInstance");
        return KicadLayer(Prop(props, "KICAD_LAYER"))
            ?? KicadLayer(Txt(Kid(item, "AssembleToName"), "ObjectName"))
            ?? KicadLayer(Txt(Kid(inst, "InstanceUserAreaLayerName"), "ObjectName"))
            ?? KicadLayer(Prop(props, "MAPPED_LAYER"))
            ?? (Prop(props, "SIDE")?.ToUpperInvariant() == "BOTTOM" ? "B.Cu" : null);
    }

    private static string? NetOf(Dictionary<string, (string Value, XElement Node)> props, string? description)
    {
        if (Prop(props, "NET") is { } p) return Regex.Replace(p, "^\\(?\"?|\"?\\)?$", "");
        var m = Regex.Match(description ?? "", "NET=\\(?\"?([^)\",]*)");
        return m.Success ? m.Groups[1].Value : null;
    }

    private static CopperObject? CopperOf(IdxDocument d, XElement item, IdxTuple id, string? key, Dictionary<string, (string Value, XElement Node)> props, Design context, double thickness)
    {
        var gt = ((string?)item.Attribute("geometryType") ?? (string?)item.Attribute("GeometryType") ?? "").ToUpperInvariant();
        var layer = LayerOf(item, props) ?? (key != null && key.Contains("@") ? key.Substring(key.LastIndexOf('@') + 1) : null);
        if (layer == null) return null;
        var g = d.Geometry(item);
        bool readOnly = Prop(props, "KICAD_READONLY") == "true";
        var cls = Prop(props, "KICAD_CLASS") switch
        {
            "ZONE" => key != null && key.StartsWith("fill:", StringComparison.Ordinal) ? CopperClass.Fill : CopperClass.Zone,
            "PCB_SHAPE" => readOnly ? CopperClass.Other : CopperClass.Region,
            "PCB_TRACK" or "PCB_ARC" => CopperClass.Track,
            "PAD" => CopperClass.Pad,
            null => gt == "COPPER_TRACE" ? CopperClass.Track : gt == "COPPER_PAD" ? CopperClass.Pad : id.Scope == SharedCopperScope ? CopperClass.Region : CopperClass.New,
            _ => CopperClass.Other,
        };
        var (lo, hi) = context.Stackup.Count > 0 || context.Board != null ? context.CopperZ(layer) : (thickness - 0.035, thickness);
        if (g.HasBounds && g.Lower.HasValue && g.Upper.HasValue && g.Upper.Value > g.Lower.Value)
        {
            lo = g.Lower.Value;
            hi = g.Upper.Value;
        }
        return new CopperObject(id, key, cls, layer, NetOf(props, g.Description), g.Regions(), g.Traces, lo, hi, readOnly);
    }

    private static readonly Dictionary<string, string> TypePurpose = new()
    {
        ["ROUTE OBSTRUCT"] = "Route",
        ["VIA OBSTRUCT"] = "Via",
        ["PLACE OBSTRUCT"] = "ComponentPlacement",
        ["OTHER OBSTRUCT"] = "Other",
    };

    private static KeepoutObject? KeepoutOf(IdxDocument d, XElement item, IdxTuple id, string? key, Dictionary<string, (string Value, XElement Node)> props, Design context, double thickness)
    {
        var g = d.Geometry(item);
        var regions = g.Regions();
        if (regions.Count != 1) return null;
        var third = d.ShapeOf(d.Ref(Txt(Kid(item, "ItemInstance"), "Item"))).Third;
        var purposes = Kids(third, "Purpose").Select(p => p.Value.Trim()).Where(p => p.Length > 0).ToList();
        if (purposes.Count == 0 && Prop(props, "TYPE") is { } type && TypePurpose.TryGetValue(type.ToUpperInvariant(), out var pp)) purposes.Add(pp);
        if (purposes.Count == 0) purposes.Add("Other");
        var listed = Prop(props, "KICAD_LAYERS")?.Split(',').Select(s => s.Trim()).Where(s => s.Length > 0).ToList();
        var on = KicadLayer(Txt(Kid(item, "AssembleToName"), "ObjectName"));
        var side = Prop(props, "SIDE")?.ToUpperInvariant();
        var copper = context.Stackup.Where(l => CopperLayer.IsMatch(l.Name)).Select(l => l.Name).ToList();
        if (copper.Count == 0) copper = new List<string> { "F.Cu", "B.Cu" };
        var layers = listed is { Count: > 0 } ? listed : on != null ? new List<string> { on } : side == "TOP" ? new List<string> { "F.Cu" } : side == "BOTTOM" ? new List<string> { "B.Cu" } : copper;
        var label = Prop(props, "KICAD_NAME") ?? Txt(item, "Name") ?? "Keepout";
        double? lo = g.Lower, hi = g.Upper;
        if (lo.HasValue && hi.HasValue && hi < lo) (lo, hi) = (hi, lo);
        return new KeepoutObject(id, key, label, layers, purposes, regions[0], lo, hi);
    }

    private static string Verb(Design current, McadObject now) =>
        current.Objects.ContainsKey(now.External) ? now switch
        {
            ComponentObject c when current.Objects[now.External] is ComponentObject was && was.Side != c.Side => "Flip",
            ComponentObject => "Move",
            _ => "Change",
        } : "Add";

    private static string Describe(Design current, IdxTuple t) => current.Objects.TryGetValue(t.External, out var o) ? o.Name : t.Number;
}
