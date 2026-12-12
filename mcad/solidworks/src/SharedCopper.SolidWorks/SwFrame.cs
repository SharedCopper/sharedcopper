// SPDX-License-Identifier: AGPL-3.0-or-later
//
// IDX's frame in SOLIDWORKS (plans/mcad-sync.md, step 4): the board lies on the Top Plane, so SOLIDWORKS
// (X, Y, Z) = IDX (x, z, -y), in metres where IDX has mm. A proper rotation (-90 degrees about X): a top view shows
// the board as SharedCopper does, and a part built the same way has its own IDX frame in its own space.

using System;

namespace SharedCopper.SolidWorks;

/// <summary>A 3D rigid transform: x' = R·x + t (R 3x3 row-major; t in the same units as x).</summary>
public readonly struct Rigid
{
    public readonly double[] R;
    public readonly double[] T;

    public Rigid(double[] r, double[] t)
    {
        R = r;
        T = t;
    }

    public static readonly Rigid Identity = new(new double[] { 1, 0, 0, 0, 1, 0, 0, 0, 1 }, new double[3]);

    public double[] Apply(double[] p) => new[]
    {
        R[0] * p[0] + R[1] * p[1] + R[2] * p[2] + T[0],
        R[3] * p[0] + R[4] * p[1] + R[5] * p[2] + T[1],
        R[6] * p[0] + R[7] * p[1] + R[8] * p[2] + T[2],
    };

    /// <summary>this ∘ b: b first, then this.</summary>
    public Rigid Compose(Rigid b)
    {
        var r = new double[9];
        for (int i = 0; i < 3; i++)
            for (int j = 0; j < 3; j++)
                r[i * 3 + j] = R[i * 3] * b.R[j] + R[i * 3 + 1] * b.R[3 + j] + R[i * 3 + 2] * b.R[6 + j];
        return new Rigid(r, Apply(b.T));
    }

    public Rigid Inverse()
    {
        var rt = new[] { R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8] };
        var t = new Rigid(rt, new double[3]).Apply(T);
        return new Rigid(rt, new[] { -t[0], -t[1], -t[2] });
    }
}

public static class SwFrame
{
    public const double M = 0.001;

    /// <summary>IDX point (mm) to SOLIDWORKS model space (m).</summary>
    public static double[] ToSw(double x, double y, double z) => new[] { x * M, z * M, -y * M };

    /// <summary>SOLIDWORKS model space (m) to IDX (mm): (x, y, z).</summary>
    public static (double X, double Y, double Z) FromSw(double[] p) => (p[0] / M, -p[2] / M, p[1] / M);

    // P maps IDX to SOLIDWORKS axes: rows are SOLIDWORKS X, Y, Z in IDX terms
    private static readonly double[] P = { 1, 0, 0, 0, 0, 1, 0, -1, 0 };

    private static double[] Mul(double[] a, double[] b)
    {
        var r = new double[9];
        for (int i = 0; i < 3; i++)
            for (int j = 0; j < 3; j++)
                r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
        return r;
    }

    private static double[] Transpose(double[] a) => new[] { a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8] };

    /// <summary>A component's placement (IDX d2 matrix, translation in mm) as a SOLIDWORKS transform (m). Top: the
    /// part stands on z = T; bottom (det -1): mirrored about its X axis and upside down at z = 0 (ref §4.4), which
    /// in 3D is R(θ)·diag(1, -1, -1), a proper rotation.</summary>
    public static Rigid Placement(SharedCopper.Mcad.Affine m, double boardThickness)
    {
        bool bottom = m.Det < 0;
        var idx = new[] { m.Xx, m.Xy, 0, m.Yx, m.Yy, 0, 0, 0, bottom ? -1.0 : 1.0 };
        var r = Mul(Mul(P, idx), Transpose(P));
        var t = ToSw(m.Tx, m.Ty, bottom ? 0 : boardThickness);
        return new Rigid(r, t);
    }

    /// <summary>A SOLIDWORKS transform back to an IDX placement, its z (mm), and how far it tilts off the board's
    /// plane (degrees: 0 when it stands flat on either face).</summary>
    public static (SharedCopper.Mcad.Affine Placement, double Z, double Tilt) PlacementOf(Rigid t)
    {
        var idx = Mul(Mul(Transpose(P), t.R), P);
        var (x, y, z) = FromSw(t.T);
        // The local z axis's image: (idx[2], idx[5], idx[8]); flat means ±(0, 0, 1)
        double tilt = Math.Acos(Math.Min(1, Math.Abs(idx[8]))) * 180 / Math.PI;
        var m = new SharedCopper.Mcad.Affine(idx[0], idx[1], idx[3], idx[4], x, y);
        // Re-orthonormalize the 2D part (a tilt leaves it short): its angle and side are what count
        double s = Math.Sign(idx[8]) == 0 ? 1 : Math.Sign(idx[8]);
        double ang = Math.Atan2(m.Yx, m.Xx);
        double c = Math.Cos(ang), sn = Math.Sin(ang);
        var flat = s > 0 ? new SharedCopper.Mcad.Affine(c, -sn, sn, c, x, y) : new SharedCopper.Mcad.Affine(c, sn, sn, -c, x, y);
        return (flat, z, tilt);
    }

    /// <summary>SOLIDWORKS MathTransform.ArrayData (16 doubles: the images of the X, Y and Z axes, the translation,
    /// the scale) for @p t.</summary>
    public static double[] ArrayData(Rigid t) => new[]
    {
        t.R[0], t.R[3], t.R[6],
        t.R[1], t.R[4], t.R[7],
        t.R[2], t.R[5], t.R[8],
        t.T[0], t.T[1], t.T[2],
        1, 0, 0, 0,
    };

    public static Rigid FromArrayData(double[] a)
    {
        double s = a.Length > 12 && a[12] != 0 ? a[12] : 1;
        return new Rigid(new[] { a[0] * s, a[3] * s, a[6] * s, a[1] * s, a[4] * s, a[7] * s, a[2] * s, a[5] * s, a[8] * s }, new[] { a[9], a[10], a[11] });
    }
}
