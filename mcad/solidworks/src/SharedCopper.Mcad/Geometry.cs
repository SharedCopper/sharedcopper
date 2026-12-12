// SPDX-License-Identifier: AGPL-3.0-or-later
//
// 2D geometry in IDX's frame (mm, Y up; docs/design/idx-reference.md §6): points, loops of lines and arcs,
// regions with holes, and the placement matrices IDX writes. A port of the helpers in server/src/mcad/idx.ts, so
// the two sides agree on what equal means.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;

namespace SharedCopper.Mcad;

public readonly record struct Pt(double X, double Y)
{
    public static Pt operator +(Pt a, Pt b) => new(a.X + b.X, a.Y + b.Y);
    public static Pt operator -(Pt a, Pt b) => new(a.X - b.X, a.Y - b.Y);
    public double Length => Math.Sqrt(X * X + Y * Y);

    public bool Near(Pt o, double tol = Geo.Tolerance) => Math.Abs(X - o.X) <= tol && Math.Abs(Y - o.Y) <= tol;

    public override string ToString() => $"({Geo.Fmt(X)}, {Geo.Fmt(Y)})";
}

/// <summary>A line (Sweep 0) or an arc from A to B sweeping Sweep degrees, CCW positive (ref §6.3).</summary>
public readonly record struct Seg(Pt A, Pt B, double Sweep)
{
    public Seg Reversed => new(B, A, -Sweep);

    /// <summary>An arc's centre: on the left of A->B for a CCW sweep under 180.</summary>
    public Pt Centre
    {
        get
        {
            double dx = B.X - A.X, dy = B.Y - A.Y;
            double c = Math.Sqrt(dx * dx + dy * dy);
            double h = c / 2 / Math.Tan(Sweep * Math.PI / 360);
            return new Pt((A.X + B.X) / 2 - dy / c * h, (A.Y + B.Y) / 2 + dx / c * h);
        }
    }

    public double Radius => Sweep == 0 ? double.PositiveInfinity : (A - Centre).Length;

    /// <summary>The point halfway along the segment.</summary>
    public Pt Mid
    {
        get
        {
            if (Sweep == 0) return new Pt((A.X + B.X) / 2, (A.Y + B.Y) / 2);
            var o = Centre;
            double t = Sweep * Math.PI / 360;
            double vx = A.X - o.X, vy = A.Y - o.Y;
            return new Pt(o.X + vx * Math.Cos(t) - vy * Math.Sin(t), o.Y + vx * Math.Sin(t) + vy * Math.Cos(t));
        }
    }
}

/// <summary>A closed loop: a circle, or segments joined end to end (the last ends where the first starts).</summary>
public sealed class Loop
{
    public Pt? CircleCentre { get; }
    public double CircleRadius { get; }
    public IReadOnlyList<Seg> Segs { get; }

    public bool IsCircle => CircleCentre.HasValue;

    private Loop(Pt? c, double r, IReadOnlyList<Seg> segs)
    {
        CircleCentre = c;
        CircleRadius = r;
        Segs = segs;
    }

    public static Loop Circle(Pt c, double r) => new(c, r, Array.Empty<Seg>());

    public static Loop Of(IEnumerable<Seg> segs)
    {
        var list = segs.ToList();
        if (list.Count == 0) throw new ArgumentException("a loop has at least one segment");
        return new Loop(null, 0, list);
    }

    /// <summary>A closed polygon through @p points (the last joins the first).</summary>
    public static Loop Polygon(params Pt[] points) => Of(points.Select((p, i) => new Seg(p, points[(i + 1) % points.Length], 0)));

    public Pt FirstPoint => IsCircle ? CircleCentre!.Value : Segs[0].A;

    /// <summary>Points along the loop: corners, and 8 steps per arc (32 around a circle). For areas and insideness.</summary>
    public IReadOnlyList<Pt> Flatten()
    {
        var out_ = new List<Pt>();
        if (IsCircle)
        {
            var c = CircleCentre!.Value;
            for (int i = 0; i < 32; i++) out_.Add(new Pt(c.X + CircleRadius * Math.Cos(i * Math.PI / 16), c.Y + CircleRadius * Math.Sin(i * Math.PI / 16)));
            return out_;
        }
        foreach (var s in Segs)
        {
            out_.Add(s.A);
            if (s.Sweep == 0) continue;
            var o = s.Centre;
            for (int i = 1; i < 8; i++)
            {
                double t = s.Sweep * Math.PI * i / 1440;
                double vx = s.A.X - o.X, vy = s.A.Y - o.Y;
                out_.Add(new Pt(o.X + vx * Math.Cos(t) - vy * Math.Sin(t), o.Y + vx * Math.Sin(t) + vy * Math.Cos(t)));
            }
        }
        return out_;
    }

