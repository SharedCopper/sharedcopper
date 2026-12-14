using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Xml.Serialization;
using SharedCopper.SolidWorks.Idx;

namespace SharedCopper.SolidWorks.Sync
{
    /// <summary>
    /// What the add-in keeps beside a board's assembly (&lt;assembly&gt;.sharedcopper.xml): each synced object's last
    /// agreed state (what both sides have accepted, with its IDX identifier and sequence) and where it lives in
    /// SolidWorks, plus the add-in's proposals still waiting for an answer. No secrets: the link code is kept per user
    /// (Link.cs).
    /// </summary>
    public sealed class SyncState
    {
        [XmlAttribute] public string Board;
        /// <summary>The design's IDX CreationDateTime: the same in every message (idx-reference.md §5.3).</summary>
        [XmlAttribute] public string Created;
        /// <summary>The server link (board page: "Paste this link and code into the SolidWorks add-in").</summary>
        [XmlAttribute] public string Link;
        public List<Entry> Entries = new List<Entry>();
        public List<Pending> Pending = new List<Pending>();

        public static string PathFor(string assemblyPath) => Path.ChangeExtension(assemblyPath, ".sharedcopper.xml");

        public static SyncState Load(string assemblyPath)
        {
            var p = PathFor(assemblyPath);
            if (!File.Exists(p)) return null;
            using (var r = File.OpenRead(p)) return (SyncState)new XmlSerializer(typeof(SyncState)).Deserialize(r);
        }

        public void Save(string assemblyPath)
        {
            var p = PathFor(assemblyPath);
            var tmp = p + ".tmp";
            using (var w = File.Create(tmp)) new XmlSerializer(typeof(SyncState)).Serialize(w, this);
            if (File.Exists(p)) File.Delete(p);
            File.Move(tmp, p);
        }

        public Entry Find(IdxId id) => id == null ? null : Entries.FirstOrDefault(e => e.Id?.Object == id.Object);
        public Entry FindKey(string key) => key == null ? null : Entries.FirstOrDefault(e => e.Agreed?.Key == key || e.Current?.Key == key);
    }

    public sealed class Entry
    {
        /// <summary>The object's identifier (its current agreed sequence; for a new object, the one proposed).</summary>
        public IdxId Id;
        /// <summary>The last state both sides accepted; null for an object the add-in made and the board hasn't accepted yet.</summary>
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
