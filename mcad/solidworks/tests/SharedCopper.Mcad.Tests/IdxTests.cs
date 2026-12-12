// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The add-in's IDX against the server's: the server's baseline, proposal and answer for its test board
// (server/test/mcad-fixture.ts modelA -> modelB) read here as the server meant them, and the add-in's own proposal
// and answer written to tests/fixtures/addin for the server's reader (server/test/mcad-addin-test.ts).

using System;
using System.IO;
using System.Linq;
using SharedCopper.Mcad;
using SharedCopper.Mcad.Idx;
using Xunit;

namespace SharedCopper.Mcad.Tests;

public static class Fixtures
{
    public static string Dir(string sub)
    {
        for (var d = new DirectoryInfo(AppContext.BaseDirectory); d != null; d = d.Parent)
        {
            var f = Path.Combine(d.FullName, "tests", "fixtures", sub);
            if (Directory.Exists(Path.Combine(d.FullName, "tests", "fixtures"))) return f;
        }
        throw new DirectoryNotFoundException("tests/fixtures not found above " + AppContext.BaseDirectory);
    }

    public static string Server(string name) => File.ReadAllText(Path.Combine(Dir("server"), name));

    public static Design Baseline() => IdxReader.ReadBaseline(Server("sharedcopper-idx-4.5_baseline_00.idx"));

    /// <summary>The time the add-in's fixtures are written at, so they are the same bytes each run.</summary>
    public static readonly DateTime At = new(2026, 12, 12, 18, 0, 0, 250, DateTimeKind.Utc);
}

public class BaselineTests
{
    private readonly Design d = Fixtures.Baseline();

    private T Obj<T>(string key) where T : McadObject => d.All<T>().Single(o => o.Key == key);

    [Fact]
    public void Header()
    {
        Assert.Equal("Test board", d.Name);
        Assert.Equal("2026-11-01T09:30:00.000Z", d.Created);
        Assert.Equal(7, d.Stackup.Count);
        var fcu = d.Stackup.Single(l => l.Name == "F.Cu");
        Assert.Equal(1.565, fcu.Lower, 6);
        Assert.Equal(1.6, fcu.Upper, 6);
    }

    [Fact]
    public void Board()
    {
        var b = d.Board!;
        Assert.Equal("board", b.Key);
        Assert.Equal(1.6, b.Thickness, 6);
        var r = Assert.Single(b.Outline);
        Assert.Equal(5, r.Outer.Segs.Count);
        Assert.Single(r.Outer.Segs, s => s.Sweep != 0);
        Assert.Equal(2, r.Holes.Count);
        var circle = Assert.Single(r.Holes, h => h.IsCircle);
        Assert.True(circle.CircleCentre!.Value.Near(new Pt(50, -60)));
        Assert.Equal(3, circle.CircleRadius, 6);
        Assert.True(r.Outer.Area > 0, "outer boundary CCW");
    }

    [Fact]
    public void Components()
    {
        var u1 = Obj<ComponentObject>("component:c1");
        Assert.Equal("U1", u1.Ref);
        Assert.Equal(Side.Top, u1.Side);
        Assert.Equal(30, u1.Rotation, 6);
        Assert.True(u1.Placement.Apply(default).Near(new Pt(30, -50)));
        Assert.Equal("Package_SO:SOIC-8_3.9x4.9mm_P1.27mm", u1.Footprint);
        Assert.Equal(1, u1.Package.Height, 6);
        Assert.Equal(5, Assert.Single(u1.Package.Outline).Outer.Segs.Count);
        Assert.Equal("SOIC-8_3.9x4.9mm_P1.27mm.step", u1.Package.Model?.Identifier);
        Assert.Equal("${KICAD9_3DMODEL_DIR}/Package_SO.3dshapes/", u1.Package.Model?.Location);

        var u2 = Obj<ComponentObject>("component:c2");
        Assert.Equal(Side.Bottom, u2.Side);
        Assert.Equal(30, u2.Rotation, 6);
        // One package for both sides: the asymmetric outline is the same in the footprint's frame
        Assert.Equal(u1.Package.Number, u2.Package.Number);
    }

    [Fact]
    public void Holes()
    {
        var h1 = Obj<HoleObject>("hole:h1");
        Assert.True(h1.Plated);
        Assert.False(h1.Via);
        Assert.Equal(1, h1.Width, 6);
        Assert.True(h1.Placement.Apply(default).Near(new Pt(25, -45)));
        var h2 = Obj<HoleObject>("hole:h2");
        Assert.False(h2.Plated);
        Assert.Equal(2, h2.Width, 6);
        Assert.Equal(1, h2.Height, 6);
        Assert.True(h2.Placement.Apply(default).Near(new Pt(80, -70)));
        Assert.True(Obj<HoleObject>("hole:h3").Via);
        Assert.False(h1.Editable);
    }