    /// <summary>Signed area: positive for CCW.</summary>
    public double Area
    {
        get
        {
            if (IsCircle) return Math.PI * CircleRadius * CircleRadius;
            var p = Flatten();
            double a = 0;
            for (int i = 0; i < p.Count; i++)
            {
                var q = p[(i + 1) % p.Count];
                a += p[i].X * q.Y - q.X * p[i].Y;
            }
            return a / 2;
        }
    }

    public Loop Reversed() => IsCircle ? this : Of(Segs.Reverse().Select(s => s.Reversed));

    /// <summary>Outer boundaries CCW, holes CW (ref §6.3).</summary>
    public Loop Oriented(bool ccw) => IsCircle || (Area > 0) == ccw ? this : Reversed();

    public Loop Transformed(Affine m)
    {
        if (IsCircle) return Circle(m.Apply(CircleCentre!.Value), CircleRadius * Math.Sqrt(Math.Abs(m.Det)));
        double flip = m.Det < 0 ? -1 : 1;
        return Of(Segs.Select(s => new Seg(m.Apply(s.A), m.Apply(s.B), s.Sweep * flip)));
    }

    public bool Contains(Pt p)
    {
        var poly = Flatten();
        bool inside = false;
        for (int i = 0, j = poly.Count - 1; i < poly.Count; j = i++)
        {
            var a = poly[i];
            var b = poly[j];
            if ((a.Y > p.Y) != (b.Y > p.Y) && p.X < (b.X - a.X) * (p.Y - a.Y) / (b.Y - a.Y) + a.X) inside = !inside;
        }
        return inside;
    }

    /// <summary>Whether two loops are the same shape (within @p tol mm), however they were walked: same start
    /// point or not, same direction or not. Arcs compare by their end points and sweep.</summary>
    public bool SameAs(Loop o, double tol = 1e-3)
    {
        if (IsCircle || o.IsCircle)
            return IsCircle && o.IsCircle && CircleCentre!.Value.Near(o.CircleCentre!.Value, tol) && Math.Abs(CircleRadius - o.CircleRadius) <= tol;
        var a = Oriented(true).Segs;
        var b = o.Oriented(true).Segs;
        if (a.Count != b.Count) return false;
        for (int shift = 0; shift < b.Count; shift++)
        {
            bool all = true;
            for (int i = 0; i < a.Count && all; i++)
            {
                var s = a[i];
                var t = b[(i + shift) % b.Count];
                all = s.A.Near(t.A, tol) && s.B.Near(t.B, tol) && Math.Abs(s.Sweep - t.Sweep) <= 1e-3;
            }
            if (all) return true;
        }
        return false;
    }

    public override string ToString() =>
        IsCircle ? $"circle {CircleCentre} r{Geo.Fmt(CircleRadius)}" : string.Join(" ", Segs.Select(s => s.Sweep == 0 ? $"{s.A}" : $"{s.A} arc{Geo.Fmt(s.Sweep)}"));
}

/// <summary>A filled outline and the holes in it.</summary>
public sealed record Region(Loop Outer, IReadOnlyList<Loop> Holes)
{
    public bool SameAs(Region o, double tol = 1e-3) =>
        Outer.SameAs(o.Outer, tol) && Holes.Count == o.Holes.Count && Holes.All(h => o.Holes.Any(k => k.SameAs(h, tol)));

    public Region Transformed(Affine m) => new(Outer.Transformed(m).Oriented(true), Holes.Select(h => h.Transformed(m).Oriented(false)).ToList());
}

/// <summary>A 2D affine map: x' = xx*x + xy*y + tx, y' = yx*x + yy*y + ty (ref §3.4, column vectors).</summary>
public readonly record struct Affine(double Xx, double Xy, double Yx, double Yy, double Tx, double Ty)
{
    public static readonly Affine Identity = new(1, 0, 0, 1, 0, 0);

    public double Det => Xx * Yy - Xy * Yx;

    public Pt Apply(Pt p) => new(Xx * p.X + Xy * p.Y + Tx, Yx * p.X + Yy * p.Y + Ty);

    /// <summary>this ∘ b: b first, then this.</summary>
    public Affine Compose(Affine b) => new(
        Xx * b.Xx + Xy * b.Yx, Xx * b.Xy + Xy * b.Yy,
        Yx * b.Xx + Yy * b.Yx, Yx * b.Xy + Yy * b.Yy,
        Xx * b.Tx + Xy * b.Ty + Tx, Yx * b.Tx + Yy * b.Ty + Ty);

    /// <summary>The inverse of an orthonormal map (rotations and mirrors: every placement IDX writes).</summary>
    public Affine InverseOrthonormal() => new(Xx, Yx, Xy, Yy, -(Xx * Tx + Yx * Ty), -(Xy * Tx + Yy * Ty));

    /// <summary>A footprint's placement (ref §4.4): top R(rot); bottom R(rot)·diag(1,-1), det -1. The same as the
    /// server's placementMatrix.</summary>
    public static Affine Placement(double rotDeg, Side side, double tx, double ty)
    {
        double t = rotDeg * Math.PI / 180;
        double c = Geo.Snap(Math.Cos(t)), s = Geo.Snap(Math.Sin(t));
        return side == Side.Top ? new Affine(c, -s, s, c, tx, ty) : new Affine(c, s, s, -c, tx, ty);
    }

    /// <summary>The angle (degrees, (-180, 180]) and side of a placement matrix (det &lt; 0 is the bottom).</summary>
    public (double Rot, Side Side) PlacementOf() => (Geo.Normalize180(Math.Atan2(Yx, Xx) * 180 / Math.PI), Det < 0 ? Side.Bottom : Side.Top);
}

