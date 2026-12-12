// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a CAD document keeps of its link to a SharedCopper board: the link (never the link code), the baseline and
// every exchange since (the design both sides agree on is the baseline with the accepted changes replayed), the
// proposals waiting for an answer, and which CAD object shows which IDX object. Stored in the CAD document itself
// as JSON, so that it moves with the file.

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Serialization;
using SharedCopper.Mcad.Idx;

namespace SharedCopper.Mcad.Sync;

public sealed class SyncState
{
    public const int CurrentVersion = 1;

    public int Version { get; set; } = CurrentVersion;
    public string Link { get; set; } = "";

    /// <summary>The baseline's message number and text.</summary>
    public int BaselineN { get; set; }

    public string Baseline { get; set; } = "";

    /// <summary>Exchanges since the baseline, in order: each proposal (either way) and the external ids of the
    /// changes taken from it.</summary>
    public List<Exchange> Exchanges { get; set; } = new();

    /// <summary>This side's proposals not yet answered.</summary>
    public List<Pending> Waiting { get; set; } = new();

    /// <summary>CAD objects by IDX object: external id to the CAD's own reference (opaque to the core).</summary>
    public Dictionary<string, string> Bindings { get; set; } = new();

    public sealed class Exchange
    {
        /// <summary>"in": SharedCopper's proposal, answered here; "out": this side's, answered by SharedCopper.</summary>
        public string Direction { get; set; } = "";

        public int N { get; set; }
        public string Text { get; set; } = "";

        /// <summary>The targets (IncomingChange.Target) of the changes taken.</summary>
        public List<string> Taken { get; set; } = new();
    }

    public sealed class Pending
    {
        public int N { get; set; }

        /// <summary>The proposal's id (its ModifiedDateTime): the answer copies it.</summary>
        public string Id { get; set; } = "";

        public string Text { get; set; } = "";
    }

    private static readonly JsonSerializerOptions Options = new() { WriteIndented = false, DefaultIgnoreCondition = JsonIgnoreCondition.Never };

    public string ToJson() => JsonSerializer.Serialize(this, Options);

    public static SyncState FromJson(string json)
    {
        var s = JsonSerializer.Deserialize<SyncState>(json, Options) ?? throw new FormatException("empty sync state");
        if (s.Version > CurrentVersion) throw new FormatException($"this document's SharedCopper link was saved by a newer add-in (state version {s.Version}): update the add-in");
        return s;
    }

    /// <summary>The design both sides agree on: the baseline, then each exchange's taken changes.</summary>
    public Design Agreed()
    {
        var d = IdxReader.ReadBaseline(Baseline);
        foreach (var e in Exchanges)
        {
            var p = IdxReader.ReadProposal(e.Text, d);
            var taken = new HashSet<string>(e.Taken);
            Apply(d, p.Transactions.SelectMany(t => t.Changes).Where(c => taken.Contains(c.Target)));
        }
        return d;
    }

    /// <summary>Changes into a design: a removal drops the object, a new state replaces its predecessor.</summary>
    public static void Apply(Design d, IEnumerable<IncomingChange> changes)
    {
        foreach (var c in changes)
        {
            if (c.Removed)
            {
                d.Objects.Remove(c.Target);
                continue;
            }
            if (c.Now == null) continue;
            if (c.Predecessor != null) d.Objects.Remove(c.Predecessor.External);
            d.Put(c.Now);
        }
    }
}