    [Fact]
    public void Copper()
    {
        var z1 = Obj<CopperObject>("copper:z1@F.Cu");
        Assert.Equal(CopperClass.Zone, z1.Class);
        Assert.Equal("GND", z1.Net);
        Assert.True(z1.Editable);
        Assert.Single(Assert.Single(z1.Regions).Holes);
        Assert.Equal(1.565, z1.Lower, 6);
        var r1 = Obj<CopperObject>("copper:r1@B.Cu");
        Assert.Equal(CopperClass.Region, r1.Class);
        Assert.Equal("VCC", r1.Net);
        Assert.Equal(0, r1.Lower, 6);
        var t1 = Obj<CopperObject>("copper:t1@F.Cu");
        Assert.Equal(CopperClass.Track, t1.Class);
        Assert.False(t1.Editable);
        Assert.Equal(0.25, Assert.Single(t1.Traces).Width, 6);
        var t2 = Obj<CopperObject>("copper:t2@F.Cu");
        Assert.NotEqual(0, Assert.Single(t2.Traces).Sweep);
        Assert.Equal(CopperClass.Pad, Obj<CopperObject>("copper:p1@F.Cu").Class);
        Assert.Equal(CopperClass.Fill, Obj<CopperObject>("fill:z1@F.Cu").Class);
    }

    [Fact]
    public void Keepouts()
    {
        var k = Obj<KeepoutObject>("keepout:k1");
        Assert.Equal("No route", k.Label);
        Assert.Equal(new[] { "F.Cu", "B.Cu" }, k.Layers);
        Assert.Equal(new[] { "Route", "Via" }, k.Purposes);
        Assert.Equal(4, k.Outline.Outer.Segs.Count);
    }

    [Fact]
    public void ThreeOhBaselineReadsToo()
    {
        var d3 = IdxReader.ReadBaseline(Fixtures.Server("sharedcopper-idx-3.0_baseline_00.idx"));
        Assert.Equal(d.Board!.Thickness, d3.Board!.Thickness, 6);
        Assert.Equal(2, d3.All<ComponentObject>().Count());
        Assert.Equal("GND", d3.All<CopperObject>().Single(c => c.Key == "copper:z1@F.Cu").Net);
        Assert.Contains(d3.All<KeepoutObject>(), k => k.Key == "keepout:k1");
    }
}

public class ServerProposalTests
{
    private readonly Design d = Fixtures.Baseline();

    [Fact]
    public void ReadsEveryChange()
    {
        var p = IdxReader.ReadProposal(Fixtures.Server("sharedcopper-idx-4.5_change_01.idx"), d);
        Assert.Equal("2026-12-08T22:00:00.123Z", p.Modified);
        var all = p.Transactions.SelectMany(t => t.Changes).ToList();

        var u1 = all.Single(c => c.NewItem.Number == "component:c1");
        Assert.Equal("0", u1.Predecessor!.Sequence);
        Assert.Equal("1", u1.NewItem.Sequence);
        var c1 = Assert.IsType<ComponentObject>(u1.Now);
        Assert.True(c1.Placement.Apply(default).Near(new Pt(32.5, -47.25)));
        Assert.Equal(45, c1.Rotation, 6);

        var u2 = Assert.IsType<ComponentObject>(all.Single(c => c.NewItem.Number == "component:c2").Now);
        Assert.Equal(Side.Bottom, u2.Side);
        Assert.Equal(120, u2.Rotation, 6);

        var u3 = all.Single(c => c.NewItem.Number == "component:c3");
        Assert.Null(u3.Predecessor);
        Assert.Equal("Add U3", u3.What);

        var k1 = all.Single(c => c.NewItem.Number == "keepout:k1");
        Assert.True(k1.Removed);
        Assert.Equal(new[] { "keepout:k1" }, k1.Deleted);

        var stack = all.Single(c => c.NewItem.Number == "stackup");
        Assert.False(stack.Removed);
        Assert.Null(stack.Now);

        var board = Assert.IsType<BoardObject>(all.Single(c => c.NewItem.Number == "board").Now);
        Assert.Contains(board.Outline[0].Outer.Segs, s => s.A.Near(new Pt(100, -98)));
    }

    [Fact]
    public void ReadsTheServersAnswer()
    {
        var a = IdxReader.ReadAnswer(Fixtures.Server("sharedcopper-idx-4.5_response_01.idx"));
        Assert.NotEmpty(a.Accepted);
    }
}

public class AddinMessageTests
{
    private readonly Design d = Fixtures.Baseline();
    private static readonly WriteContext Ctx = new("Mech E", "SOLIDWORKS 2026 SP2.1", "2026-11-01T09:30:00.000Z", Fixtures.At);

    private T Obj<T>(string key) where T : McadObject => d.All<T>().Single(o => o.Key == key);

    private static string Write(string name, string text)
    {
        var dir = Fixtures.Dir("addin");
        Directory.CreateDirectory(dir);
        var path = Path.Combine(dir, name);
        // The fixture is committed: a change in what the add-in writes shows in git, and the server's test reads it
        File.WriteAllText(path, text);
        return path;
    }

