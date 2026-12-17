using System;
using System.Collections.Generic;
using System.Linq;
using System.Xml.Serialization;

namespace SharedCopper.SolidWorks.Idx
{
    /// <summary>An EDMDIdentifier (idx-reference.md §2.1). The tuple names one immutable state; Sequence counts states.</summary>
    public sealed class IdxId
    {
        [XmlAttribute] public string Scope = "";
        [XmlAttribute] public string Number = "";
        [XmlAttribute] public string Version = "1";
        [XmlAttribute] public string Revision = "0";
        [XmlAttribute] public string Sequence = "0";

        public IdxId() { }
        public IdxId(string scope, string number, int sequence = 0) { Scope = scope; Number = number; Sequence = sequence.ToString(); }

        [XmlIgnore] public int Seq => int.TryParse(Sequence, out var s) ? s : 0;
        public IdxId WithSequence(int s) => new IdxId { Scope = Scope, Number = Number, Version = Version, Revision = Revision, Sequence = s.ToString() };

        /// <summary>The object, whatever its state: (scope, number, version, revision).</summary>
        [XmlIgnore] public string Object => $"{Scope}::{Number} v{Version} r{Revision}";
        public bool SameState(IdxId o) => o != null && Object == o.Object && Sequence == o.Sequence;
        public override string ToString() => $"{Object} s{Sequence}";
    }

    /// <summary>A name/value pair: UserProperties carried through so that what we send back says what we were sent.</summary>
    public sealed class Prop
    {
        [XmlAttribute] public string Key;
        [XmlAttribute] public string Value;
        public Prop() { }
        public Prop(string k, string v) { Key = k; Value = v; }
    }

    public enum ObjKind { Board, Component, Hole, Copper, Keepout, Other }

    /// <summary>One synced object: a top-level IDX assembly item, as the board's mechanical model holds it.</summary>
    [XmlInclude(typeof(BoardObj)), XmlInclude(typeof(ComponentObj)), XmlInclude(typeof(HoleObj)), XmlInclude(typeof(CopperObj)), XmlInclude(typeof(KeepoutObj))]
    public abstract class IdxObject
    {
        public IdxId Id;
        /// <summary>SharedCopper's object key (KICAD_OBJECT: "board", "component:&lt;kiid&gt;", "copper:&lt;kiid&gt;@F.Cu", ...), when it has one.</summary>
        [XmlAttribute] public string Key;
        [XmlAttribute] public string Name;
        [XmlAttribute] public string GeometryType;
        /// <summary>The ItemInstance's name (InstanceName ObjectName): what a deletion names.</summary>
        [XmlAttribute] public string InstanceName;
        public List<Prop> Props = new List<Prop>();

        [XmlIgnore] public abstract ObjKind Kind { get; }
        /// <summary>What the review list calls it: "U3", "copper area on F.Cu (GND)".</summary>
        [XmlIgnore] public abstract string Label { get; }
        /// <summary>Whether the MCAD side may change it (idx-reference.md §4.7: tracks, pads, vias and holes are ECAD's).</summary>
        [XmlIgnore] public virtual bool Editable => true;

        public string Prop(string key) => Props.FirstOrDefault(p => p.Key == key)?.Value;

        /// <summary>A copy to give other values (its lists, outlines and placement are shared: replace them, don't change them).</summary>
        public IdxObject Clone() => (IdxObject)MemberwiseClone();
    }

    public sealed class LayerInfo
    {
        [XmlAttribute] public string Name;
        [XmlAttribute] public string LayerType;
        [XmlAttribute] public string GeometryType;
        [XmlAttribute] public double Lower;
        [XmlAttribute] public double Upper;
        [XmlAttribute] public string Material;
    }

    public sealed class BoardObj : IdxObject
    {
        [XmlAttribute] public double Thickness;
        public List<Region> Outline = new List<Region>();
        /// <summary>Layers top to bottom (idx-4.5's stackup), read-only on the MCAD side.</summary>
        public List<LayerInfo> Layers = new List<LayerInfo>();
        /// <summary>The stackup assembly's identifier, sent along with the board.</summary>
        public IdxId StackupId;

        public override ObjKind Kind => ObjKind.Board;
        public override string Label => "board";
    }

    public sealed class Model3dRef
    {
        [XmlAttribute] public string Identifier;
        [XmlAttribute] public string Location;
        [XmlAttribute] public string Format;
        /// <summary>The model's 4x4 placement in the footprint frame, row-major, mm (idx.ts model3d: T·Rz·Ry·Rx·S).</summary>
        public double[] Matrix;
    }

    public sealed class ComponentObj : IdxObject
    {
        [XmlAttribute] public string Ref;
        [XmlAttribute] public string Kiid;
        [XmlAttribute] public string PackageName;
        public IdxId PackageId;
        [XmlAttribute] public string PackageDescription;
        public List<Prop> PackageProps = new List<Prop>();
        /// <summary>On the board (det -1 on the bottom, idx-reference.md §4.4).</summary>
        public Affine Placement = Affine.Identity;
        /// <summary>The instance's zOffset: away from the mounting surface.</summary>
        [XmlAttribute] public double ZOffset;
        /// <summary>Bottom by AssembleToName with det +1 (idx-reference.md §4.4's alternative): placement as seen from below.</summary>
        [XmlAttribute] public bool BottomByName;
        [XmlAttribute] public double Height = 1;
        /// <summary>The package outline in footprint-local coordinates.</summary>
        public List<Region> Outline = new List<Region>();
        public Model3dRef Model;

