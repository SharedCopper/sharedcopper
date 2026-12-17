using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Xml.Serialization;
using SharedCopper.SolidWorks.Idx;

namespace SharedCopper.SolidWorks.Sync
{
    /// <summary>The read-only copper a board shows (tracks, pads, zone fills). Copper areas and keepouts, which
    /// SolidWorks can change, are always there.</summary>
    public enum CopperDetail
    {
        [XmlEnum("all")] All,
        [XmlEnum("pads")] Pads,
        [XmlEnum("none")] None,
    }

    /// <summary>
    /// What the add-in keeps beside a board's assembly (&lt;assembly&gt;.sharedcopper.xml): each synced object's last
    /// agreed state (what both sides have accepted, with its IDX identifier and sequence) and where it lives in
    /// SolidWorks, plus the add-in's proposals still waiting for an answer. No secrets: the link code is kept per user
    /// (Ecad/SharedCopperLink.cs).
    /// </summary>
    public sealed class SyncState
    {
        /// <summary>2: read-only copper in the components' parts and the copper part. Before that (no Format), each item
        /// was a sketch and an extrude in the board part: SwBoard redraws those when it next changes the board.</summary>
        public const int CurrentFormat = 2;

        [XmlAttribute] public int Format;
        [XmlAttribute] public string Board;
        /// <summary>The design's IDX CreationDateTime: the same in every message (idx-reference.md §5.3).</summary>
        [XmlAttribute] public string Created;
        /// <summary>The server link (board page: "Paste this link and code into the SolidWorks add-in").</summary>
        [XmlAttribute] public string Link;
        [XmlAttribute] public CopperDetail Copper;
        public List<Entry> Entries = new List<Entry>();
        public List<Pending> Pending = new List<Pending>();
        /// <summary>The parts the add-in draws read-only copper in.</summary>
        public List<DrawnPart> Parts = new List<DrawnPart>();

        public static string PathFor(string assemblyPath) => Path.ChangeExtension(assemblyPath, ".sharedcopper.xml");

        public static SyncState Load(string assemblyPath)
        {
            var p = PathFor(assemblyPath);
            if (!File.Exists(p)) return null;
            using (var r = File.OpenRead(p))
            {
                var s = (SyncState)new XmlSerializer(typeof(SyncState)).Deserialize(r);
                foreach (var e in s.Entries) e.Current = e.Current ?? e.Agreed;
                return s;
            }
        }

        public void Save(string assemblyPath)
        {
            var p = PathFor(assemblyPath);
            var tmp = p + ".tmp";
            using (var w = File.Create(tmp)) new XmlSerializer(typeof(SyncState)).Serialize(w, this);
            if (File.Exists(p)) File.Delete(p);
            File.Move(tmp, p);
        }

        // ---- Entries by identifier and by key: Entries changes through Add, Remove and Index, which keep these right

        Dictionary<string, Entry> _byId, _byKey;

        void Build()
        {
            if (_byId != null) return;
            _byId = new Dictionary<string, Entry>();
            _byKey = new Dictionary<string, Entry>();
            foreach (var e in Entries) Index(e);
        }

        /// <summary>@e's identifier or state changed: found by it from here on.</summary>
        public void Index(Entry e)
        {
            Build();
            if (e.Id != null) _byId[e.Id.Object] = e;
            if (e.Agreed?.Key is string a) _byKey[a] = e;
            if (e.Current?.Key is string c) _byKey[c] = e;
        }

        public void Add(Entry e)
        {
            Entries.Add(e);
            Index(e);
        }

        public void Remove(Entry e)
        {
            Build();
            Entries.Remove(e);
            foreach (var d in new[] { _byId, _byKey })
                foreach (var k in new[] { e.Id?.Object, e.Agreed?.Key, e.Current?.Key })
                    if (k != null && d.TryGetValue(k, out var at) && at == e) d.Remove(k);
        }

        public Entry Find(IdxId id) => id == null ? null : ById(id.Object);

        /// <summary>By identifier, whatever its state (IdxId.Object).</summary>
        public Entry ById(string id)
        {
            Build();
            return _byId.TryGetValue(id, out var e) ? e : null;
        }

        public Entry FindKey(string key)
        {
            Build();
            return key != null && _byKey.TryGetValue(key, out var e) ? e : null;
        }
    }

