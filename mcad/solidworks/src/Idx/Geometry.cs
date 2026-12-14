using System;
using System.Collections.Generic;
using System.Linq;
using System.Xml.Serialization;

namespace SharedCopper.SolidWorks.Idx
{
    // Geometry in IDX's frame (docs/design/idx-reference.md §6): mm, X right, Y up, z = 0 at the board's
    // bottom face. The same helpers as server/src/mcad/idx.ts, so both sides chain, orient and compare
    // outlines alike.

    public sealed class Pt
    {
        [XmlAttribute] public double X;
        [XmlAttribute] public double Y;

        public Pt() { }
        public Pt(double x, double y) { X = x; Y = y; }

        public static bool Near(Pt p, Pt q, double tol = Geo.Tolerance) => Math.Abs(p.X - q.X) <= tol && Math.Abs(p.Y - q.Y) <= tol;
        public override string ToString() => $"({Geo.Fmt(X)}, {Geo.Fmt(Y)})";
    }

    /// <summary>One edge: straight (Sweep 0) or an arc of Sweep degrees, counter-clockwise positive (IDX Arc IncludeAngle).</summary>
    public sealed class Seg
    {
        public Pt A;
        public Pt B;
        [XmlAttribute] public double Sweep;

        public Seg() { }
        public Seg(Pt a, Pt b, double sweep = 0) { A = a; B = b; Sweep = sweep; }
        public Seg Reversed() => new Seg(B, A, -Sweep);
    }

    /// <summary>A closed contour: a circle, or edges joined end to end (the last ends where the first starts).</summary>
    public sealed class Loop
    {
        public List<Seg> Segs = new List<Seg>();
        /// <summary>Set for a full circle (Segs empty).</summary>
        public Pt Center;
        [XmlAttribute] public double Radius;

        [XmlIgnore] public bool IsCircle => Center != null;
        public static Loop Circle(Pt c, double r) => new Loop { Center = c, Radius = r };
        public static Loop Of(IEnumerable<Seg> segs) => new Loop { Segs = segs.ToList() };
        public Pt First => IsCircle ? Center : Segs[0].A;
    }

    /// <summary>A filled outline with holes.</summary>
    public sealed class Region
    {
        public Loop Outer;
        public List<Loop> Holes = new List<Loop>();
    }

    /// <summary>An open path swept with round ends: a track, or a slot's centre line (IDX thickness curves).</summary>
    public sealed class Stroke
    {
        public Pt A;
        public Pt B;
        [XmlAttribute] public double Sweep;
        [XmlAttribute] public double Width;
    }

    /// <summary>A 2D placement p' = [Xx Xy; Yx Yy] p + [Tx Ty] (column vectors, idx-reference.md §3.4).</summary>
    public sealed class Affine
    {
        [XmlAttribute] public double Xx = 1;
        [XmlAttribute] public double Xy;
        [XmlAttribute] public double Yx;
        [XmlAttribute] public double Yy = 1;
        [XmlAttribute] public double Tx;
        [XmlAttribute] public double Ty;

        public static Affine Identity => new Affine();
        [XmlIgnore] public double Det => Xx * Yy - Xy * Yx;
        public Pt Apply(Pt p) => new Pt(Xx * p.X + Xy * p.Y + Tx, Yx * p.X + Yy * p.Y + Ty);

        public Affine Then(Affine outer) => new Affine
        {
            Xx = outer.Xx * Xx + outer.Xy * Yx,
            Xy = outer.Xx * Xy + outer.Xy * Yy,
            Yx = outer.Yx * Xx + outer.Yy * Yx,
            Yy = outer.Yx * Xy + outer.Yy * Yy,
            Tx = outer.Xx * Tx + outer.Xy * Ty + outer.Tx,
            Ty = outer.Yx * Tx + outer.Yy * Ty + outer.Ty,
        };

        /// <summary>The inverse of an orthogonal placement (rotation, maybe mirrored).</summary>
        public Affine InverseOrthogonal() => new Affine
        {
            Xx = Xx, Xy = Yx, Yx = Xy, Yy = Yy,
            Tx = -(Xx * Tx + Yx * Ty), Ty = -(Xy * Tx + Yy * Ty),
        };

        /// <summary>The angle of the local X axis, degrees CCW (idx.ts placementOf: atan2(yx, xx), both sides).</summary>
        [XmlIgnore] public double AngleDeg => Geo.Normalize180(Math.Atan2(Yx, Xx) * 180 / Math.PI);

