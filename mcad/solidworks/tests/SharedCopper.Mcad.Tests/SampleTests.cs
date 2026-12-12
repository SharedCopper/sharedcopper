// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The ProSTEP IDX 4.5 release's sample files (other tools' output; scripts/mcad/fetch-idx.sh puts them in
// .cache/idx-4.5/schema, never in the repo): each baseline with a board reads leniently, as the server's test
// reads them (server/test/mcad-idx-test.ts a). Skipped when the release isn't fetched.

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using SharedCopper.Mcad.Idx;
using Xunit;

namespace SharedCopper.Mcad.Tests;

public class SampleTests
{
    private static string? SchemaDir()
    {
        for (var d = new DirectoryInfo(AppContext.BaseDirectory); d != null; d = d.Parent)
        {
            var s = Path.Combine(d.FullName, ".cache", "idx-4.5", "schema");
            if (Directory.Exists(s)) return s;
        }
        return null;
    }

    public static IEnumerable<object[]> Files()
    {
        var dir = SchemaDir();
        if (dir == null) yield break;
        foreach (var f in Directory.EnumerateFiles(dir, "*.idx", SearchOption.AllDirectories).OrderBy(f => f, StringComparer.Ordinal))
            yield return new object[] { Path.GetRelativePath(dir, f) };
    }

    [Fact]
    public void ReleaseIsFetched()
    {
        if (SchemaDir() == null) Assert.Skip("the IDX 4.5 release isn't fetched: scripts/mcad/fetch-idx.sh");
    }

    [Theory]
    [MemberData(nameof(Files))]
    public void ReadsLeniently(string file)
    {
        var text = File.ReadAllText(Path.Combine(SchemaDir()!, file));
        var doc = IdxDocument.Parse(text);
        if (!doc.IsBaseline) return;
        // The copper-only samples have no board item (a supplementary "copper baseline", ref §5.5)
        var hasBoard = doc.Items().Any(i => ((string?)i.Attribute("geometryType") ?? (string?)i.Attribute("GeometryType") ?? "").Equals("BOARD_OUTLINE", StringComparison.OrdinalIgnoreCase)
            || IdxDocument.Props(i, IdxDocument.Kid(i, "ItemInstance")).TryGetValue("TYPE", out var t) && t.Value.Equals("BOARDOUTLINE", StringComparison.OrdinalIgnoreCase));
        if (!hasBoard) return;
        var d = IdxReader.ReadBaseline(text);
        Assert.NotEmpty(d.Board!.Outline);
        Assert.True(d.Board.Thickness > 0);
    }

    [Fact]
    public void SolidWorksSample()
    {
        var dir = SchemaDir();
        if (dir == null) Assert.Skip("the IDX 4.5 release isn't fetched: scripts/mcad/fetch-idx.sh");
        var f = Directory.EnumerateFiles(dir, "test_idx_v4.5.idx", SearchOption.AllDirectories).Single();
        var d = IdxReader.ReadBaseline(File.ReadAllText(f));
        var parts = d.All<ComponentObject>().ToList();
        Assert.NotEmpty(parts);
        // C1 at 51.43 degrees (ref §3.4); U1..U7 on the bottom: det -1 (ref §4.4)
        Assert.Equal(51.43, parts.Single(c => c.Ref == "C1").Rotation, 1);
        Assert.Equal(Side.Bottom, parts.Single(c => c.Ref == "U1").Side);
        Assert.NotEmpty(d.All<HoleObject>());
        Assert.NotEmpty(d.All<KeepoutObject>());
    }
}