        public override ObjKind Kind => ObjKind.Component;
        public override string Label => Ref ?? Name ?? Id?.Number;
        [XmlIgnore] public bool Bottom => Placement.Det < 0 || BottomByName;
    }

    public sealed class HoleObj : IdxObject
    {
        public Affine Placement = Affine.Identity;
        [XmlAttribute] public string Padstack;
        public IdxId PadstackId;
        [XmlAttribute] public bool Plated;
        [XmlAttribute] public bool Via;
        [XmlAttribute] public string Owner;
        /// <summary>Local geometry: round holes as circles, slots as strokes.</summary>
        public List<Loop> Loops = new List<Loop>();
        public List<Stroke> Strokes = new List<Stroke>();
        [XmlAttribute] public string FeatureType;
        [XmlAttribute] public string ShapeElementType;

        public override ObjKind Kind => ObjKind.Hole;
        public override string Label => Via ? "via hole" : $"hole of {Owner ?? "the board"}";
        public override bool Editable => false;
    }

    public sealed class CopperObj : IdxObject
    {
        [XmlAttribute] public string Layer;
        [XmlAttribute] public string Net;
        [XmlAttribute] public double Lower;
        [XmlAttribute] public double Upper;
        [XmlAttribute] public bool HasBounds;
        public List<Region> Regions = new List<Region>();
        public List<Stroke> Strokes = new List<Stroke>();
        /// <summary>Zone outlines and filled copper shapes: what MCAD may change. Tracks, pads and fills are read-only.</summary>
        [XmlAttribute] public bool IsEditable;
        [XmlAttribute] public string KicadClass;
        /// <summary>A pad's pin, "J1.23" (PIN_NUMBER): which component it is on.</summary>
        [XmlAttribute] public string Pin;
        /// <summary>The 3.0 form: a FunctionalItemShape user area (idx-reference.md §4.6).</summary>
        [XmlAttribute] public bool UserArea;

        public override ObjKind Kind => ObjKind.Copper;
        public override bool Editable => IsEditable;
        public override string Label => $"{Noun} on {Layer}{(string.IsNullOrEmpty(Net) ? "" : $" ({Net})")}";
        [XmlIgnore] public string Noun => GeometryType == "COPPER_TRACE" ? "track" : GeometryType == "COPPER_PAD" ? "pad" : Key?.StartsWith("fill:") == true ? "zone fill" : "copper area";
    }

    public sealed class KeepoutObj : IdxObject
    {
        [XmlAttribute] public bool KeepIn;
        public List<string> Purposes = new List<string>();
        /// <summary>KICAD_LAYERS: the exact KiCad layer set.</summary>
        [XmlAttribute] public string Layers;
        [XmlAttribute] public string Side;
        public double? Lower;
        public double? Upper;
        public List<Region> Outline = new List<Region>();
        [XmlAttribute] public string KicadName;

        public bool ShouldSerializeLower() => Lower.HasValue;
        public bool ShouldSerializeUpper() => Upper.HasValue;

        public override ObjKind Kind => ObjKind.Keepout;
        public override string Label => $"{(KeepIn ? "keep-in" : "keepout")}{(string.IsNullOrEmpty(KicadName) ? "" : " " + KicadName)}";
        public override bool Editable => !KeepIn;
    }

    /// <summary>One IDX message's header, and the board's mechanical model it carries.</summary>
    public sealed class IdxMessage
    {
        public string Description;
        public string Created;
        public string Modified;
        public string CreatorName;
        public string CreatorSystem;
        public string IdxVersion;
        /// <summary>"baseline" (SendInformation), "changes" (SendChanges), or "" when there is no ProcessInstruction.</summary>
        public string Kind = "";
        public List<IdxObject> Objects = new List<IdxObject>();
        public List<Transaction> Transactions = new List<Transaction>();
        /// <summary>Items a change names, by state: their Accept value in a response (null: none).</summary>
        public Dictionary<string, bool?> Accepts = new Dictionary<string, bool?>();
        /// <summary>Each object by its identifier's state (scope, number, version, revision, sequence).</summary>
        public IdxObject Find(IdxId id)
        {
            if (id == null) return null;
            if (_byState == null || _indexed != Objects.Count)
            {
                _byState = new Dictionary<string, IdxObject>();
                foreach (var o in Objects) if (o.Id != null && !_byState.ContainsKey(StateKey(o.Id))) _byState[StateKey(o.Id)] = o;
                _indexed = Objects.Count;
            }
            return _byState.TryGetValue(StateKey(id), out var found) ? found : null;
        }
        Dictionary<string, IdxObject> _byState;
        int _indexed;
        /// <summary>A NewItem whose item has no instances: the object's deletion (idx-reference.md §5.1).</summary>
        public HashSet<string> Empty = new HashSet<string>();

        public BoardObj Board => Objects.OfType<BoardObj>().FirstOrDefault();
        public static string StateKey(IdxId id) => id.ToString();
    }

    public sealed class Transaction
    {
        public string Description;
        public List<IdxChange> Changes = new List<IdxChange>();
    }

    public sealed class IdxChange
    {
        public IdxId NewItem;
        public IdxId Predecessor;
        public List<string> Deleted = new List<string>();
        public string Description;
        /// <summary>The KICAD_OBJECT of the item, copied into an answer's stub (the server keys answers on it).</summary>
        public string Key;
        public string Name;
    }
}
