// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The seam between the sync and a CAD system (plans/mcad-sync.md, step 4): the core decides what syncs, a CAD
// backend shows it and reads it back. SharedCopper.SolidWorks is the one backend.

using System.Collections.Generic;
using SharedCopper.Mcad.Idx;

namespace SharedCopper.Mcad.Sync;

/// <summary>What the CAD holds now: the editable objects as the sync names them, and what can't be sent.</summary>
public sealed class CadReading
{
    /// <summary>Objects by external id: a bound object under its own, a new one under the id the backend gave it
    /// (scope IdxWriter.Scope).</summary>
    public Dictionary<string, McadObject> Objects { get; } = new();

    /// <summary>Bound objects the CAD no longer has (deleted by the user).</summary>
    public List<string> Missing { get; } = new();

    /// <summary>Why some of the CAD's state can't be sent ("U3 is tilted: …").</summary>
    public List<string> Problems { get; } = new();
}

public interface ICadBoard
{
    /// <summary>Build the whole design (a baseline), binding each object it shows in @p bindings.</summary>
    void Build(Design design, IDictionary<string, string> bindings);

    /// <summary>Show changes SharedCopper made, in place: the CAD objects stay (and so do the user's mates on
    /// them) wherever they can. @p design is the design after the changes.</summary>
    void Update(Design design, IReadOnlyList<IncomingChange> changes, IDictionary<string, string> bindings);

    /// <summary>Put back the CAD's state of objects SharedCopper rejected: @p design's state of each of @p externals.</summary>
    void Revert(Design design, IReadOnlyCollection<string> externals, IDictionary<string, string> bindings);

    /// <summary>The CAD's state of the editable objects, against the agreed @p design.</summary>
    CadReading Read(Design design, IDictionary<string, string> bindings);
}