        /// <summary>A footprint placement (idx.ts placementMatrix): top R(θ); bottom R(θ)·diag(1,-1), det -1.</summary>
        public static Affine Placement(double deg, bool bottom, double tx, double ty)
        {
            var t = deg * Math.PI / 180;
            var c = Geo.Snap(Math.Cos(t));
            var s = Geo.Snap(Math.Sin(t));
            return bottom
                ? new Affine { Xx = c, Xy = s, Yx = s, Yy = -c, Tx = tx, Ty = ty }
                : new Affine { Xx = c, Xy = -s, Yx = s, Yy = c, Tx = tx, Ty = ty };
        }

        public bool Same(Affine o, double tol = Geo.Tolerance, double angTol = 1e-7) =>
            Math.Abs(Xx - o.Xx) <= angTol && Math.Abs(Xy - o.Xy) <= angTol && Math.Abs(Yx - o.Yx) <= angTol &&
            Math.Abs(Yy - o.Yy) <= angTol && Math.Abs(Tx - o.Tx) <= tol && Math.Abs(Ty - o.Ty) <= tol;

        public override string ToString() => $"[{Geo.Fmt(Xx, 9)} {Geo.Fmt(Xy, 9)}; {Geo.Fmt(Yx, 9)} {Geo.Fmt(Yy, 9)}] + ({Geo.Fmt(Tx)}, {Geo.Fmt(Ty)})";
    }

    public static class Geo
    {
        /// <summary>mm: idx-reference.md §6.4 compares with 1e-4 mm.</summary>
        public const double Tolerance = 1e-4;

        /// <summary>A number as IDX writes it: at most @decimals decimals, trailing zeros stripped, no exponent (idx.ts fmt).</summary>
        public static string Fmt(double v, int decimals = 6)
        {
            var s = v.ToString("F" + decimals, System.Globalization.CultureInfo.InvariantCulture);
            if (s.Contains(".")) s = s.TrimEnd('0').TrimEnd('.');
            return s == "-0" ? "0" : s;
        }

        /// <summary>Matrix entries snapped to 0 and ±1 (idx.ts snap).</summary>
        public static double Snap(double v)
        {
            if (Math.Abs(v) < 1e-12) return 0;
            if (Math.Abs(v - 1) < 1e-9) return 1;
            if (Math.Abs(v + 1) < 1e-9) return -1;
            return v;
        }

        public static double Normalize180(double deg)
        {
            var a = deg % 360;
            if (a <= -180) a += 360;
            if (a > 180) a -= 360;
            return Math.Round(a * 1e6) / 1e6 + 0.0;
        }

        /// <summary>The signed sweep (degrees, CCW positive) of the arc from a through m to b; 0 when in line.</summary>
        public static double SweepThrough(Pt a, Pt m, Pt b)
        {
            var d = 2 * (a.X * (m.Y - b.Y) + m.X * (b.Y - a.Y) + b.X * (a.Y - m.Y));
            if (Math.Abs(d) < 1e-15) return 0;
            double a2 = a.X * a.X + a.Y * a.Y, m2 = m.X * m.X + m.Y * m.Y, b2 = b.X * b.X + b.Y * b.Y;
            var c = new Pt((a2 * (m.Y - b.Y) + m2 * (b.Y - a.Y) + b2 * (a.Y - m.Y)) / d, (a2 * (b.X - m.X) + m2 * (a.X - b.X) + b2 * (m.X - a.X)) / d);
            const double tau = 2 * Math.PI;
            double Ang(Pt p) => Math.Atan2(p.Y - c.Y, p.X - c.X);
            double Norm(double t) => ((t % tau) + tau) % tau;
            var full = Norm(Ang(b) - Ang(a));
            var toMid = Norm(Ang(m) - Ang(a));
            return (toMid < full ? full : full - tau) * 180 / Math.PI;
        }

        /// <summary>An arc's centre from its chord and sweep (idx-reference.md §6.3).</summary>
        public static Pt ArcCentre(Seg s)
        {
            var dx = s.B.X - s.A.X;
            var dy = s.B.Y - s.A.Y;
            var c = Math.Sqrt(dx * dx + dy * dy);
            var h = c / 2 / Math.Tan(s.Sweep * Math.PI / 360);
            return new Pt((s.A.X + s.B.X) / 2 - dy / c * h, (s.A.Y + s.B.Y) / 2 + dx / c * h);
        }

