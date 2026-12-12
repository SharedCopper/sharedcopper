// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The MCAD side's design: what a peer holds of the board, in IDX's frame (mm, Y up, z = 0 the board's bottom face).
// Objects are what the server syncs (server/src/mcad/diff.ts objectsOf): the board, components, holes, copper,
// keepouts. Each is named by its IDX identifier without the sequence (its "external" id, as the server's ids table
// keeps it), which is what proposals and answers refer to.

using System;
using System.Collections.Generic;
using System.Linq;

namespace SharedCopper.Mcad;

/// <summary>An IDX identifier (ref §2.1): one immutable state of an item.</summary>
public sealed record IdxTuple(string Scope, string Number, string Version, string Revision, string Sequence)
{
    /// <summary>The identifier without its sequence: the item across its states.</summary>
    public string External => $"{Scope}|{Number}|{Version}|{Revision}";

    public int SequenceNumber => int.TryParse(Sequence, out var n) ? n : 0;

    public IdxTuple Next() => this with { Sequence = (SequenceNumber + 1).ToString(System.Globalization.CultureInfo.InvariantCulture) };

    public override string ToString() => $"{Scope}::{Number} v{Version} r{Revision} s{Sequence}";
}

public enum ObjectKind
{
    Board,
    Component,
    Hole,
    Copper,
    Keepout,
}

/// <summary>One synced object. @p Key is SharedCopper's object key (KICAD_OBJECT: "component:&lt;kiid&gt;", ...), or
/// null for an object that only this side has named so far.</summary>
public abstract record McadObject(IdxTuple Id, string? Key, string Name)
{
    public abstract ObjectKind Kind { get; }

    /// <summary>Whether MCAD may change it (ref §4.7: holes, tracks, pads and fills go one way).</summary>
    public abstract bool Editable { get; }

    /// <summary>Same content (geometry within 1 µm), whatever the identifiers say.</summary>
    public abstract bool SameAs(McadObject o);

    public string External => Id.External;

    /// <summary>The InstanceName its item's instance had (a removal names it, ref §5.1).</summary>
    public string? Instance { get; init; }
}

public sealed record StackupLayer(string Name, string LayerType, double Lower, double Upper);

public sealed record BoardObject(IdxTuple Id, string? Key, double Thickness, IReadOnlyList<Region> Outline) : McadObject(Id, Key, "PCB")
{
    public override ObjectKind Kind => ObjectKind.Board;
    public override bool Editable => true;

    public override bool SameAs(McadObject o) =>
        o is BoardObject b && Math.Abs(b.Thickness - Thickness) <= Geo.Tolerance && Outline.Count == b.Outline.Count && Outline.All(r => b.Outline.Any(q => q.SameAs(r)));
}

/// <summary>A 3D model reference (ref §4.4): the file, and its offset, rotation and scale in the footprint's frame
/// as a 3x4 matrix (rows x, y, z; mm).</summary>
public sealed record Model3dRef(string Identifier, string Location, string Format, double[] Matrix)
{
    public string Path => Location + Identifier;
}

/// <summary>A package (footprint) shape, shared by the components that use it: its outline in footprint-local
/// coordinates, extruded from its mounting surface to @p Height.</summary>
public sealed record PackageShape(string Number, string Name, IReadOnlyList<Region> Outline, double Height, Model3dRef? Model);

public sealed record ComponentObject(IdxTuple Id, string? Key, string Ref, string Value, string Footprint, Affine Placement, bool Locked, PackageShape Package)
    : McadObject(Id, Key, Ref)
{
    public override ObjectKind Kind => ObjectKind.Component;
    public override bool Editable => true;
    public Side Side => Placement.Det < 0 ? Side.Bottom : Side.Top;
    public double Rotation => Placement.PlacementOf().Rot;

    public override bool SameAs(McadObject o) =>
        o is ComponentObject c && c.Placement.Apply(default).Near(Placement.Apply(default), 1e-3) && Side == c.Side && Math.Abs(Geo.Normalize180(c.Rotation - Rotation)) < 1e-3;
}