    public sealed class Entry
    {
        /// <summary>The object's identifier (its current agreed sequence; for a new object, the one proposed).</summary>
        public IdxId Id;
        /// <summary>The last state both sides accepted; null for an object the add-in made and the board hasn't accepted yet.
        /// States are never changed, only replaced: Agreed and Current are often the same one.</summary>
        public IdxObject Agreed;
        /// <summary>The state SolidWorks was last built from or read as (what a proposal sends for an object the board doesn't have yet).</summary>
        public IdxObject Current;
        /// <summary>The part file that holds the object's feature (board objects), relative to the assembly.</summary>
        [XmlAttribute] public string Part;
        /// <summary>The feature (IFeature.GetID: stable across renames and saves).</summary>
        [XmlAttribute] public int FeatureId;
        [XmlAttribute] public string FeatureName;
        /// <summary>The component's name in the assembly (components).</summary>
        [XmlAttribute] public string Component;
        /// <summary>The model the component shows, when it is a SolidWorks part found for the IDX 3D model.</summary>
        [XmlAttribute] public string ModelPart;
        /// <summary>The model part's placement in the footprint frame (row-major 4x4, mm), when it has one.</summary>
        public double[] ModelMatrix;
        /// <summary>Rejected by the board: kept out of proposals (its feature is suppressed).</summary>
        [XmlAttribute] public bool Rejected;
        /// <summary>Its sketch entities in a sketch it shares (a hole in the holes cut): SketchEdit.SegId, ";"-separated.
        /// What keeps a hole's face, and the mates on it, through a move.</summary>
        [XmlAttribute] public string Segments;
        /// <summary>A pad's component (its identifier, IdxId.Object), once found.</summary>
        [XmlAttribute] public string Owner;
        /// <summary>The component's placement that its pads' states go with. Not always its own: the board accepts a move
        /// made in SolidWorks first, and sends where that puts the pads after.</summary>
        public Affine PadsAt;

        // (Left out of the file when it is the agreed state: Load puts it back)
        public bool ShouldSerializeCurrent() => !ReferenceEquals(Current, Agreed);
    }

    /// <summary>A part the add-in made and draws read-only copper in: a package's (its components' pads, in the
    /// footprint's frame), or the board's copper part (everything else, in the board's frame).</summary>
    public sealed class DrawnPart
    {
        /// <summary>The part's file name, beside the assembly.</summary>
        [XmlAttribute] public string File;
        /// <summary>What the package's body was made from (SwBoard.PackageKey); null for the board's copper part.</summary>
        [XmlAttribute] public string Package;
        public List<DrawnSheet> Sheets = new List<DrawnSheet>();
    }

    /// <summary>One flat piece of copper in a DrawnPart.</summary>
    public sealed class DrawnSheet
    {
        [XmlAttribute] public double Z;
        /// <summary>Its feature; 0 when SolidWorks couldn't make it (so that it isn't tried again on every change).</summary>
        [XmlAttribute] public int FeatureId;
        /// <summary>A hash of its outline, in the board's copper part: the board sends the same numbers each time.</summary>
        [XmlAttribute] public string Hash;
        /// <summary>Its outline, in a package's part, where it is compared within a tolerance: each component's
        /// placement leaves its own rounding in it.</summary>
        public Region Shape;

        Pt _min;

        /// <summary>The lower left of its outline's corners.</summary>
        internal Pt Min => _min ?? (_min = Shape.Outer.IsCircle
            ? new Pt(Shape.Outer.Center.X - Shape.Outer.Radius, Shape.Outer.Center.Y - Shape.Outer.Radius)
            : new Pt(Shape.Outer.Segs.Min(s => s.A.X), Shape.Outer.Segs.Min(s => s.A.Y)));

        public bool Same(DrawnSheet o)
        {
            if (Math.Abs(Z - o.Z) > Geo.Tolerance) return false;
            if (Hash != null || o.Hash != null) return Hash == o.Hash;
            return Pt.Near(Min, o.Min, 1e-3) && Geo.SameRegions(new[] { Shape }, new[] { o.Shape });
        }
    }

    /// <summary>One of the add-in's proposals: its id (header ModifiedDateTime) and, per transaction, the object's new state.</summary>
    public sealed class Pending
    {
        [XmlAttribute] public string Id;
        /// <summary>The server's number for it (linked boards): where its answer is looked for.</summary>
        [XmlAttribute] public int ServerN;
        public List<PendingChange> Changes = new List<PendingChange>();
    }

    public sealed class PendingChange
    {
        /// <summary>The object's identifier as the proposal names it (NewItem).</summary>
        public IdxId NewItem;
        /// <summary>The proposed state; null for a deletion.</summary>
        public IdxObject Now;
        public IdxObject Before;
    }
}