        /// <summary>The point at fraction t along an arc (or a line).</summary>
        public static Pt Along(Seg s, double t)
        {
            if (s.Sweep == 0) return new Pt(s.A.X + (s.B.X - s.A.X) * t, s.A.Y + (s.B.Y - s.A.Y) * t);
            var o = ArcCentre(s);
            var a = s.Sweep * Math.PI / 180 * t;
            double vx = s.A.X - o.X, vy = s.A.Y - o.Y;
            return new Pt(o.X + vx * Math.Cos(a) - vy * Math.Sin(a), o.Y + vx * Math.Sin(a) + vy * Math.Cos(a));
        }

        public static List<Pt> Flatten(Loop l)
        {
            if (l.IsCircle)
                return Enumerable.Range(0, 32).Select(i => new Pt(l.Center.X + l.Radius * Math.Cos(i * Math.PI / 16), l.Center.Y + l.Radius * Math.Sin(i * Math.PI / 16))).ToList();
            var out_ = new List<Pt>();
            foreach (var s in l.Segs)
            {
                out_.Add(s.A);
                if (s.Sweep == 0) continue;
                for (var i = 1; i < 8; i++) out_.Add(Along(s, i / 8.0));
            }
            return out_;
        }

        public static double Area(Loop l)
        {
            if (l.IsCircle) return Math.PI * l.Radius * l.Radius;
            var p = Flatten(l);
            double a = 0;
            for (var i = 0; i < p.Count; i++)
            {
                var q = p[(i + 1) % p.Count];
                a += p[i].X * q.Y - q.X * p[i].Y;
            }
            return a / 2;
        }

        public static Loop Reversed(Loop l) => l.IsCircle ? l : Loop.Of(l.Segs.Select(s => s.Reversed()).Reverse());

        /// <summary>Outer boundaries CCW, holes CW.</summary>
        public static Loop Oriented(Loop l, bool ccw) => l.IsCircle || (Area(l) > 0) == ccw ? l : Reversed(l);

        public static Loop Transformed(Loop l, Affine m)
        {
            if (l.IsCircle) return Loop.Circle(m.Apply(l.Center), l.Radius * Math.Sqrt(Math.Abs(m.Det)));
            var flip = m.Det < 0 ? -1 : 1;
            return Loop.Of(l.Segs.Select(s => new Seg(m.Apply(s.A), m.Apply(s.B), s.Sweep * flip)));
        }

        public static Region Transformed(Region r, Affine m) => new Region
        {
            Outer = Oriented(Transformed(r.Outer, m), true),
            Holes = r.Holes.Select(h => Oriented(Transformed(h, m), false)).ToList(),
        };

        public static bool Inside(Pt p, Loop l)
        {
            if (l.IsCircle) return Math.Pow(p.X - l.Center.X, 2) + Math.Pow(p.Y - l.Center.Y, 2) < l.Radius * l.Radius;
            var poly = Flatten(l);
            var inn = false;
            for (int i = 0, j = poly.Count - 1; i < poly.Count; j = i++)
            {
                var a = poly[i];
                var b = poly[j];
                if ((a.Y > p.Y) != (b.Y > p.Y) && p.X < (b.X - a.X) * (p.Y - a.Y) / (b.Y - a.Y) + a.X) inn = !inn;
            }
            return inn;
        }

        /// <summary>A point well inside a loop's boundary, for containment tests between loops that touch.</summary>
        static Pt Probe(Loop l)
        {
            if (l.IsCircle) return new Pt(l.Center.X + l.Radius, l.Center.Y);
            return Along(l.Segs[0], 0.5);
        }

        /// <summary>Filled loops and the cuts from them, as regions: each cut goes to the region containing it (idx.ts regionsOf).</summary>
        public static List<Region> RegionsOf(IEnumerable<Loop> solids, IEnumerable<Loop> cuts)
        {
            var regions = solids.Select(s => new Region { Outer = Oriented(s, true) }).ToList();
            foreach (var c in cuts)
                regions.FirstOrDefault(r => Inside(c.First, r.Outer))?.Holes.Add(Oriented(c, false));
            return regions;
        }

