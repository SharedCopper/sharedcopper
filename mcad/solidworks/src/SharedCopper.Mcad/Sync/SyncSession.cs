// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One CAD document's sync with one SharedCopper board (plans/mcad-sync.md, step 4): take a baseline, send the
// CAD's changes as proposals and take SharedCopper's answers, take SharedCopper's proposals and answer them. The
// CAD is behind ICadBoard; the state is the caller's to store (in the CAD document).

using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using SharedCopper.Mcad.Idx;

namespace SharedCopper.Mcad.Sync;

/// <summary>A proposal from SharedCopper, read: each transaction is taken or not as a whole (ref §5.3).</summary>
public sealed record Incoming(int N, string Text, IncomingProposal Proposal, IReadOnlyList<bool> AlreadyHere);

/// <summary>What became of one of this side's proposals.</summary>
public sealed record Answered(int N, IReadOnlyList<(string What, bool Accepted, string? Comment)> Changes);

public sealed class SyncSession
{
    private readonly ICadBoard cad;
    private readonly McadClient client;
    private Design? agreed;

    public SyncState State { get; }

    /// <summary>Who works here (the IDX header's CreatorName, the server's "by").</summary>
    public string By { get; }

    /// <summary>The CAD system and version, for the IDX header's CreatorSystem.</summary>
    public string System { get; }

    public SyncSession(SyncState state, ICadBoard cad, McadClient client, string by, string system)
    {
        State = state;
        this.cad = cad;
        this.client = client;
        By = by;
        System = system;
    }

    public bool HasBaseline => State.Baseline.Length > 0;

    /// <summary>The design both sides agree on.</summary>
    public Design Agreed => agreed ??= State.Agreed();

    private WriteContext Context() => new(By, System, Agreed.Created, DateTime.UtcNow);

    /// <summary>Take the whole board as this side's model, and build it.</summary>
    public async Task<Design> TakeBaseline(CancellationToken ct = default)
    {
        var m = await client.Baseline(By, ct).ConfigureAwait(false);
        var design = IdxReader.ReadBaseline(m.Text);
        State.Link = client.Link.ToString();
        State.BaselineN = m.N;
        State.Baseline = m.Text;
        State.Exchanges.Clear();
        State.Waiting.Clear();
        State.Bindings.Clear();
        agreed = design;
        cad.Build(design.Clone(), State.Bindings);
        return design;
    }

    /// <summary>The CAD's changes against the agreed design, as this side would propose them, and what can't be
    /// sent.</summary>
    public (List<OutgoingChange> Changes, List<string> Problems) Changes()
    {
        var reading = cad.Read(Agreed, State.Bindings);
        var problems = new List<string>(reading.Problems);
        var changes = new List<OutgoingChange>();
        foreach (var o in Agreed.Objects.Values.Where(o => o.Editable).OrderBy(o => o.Kind).ThenBy(o => o.Name, StringComparer.Ordinal))
        {
            if (reading.Missing.Contains(o.External))
            {
                if (o is CopperObject or KeepoutObject) changes.Add(new OutgoingChange(o, null, NextOf(o)));
                else problems.Add($"{o.Name} was deleted here: {(o is BoardObject ? "the board" : "components")} can only be removed in SharedCopper");
                continue;
            }
            if (!reading.Objects.TryGetValue(o.External, out var now) || now.SameAs(o)) continue;
            changes.Add(new OutgoingChange(o, now with { Id = o.Id, Key = o.Key, Instance = o.Instance }, NextOf(o)));
        }
        foreach (var now in reading.Objects.Values.Where(n => !Agreed.Objects.ContainsKey(n.External)).OrderBy(n => n.Name, StringComparer.Ordinal))
            changes.Add(new OutgoingChange(null, now));
        return (changes, problems);
    }

    /// <summary>The next state's identifier: past every state already proposed (a tuple names one state, ref §9.3 MUST 8).</summary>
    private IdxTuple NextOf(McadObject o)
    {
        int seq = o.Id.SequenceNumber;
        foreach (var w in State.Waiting)
            foreach (var c in IdxReader.ReadProposal(w.Text, Agreed).Transactions.SelectMany(t => t.Changes))
                if (c.Target == o.External) seq = Math.Max(seq, c.NewItem.SequenceNumber);
        return o.Id with { Sequence = (seq + 1).ToString(global::System.Globalization.CultureInfo.InvariantCulture) };
    }