    /// <summary>The add-in's proposal for the server's test board: every kind of change MCAD may make.</summary>
    public static (string Id, string Text) Proposal(Design d)
    {
        T Obj<T>(string key) where T : McadObject => d.All<T>().Single(o => o.Key == key);
        var u1 = Obj<ComponentObject>("component:c1");
        var u2 = Obj<ComponentObject>("component:c2");
        var board = d.Board!;
        var z1 = Obj<CopperObject>("copper:z1@F.Cu");
        var k1 = Obj<KeepoutObject>("keepout:k1");
        var outer = board.Outline[0].Outer;
        // The board's right edge moves out 5 mm
        var widened = Loop.Of(outer.Segs.Select(s => new Seg(s.A.X > 99 ? new Pt(105, s.A.Y) : s.A, s.B.X > 99 ? new Pt(105, s.B.Y) : s.B, s.Sweep)));
        var zr = z1.Regions[0];
        var changes = new[]
        {
            new OutgoingChange(u1, u1 with { Placement = Affine.Placement(90, Side.Top, 35, -45) }),
            // The bottom part turned to 0 degrees: the asymmetric-part check reads this back on the server
            new OutgoingChange(u2, u2 with { Placement = Affine.Placement(0, Side.Bottom, 70, -50) }),
            new OutgoingChange(board, board with { Outline = new[] { new Region(widened, board.Outline[0].Holes) } }),
            new OutgoingChange(z1, z1 with { Regions = new[] { new Region(Loop.Polygon(new Pt(5, -95), new Pt(45, -95), new Pt(45, -60), new Pt(5, -60)), zr.Holes) } }),
            new OutgoingChange(k1, null),
            new OutgoingChange(null, new CopperObject(new IdxTuple(IdxWriter.Scope, "sw:0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0", "1", "0", "0"), null, CopperClass.New, "B.Cu", "GND",
                new[] { new Region(Loop.Circle(new Pt(20, -85), 4), Array.Empty<Loop>()) }, Array.Empty<Trace>(), 0, 0.035, false)),
            new OutgoingChange(null, new KeepoutObject(new IdxTuple(IdxWriter.Scope, "sw:1a2b3c4d-5e6f-7081-92a3-b4c5d6e7f809", "1", "0", "0"), null, "Standoff",
                new[] { "F.Cu" }, new[] { "ComponentPlacement", "Route" }, new Region(Loop.Polygon(new Pt(2, -22), new Pt(8, -22), new Pt(8, -28), new Pt(2, -28)), Array.Empty<Loop>()), null, null)),
        };
        return IdxWriter.WriteProposal(changes, d, Ctx, "Moves for the enclosure");
    }

    [Fact]
    public void ProposalReadsBack()
    {
        var (id, text) = Proposal(d);
        Write("addin-proposal.idx", text);
        Assert.Equal("2026-12-12T18:00:00.250Z", id);
        Assert.Equal(text, Proposal(d).Text);

        var p = IdxReader.ReadProposal(text, d);
        Assert.Equal(7, p.Transactions.Count);
        Assert.All(p.Transactions, t => Assert.Single(t.Changes));
        var all = p.Transactions.Select(t => t.Changes[0]).ToList();

        var u1 = Assert.IsType<ComponentObject>(all[0].Now);
        Assert.Equal("component:c1", u1.Key);
        Assert.Equal("1", all[0].NewItem.Sequence);
        Assert.Equal(90, u1.Rotation, 6);
        Assert.Equal(Side.Bottom, Assert.IsType<ComponentObject>(all[1].Now).Side);
        Assert.Contains(Assert.IsType<BoardObject>(all[2].Now).Outline[0].Outer.Segs, s => s.A.Near(new Pt(105, -100)));
        var z1 = Assert.IsType<CopperObject>(all[3].Now);
        Assert.Equal("GND", z1.Net);
        Assert.Single(z1.Regions[0].Holes);
        Assert.True(all[4].Removed);
        Assert.Equal(new[] { "keepout:k1" }, all[4].Deleted);
        var area = Assert.IsType<CopperObject>(all[5].Now);
        Assert.Equal("B.Cu", area.Layer);
        Assert.Null(all[5].Predecessor);
        Assert.Equal(new[] { "ComponentPlacement", "Route" }, Assert.IsType<KeepoutObject>(all[6].Now).Purposes);
    }

    [Fact]
    public void AnswerReadsBack()
    {
        var p = IdxReader.ReadProposal(Fixtures.Server("sharedcopper-idx-4.5_change_01.idx"), d);
        // Take every transaction but the one that removes the keepout
        bool Take(IncomingTransaction t) => !t.Changes.Any(c => c.NewItem.Number == "keepout:k1");
        var text = IdxWriter.WriteAnswer(p, Take, t => Take(t) ? null : "The keepout marks the standoff", d, Ctx);
        Write("addin-answer.idx", text);
        var a = IdxReader.ReadAnswer(text);
        Assert.Equal(p.Modified, a.Modified);
        Assert.Equal(p.Created, a.Created);
        foreach (var c in p.Transactions.SelectMany(t => t.Changes))
            Assert.Equal(c.NewItem.Number != "keepout:k1", a.Accepted[c.NewItem.External]);
        Assert.Equal("The keepout marks the standoff", a.Comments[new IdxTuple(IdxReader.SharedCopperScope, "keepout:k1", "1", "0", "1").External]);
    }
}