public enum Side
{
    Top,
    Bottom,
}

public static class Geo
{
    /// <summary>Lengths compare within 1e-4 mm (ref §6.4).</summary>
    public const double Tolerance = 1e-4;

    /// <summary>A number as IDX writes it: at most @p decimals decimals, trailing zeros stripped, no exponent.</summary>
    public static string Fmt(double v, int decimals = 6)
    {
        var s = Math.Round(v, decimals, MidpointRounding.AwayFromZero).ToString("F" + decimals, CultureInfo.InvariantCulture);
        if (s.Contains('.')) s = s.TrimEnd('0').TrimEnd('.');
        return s == "-0" ? "0" : s;
    }

    /// <summary>Matrix entries snapped to 0 and ±1 (ref §6.4).</summary>
    public static double Snap(double v) => Math.Abs(v) < 1e-12 ? 0 : Math.Abs(v - 1) < 1e-9 ? 1 : Math.Abs(v + 1) < 1e-9 ? -1 : v;

    public static double Normalize180(double deg)
    {
        double a = deg % 360;
        if (a <= -180) a += 360;
        if (a > 180) a -= 360;
        return Math.Round(a * 1e6) / 1e6 + 0.0;
    }

    /// <summary>The signed sweep (degrees, CCW positive) of the arc from @p a through @p m to @p b; 0 when in line.</summary>
    public static double SweepThrough(Pt a, Pt m, Pt b)
    {
        double d = 2 * (a.X * (m.Y - b.Y) + m.X * (b.Y - a.Y) + b.X * (a.Y - m.Y));
        if (Math.Abs(d) < 1e-15) return 0;
        double a2 = a.X * a.X + a.Y * a.Y, m2 = m.X * m.X + m.Y * m.Y, b2 = b.X * b.X + b.Y * b.Y;
        var c = new Pt((a2 * (m.Y - b.Y) + m2 * (b.Y - a.Y) + b2 * (a.Y - m.Y)) / d, (a2 * (b.X - m.X) + m2 * (a.X - b.X) + b2 * (m.X - a.X)) / d);
        double tau = 2 * Math.PI;
        double Ang(Pt p) => Math.Atan2(p.Y - c.Y, p.X - c.X);
        double Norm(double t) => (t % tau + tau) % tau;
        double full = Norm(Ang(b) - Ang(a));
        double toMid = Norm(Ang(m) - Ang(a));
        return (toMid < full ? full : full - tau) * 180 / Math.PI;
    }

    /// <summary>Segments that join end to end (within the tolerance) as closed loops (ref §6.3). Open chains are
    /// dropped.</summary>
    public static List<Loop> Chain(IEnumerable<Seg> all)
    {
        var left = all.Where(s => s.Sweep != 0 || !s.A.Near(s.B, 1e-9)).ToList();
        var loops = new List<Loop>();
        while (left.Count > 0)
        {
            var cur = new List<Seg> { left[0] };
            left.RemoveAt(0);
            for (; ; )
            {
                if (cur[cur.Count - 1].B.Near(cur[0].A) && (cur.Count > 1 || cur[0].Sweep != 0))
                {
                    loops.Add(Loop.Of(cur));
                    break;
                }
                var end = cur[cur.Count - 1].B;
                int i = left.FindIndex(s => s.A.Near(end) || s.B.Near(end));
                if (i < 0) break;
                var s = left[i];
                left.RemoveAt(i);
                cur.Add(s.A.Near(end) ? s : s.Reversed);
            }
        }
        return loops;
    }

    /// <summary>Filled loops and the loops cut from them, as regions: each cut goes to the region containing it
    /// (ref §3.5). Cuts in no region are dropped.</summary>
    public static List<Region> Regions(IEnumerable<Loop> solids, IEnumerable<Loop> cuts)
    {
        var outers = solids.Select(s => s.Oriented(true)).ToList();
        var holes = outers.Select(_ => new List<Loop>()).ToList();
        foreach (var c in cuts)
        {
            int i = outers.FindIndex(o => o.Contains(c.FirstPoint));
            if (i >= 0) holes[i].Add(c.Oriented(false));
        }
        return outers.Select((o, i) => new Region(o, holes[i])).ToList();
    }
}