    /// <summary>Send @p changes (from Changes()) as one proposal: its message number.</summary>
    public async Task<int> Send(IReadOnlyList<OutgoingChange> changes, string? comment = null, CancellationToken ct = default)
    {
        if (changes.Count == 0) throw new InvalidOperationException("nothing to send");
        var (id, text) = IdxWriter.WriteProposal(changes, Agreed, Context(), comment);
        int n = await client.Propose(text, ct).ConfigureAwait(false);
        State.Waiting.Add(new SyncState.Pending { N = n, Id = id, Text = text });
        return n;
    }

    /// <summary>SharedCopper's answers to this side's waiting proposals: the accepted changes join the agreed
    /// design; the CAD puts back the agreed state of the rejected ones (the proposer undoes, ref §3.1.1).</summary>
    public async Task<IReadOnlyList<Answered>> TakeAnswers(CancellationToken ct = default)
    {
        if (State.Waiting.Count == 0) return Array.Empty<Answered>();
        var rows = await client.Messages(ct).ConfigureAwait(false);
        var out_ = new List<Answered>();
        foreach (var w in State.Waiting.ToList())
        {
            var row = rows.LastOrDefault(r => r.Direction == "out" && r.Kind == "response" && r.Answers == w.N);
            if (row == null) continue;
            var answer = IdxReader.ReadAnswer((await client.Message(row.N, ct).ConfigureAwait(false)).Text);
            var proposal = IdxReader.ReadProposal(w.Text, Agreed);
            var changes = proposal.Transactions.SelectMany(t => t.Changes).ToList();
            var taken = changes.Where(c => answer.Accepted.TryGetValue(c.NewItem.External, out var yes) && yes).ToList();
            var rejected = changes.Except(taken).Select(c => c.Target).Distinct().ToList();
            State.Exchanges.Add(new SyncState.Exchange { Direction = "out", N = w.N, Text = w.Text, Taken = taken.Select(c => c.Target).ToList() });
            State.Waiting.Remove(w);
            SyncState.Apply(Agreed, taken);
            if (rejected.Count > 0) cad.Revert(Agreed, rejected, State.Bindings);
            out_.Add(new Answered(w.N, changes.Select(c => (c.What, taken.Contains(c), answer.Comments.TryGetValue(c.NewItem.External, out var why) ? why : null)).ToList()));
        }
        return out_;
    }

    /// <summary>What changed on the board since this side's model, as a proposal to review; null when nothing did.</summary>
    public async Task<Incoming?> Pull(CancellationToken ct = default)
    {
        var m = await client.Pull(By, ct).ConfigureAwait(false);
        if (m == null) return null;
        var proposal = IdxReader.ReadProposal(m.Text, Agreed);
        // A transaction the CAD already shows (SharedCopper restating a change this side made) is taken as is
        var reading = cad.Read(Agreed, State.Bindings);
        var here = proposal.Transactions.Select(t => t.Changes.All(c =>
            c.Removed ? reading.Missing.Contains(c.Target) : c.Now == null || (reading.Objects.TryGetValue(c.Target, out var o) && o.SameAs(c.Now)))).ToList();
        return new Incoming(m.N, m.Text, proposal, here);
    }

    /// <summary>Answer SharedCopper's proposal: the transactions @p take names (by index) go into the CAD and the
    /// agreed design; the rest are rejected, with @p comment.</summary>
    public async Task Answer(Incoming incoming, IReadOnlyCollection<int> take, string? comment = null, CancellationToken ct = default)
    {
        var transactions = incoming.Proposal.Transactions;
        var taken = transactions.Where((_, i) => take.Contains(i)).SelectMany(t => t.Changes).ToList();
        var text = IdxWriter.WriteAnswer(incoming.Proposal, t => take.Contains(IndexOf(transactions, t)), t => take.Contains(IndexOf(transactions, t)) ? null : comment, Agreed, Context());
        await client.Answer(text, ct).ConfigureAwait(false);
        State.Exchanges.Add(new SyncState.Exchange { Direction = "in", N = incoming.N, Text = incoming.Text, Taken = taken.Select(c => c.Target).ToList() });
        SyncState.Apply(Agreed, taken);
        var toShow = taken.Where(c => !incoming.AlreadyHere[IndexOf(transactions, transactions.First(t => t.Changes.Contains(c)))]).ToList();
        if (toShow.Count > 0) cad.Update(Agreed, toShow, State.Bindings);
    }

    private static int IndexOf(IReadOnlyList<IncomingTransaction> list, IncomingTransaction t)
    {
        for (int i = 0; i < list.Count; i++)
            if (ReferenceEquals(list[i], t)) return i;
        return -1;
    }
}