        /// <summary>Closed loops in one plane (a sketch) as regions, by nesting: even depth fills, odd depth is a hole of its parent.</summary>
        public static List<Region> RegionsByNesting(List<Loop> loops)
        {
            var sorted = loops.OrderByDescending(l => Math.Abs(Area(l))).ToList();
            var depth = new int[sorted.Count];
            var parent = new int[sorted.Count];
            var regions = new Dictionary<int, Region>();
            for (var i = 0; i < sorted.Count; i++)
            {
                parent[i] = -1;
                var probe = Probe(sorted[i]);
                for (var j = i - 1; j >= 0; j--)
                    if (Inside(probe, sorted[j]) && (parent[i] < 0 || depth[j] > depth[parent[i]])) parent[i] = j;
                depth[i] = parent[i] < 0 ? 0 : depth[parent[i]] + 1;
                if (depth[i] % 2 == 0) regions[i] = new Region { Outer = Oriented(sorted[i], true) };
                else regions[parent[i]].Holes.Add(Oriented(sorted[i], false));
            }
            return regions.OrderBy(kv => kv.Key).Select(kv => kv.Value).ToList();
        }

        /// <summary>Curves that join end to end (within 1e-4 mm) as closed loops (idx.ts chain). Open chains are dropped.</summary>
        public static List<Loop> Chain(IEnumerable<Seg> all, double tol = Tolerance)
        {
            var left = all.Where(s => s.Sweep != 0 || !Pt.Near(s.A, s.B, 1e-9)).ToList();
            var loops = new List<Loop>();
            while (left.Count > 0)
            {
                var cur = new List<Seg> { left[0] };
                left.RemoveAt(0);
                for (;;)
                {
                    if (Pt.Near(cur[cur.Count - 1].B, cur[0].A, tol) && (cur.Count > 1 || cur[0].Sweep != 0))
                    {
                        loops.Add(Loop.Of(cur));
                        break;
                    }
                    var end = cur[cur.Count - 1].B;
                    var i = left.FindIndex(s => Pt.Near(s.A, end, tol) || Pt.Near(s.B, end, tol));
                    if (i < 0) break;
                    var n = left[i];
                    left.RemoveAt(i);
                    cur.Add(Pt.Near(n.A, end, tol) ? n : n.Reversed());
                }
            }
            return loops;
        }

        /// <summary>A stroke's outline: two sides and round ends (IDX thickness curves, idx-reference.md §6.3).</summary>
        public static Loop StrokeOutline(Stroke s)
        {
            var r = s.Width / 2;
            if (Pt.Near(s.A, s.B, 1e-9) && s.Sweep == 0) return Loop.Circle(s.A, r);
            if (s.Sweep == 0)
            {
                double dx = s.B.X - s.A.X, dy = s.B.Y - s.A.Y, len = Math.Sqrt(dx * dx + dy * dy);
                double nx = -dy / len * r, ny = dx / len * r; // left normal
                var a1 = new Pt(s.A.X - nx, s.A.Y - ny);
                var b1 = new Pt(s.B.X - nx, s.B.Y - ny);
                var b2 = new Pt(s.B.X + nx, s.B.Y + ny);
                var a2 = new Pt(s.A.X + nx, s.A.Y + ny);
                return Loop.Of(new[] { new Seg(a1, b1), new Seg(b1, b2, 180), new Seg(b2, a2), new Seg(a2, a1, 180) });
            }
            var o = ArcCentre(new Seg(s.A, s.B, s.Sweep));
            var R = Math.Sqrt(Math.Pow(s.A.X - o.X, 2) + Math.Pow(s.A.Y - o.Y, 2));
            Pt Scaled(Pt p, double k) => new Pt(o.X + (p.X - o.X) * k, o.Y + (p.Y - o.Y) * k);
            var outerA = Scaled(s.A, (R + r) / R);
            var outerB = Scaled(s.B, (R + r) / R);
            var innerA = Scaled(s.A, (R - r) / R);
            var innerB = Scaled(s.B, (R - r) / R);
            // Along the outer side, round the end, back along the inner side, round the start (cap sense follows the sweep)
            var cap = s.Sweep > 0 ? 180 : -180;
            return Oriented(Loop.Of(new[]
            {
                new Seg(outerA, outerB, s.Sweep), new Seg(outerB, innerB, cap),
                new Seg(innerB, innerA, -s.Sweep), new Seg(innerA, outerA, cap),
            }), true);
        }

        /// <summary>Starting at the lowest point (x, then y), outer CCW / hole CW: equal outlines compare equal.</summary>
        static Loop Canonical(Loop l, bool ccw)
        {
            l = Oriented(l, ccw);
            if (l.IsCircle) return l;
            var i = 0;
            for (var j = 0; j < l.Segs.Count; j++)
            {
                var m = l.Segs[i].A;
                var a = l.Segs[j].A;
                if (a.X < m.X - Tolerance || (Math.Abs(a.X - m.X) <= Tolerance && a.Y < m.Y)) i = j;
            }
            return Loop.Of(l.Segs.Skip(i).Concat(l.Segs.Take(i)));
        }