/// <summary>A drilled hole (ref §4.3): round (Width = Height) or a slot, centred on its placement.</summary>
public sealed record HoleObject(IdxTuple Id, string? Key, string Owner, bool Plated, bool Via, Affine Placement, double Width, double Height)
    : McadObject(Id, Key, Owner)
{
    public override ObjectKind Kind => ObjectKind.Hole;
    public override bool Editable => false;

    /// <summary>The hole's outline on the board.</summary>
    public Loop Outline()
    {
        var c = Placement.Apply(default);
        if (Math.Abs(Width - Height) < Geo.Tolerance) return Loop.Circle(c, Width / 2);
        double r = Math.Min(Width, Height) / 2, half = Math.Abs(Width - Height) / 2;
        var along = Width > Height ? new Pt(1, 0) : new Pt(0, 1);
        var side = new Pt(-along.Y, along.X);
        Pt P(double a, double s) => Placement.Apply(new Pt(along.X * a + side.X * s, along.Y * a + side.Y * s));
        return Loop.Of(new[]
        {
            new Seg(P(-half, -r), P(half, -r), 0),
            new Seg(P(half, -r), P(half, r), 180),
            new Seg(P(half, r), P(-half, r), 0),
            new Seg(P(-half, r), P(-half, -r), 180),
        }).Oriented(true);
    }

    public override bool SameAs(McadObject o) => o is HoleObject h && h.Outline().SameAs(Outline());
}

/// <summary>An open path swept to a width with round ends (ref §6.3): a track.</summary>
public sealed record Trace(Pt A, Pt B, double Sweep, double Width);

public enum CopperClass
{
    /// <summary>A KiCad zone's outline: MCAD may edit it.</summary>
    Zone,

    /// <summary>A filled copper shape: MCAD may edit it.</summary>
    Region,

    /// <summary>A new copper area this side drew: a region once SharedCopper takes it.</summary>
    New,
    Track,
    Pad,

    /// <summary>A zone's fill: what the copper looks like (read-only, baselines only).</summary>
    Fill,

    /// <summary>Other copper: read-only.</summary>
    Other,
}

public sealed record CopperObject(IdxTuple Id, string? Key, CopperClass Class, string Layer, string? Net, IReadOnlyList<Region> Regions, IReadOnlyList<Trace> Traces, double Lower, double Upper, bool ReadOnly)
    : McadObject(Id, Key, Class + " on " + Layer)
{
    public override ObjectKind Kind => ObjectKind.Copper;
    public override bool Editable => !ReadOnly && Class is CopperClass.Zone or CopperClass.Region or CopperClass.New;

    public override bool SameAs(McadObject o) =>
        o is CopperObject c && c.Layer == Layer && (c.Net ?? "") == (Net ?? "") && c.Regions.Count == Regions.Count && Regions.All(r => c.Regions.Any(q => q.SameAs(r)));
}

/// <summary>A keepout (ref §4.5): its outline, the copper layers it is on, and its purposes (IDX's Purpose values:
/// Route, Via, ComponentPlacement, Other, Plane).</summary>
public sealed record KeepoutObject(IdxTuple Id, string? Key, string Label, IReadOnlyList<string> Layers, IReadOnlyList<string> Purposes, Region Outline, double? Lower, double? Upper)
    : McadObject(Id, Key, Label)
{
    public override ObjectKind Kind => ObjectKind.Keepout;
    public override bool Editable => true;

    public override bool SameAs(McadObject o) =>
        o is KeepoutObject k && k.Outline.SameAs(Outline) && k.Layers.OrderBy(x => x).SequenceEqual(Layers.OrderBy(x => x)) && k.Purposes.OrderBy(x => x).SequenceEqual(Purposes.OrderBy(x => x));
}

/// <summary>A peer's whole design: a baseline, then each change it accepted or made that SharedCopper took.</summary>
public sealed class Design
{
    public string Name { get; set; } = "";

    /// <summary>The header's CreationDateTime: the same for the design in every file (ref §5.3).</summary>
    public string? Created { get; set; }

    public List<StackupLayer> Stackup { get; } = new();

    /// <summary>Objects by their external id.</summary>
    public Dictionary<string, McadObject> Objects { get; } = new();

    public BoardObject? Board => Objects.Values.OfType<BoardObject>().FirstOrDefault();
    public double Thickness => Board?.Thickness ?? 1.6;

    public IEnumerable<T> All<T>() where T : McadObject => Objects.Values.OfType<T>();

    public void Put(McadObject o) => Objects[o.External] = o;

    /// <summary>A copper layer's z range: the stackup's, else a 35 µm skin on the face it is on.</summary>
    public (double Lower, double Upper) CopperZ(string layer)
    {
        var l = Stackup.FirstOrDefault(s => s.Name == layer);
        if (l != null) return (l.Lower, l.Upper);
        double t = Thickness;
        return layer == "F.Cu" ? (t - 0.035, t) : layer == "B.Cu" ? (0, 0.035) : (t / 2, t / 2);
    }

    public Design Clone()
    {
        var d = new Design { Name = Name, Created = Created };
        d.Stackup.AddRange(Stackup);
        foreach (var kv in Objects) d.Objects[kv.Key] = kv.Value;
        return d;
    }
}