        /// <summary>Two segments with the same ends bend the same way: both lines, or arcs whose midpoints agree within
        /// @tol (a sweep compared in degrees would fail on the micrometre a sketch solver leaves).</summary>
        static bool SameBulge(Seg a, Seg b, double tol) =>
            (a.Sweep == 0) == (b.Sweep == 0) && (a.Sweep == 0 || (Math.Sign(a.Sweep) == Math.Sign(b.Sweep) && Pt.Near(Along(a, 0.5), Along(b, 0.5), tol)));

        /// <summary>Whether two sets of loops are the same, loop for loop (order, start point and winding aside).</summary>
        public static bool SameLoops(IList<Loop> a, IList<Loop> b, double tol = 1e-3)
        {
            if (a.Count != b.Count) return false;
            var left = b.ToList();
            foreach (var l in a)
            {
                var i = left.FindIndex(m => SameLoop(l, m, true, tol));
                if (i < 0) return false;
                left.RemoveAt(i);
            }
            return true;
        }

        static bool SameLoop(Loop a, Loop b, bool ccw, double tol)
        {
            if (a.IsCircle || b.IsCircle)
                return a.IsCircle && b.IsCircle && Pt.Near(a.Center, b.Center, tol) && Math.Abs(a.Radius - b.Radius) <= tol;
            a = Canonical(MergeCollinear(a), ccw);
            b = Canonical(MergeCollinear(b), ccw);
            if (a.Segs.Count != b.Segs.Count) return false;
            for (var i = 0; i < a.Segs.Count; i++)
                if (!Pt.Near(a.Segs[i].A, b.Segs[i].A, tol) || !Pt.Near(a.Segs[i].B, b.Segs[i].B, tol) || !SameBulge(a.Segs[i], b.Segs[i], tol))
                    return false;
            return true;
        }

        /// <summary>Straight edges that continue in the same direction, joined (a sketch may split a line).</summary>
        static Loop MergeCollinear(Loop l)
        {
            if (l.IsCircle || l.Segs.Count < 3) return l;
            var segs = new List<Seg>(l.Segs);
            bool Collinear(Seg p, Seg q)
            {
                if (p.Sweep != 0 || q.Sweep != 0) return false;
                double ux = p.B.X - p.A.X, uy = p.B.Y - p.A.Y, vx = q.B.X - q.A.X, vy = q.B.Y - q.A.Y;
                var cross = ux * vy - uy * vx;
                var len = Math.Sqrt(ux * ux + uy * uy) * Math.Sqrt(vx * vx + vy * vy);
                return len > 0 && Math.Abs(cross) / len < 1e-9 && ux * vx + uy * vy > 0;
            }
            for (var changed = true; changed && segs.Count > 2;)
            {
                changed = false;
                for (var i = 0; i < segs.Count && segs.Count > 2; i++)
                {
                    var j = (i + 1) % segs.Count;
                    if (!Collinear(segs[i], segs[j])) continue;
                    segs[i] = new Seg(segs[i].A, segs[j].B);
                    segs.RemoveAt(j);
                    changed = true;
                    break;
                }
            }
            return Loop.Of(segs);
        }

        static string SortKey(Loop l)
        {
            var p = l.IsCircle ? l.Center : Canonical(l, true).Segs[0].A;
            return $"{Math.Round(p.X, 3):F3},{Math.Round(p.Y, 3):F3}";
        }

        /// <summary>Whether two sets of regions describe the same outline (order, start point and winding aside).</summary>
        public static bool SameRegions(IList<Region> a, IList<Region> b, double tol = 1e-3)
        {
            if (a.Count != b.Count) return false;
            var aa = a.OrderBy(r => SortKey(r.Outer)).ToList();
            var bb = b.OrderBy(r => SortKey(r.Outer)).ToList();
            for (var i = 0; i < aa.Count; i++)
            {
                if (!SameLoop(aa[i].Outer, bb[i].Outer, true, tol) || aa[i].Holes.Count != bb[i].Holes.Count) return false;
                var ha = aa[i].Holes.OrderBy(SortKey).ToList();
                var hb = bb[i].Holes.OrderBy(SortKey).ToList();
                for (var k = 0; k < ha.Count; k++)
                    if (!SameLoop(ha[k], hb[k], false, tol)) return false;
            }
            return true;
        }
    }
}
