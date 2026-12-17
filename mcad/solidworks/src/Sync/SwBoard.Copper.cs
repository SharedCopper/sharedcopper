using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using SharedCopper.SolidWorks.Idx;
using SolidWorks.Interop.sldworks;
using SolidWorks.Interop.swconst;
using Loop = SharedCopper.SolidWorks.Idx.Loop;

namespace SharedCopper.SolidWorks.Sync
{
    /// <summary>
    /// Read-only copper (tracks, pads, zone fills), drawn as flat sheets (SwBodies), not as sketches and extrudes:
    ///
    /// - a pad is in its component's part, so a footprint that moves takes its pads along by its one transform.
    ///   Components of one package with the same pads share a part; when one's pads come to differ, it gets a copy of
    ///   the part (the package's body and its faces the same, so mates on it hold);
    /// - everything else (tracks, fills, pads of a component that shows a person's own SolidWorks part) is in the
    ///   board's copper part, beside the board part, where sketches and mates are.
    ///
    /// Why flat: 703 pads take 2 s to insert as sheets and 23 s as solids, and SolidWorks' interference detection
    /// doesn't find copper in the board. One body per layer isn't possible: SolidWorks keeps no body of separate pieces.
    ///
    /// DrawCopper compares what the agreed states want with what those parts have, and changes the difference.
    /// </summary>
    public sealed partial class SwBoard
    {
        SwBodies _bodies;
        bool _copperDirty;
        /// <summary>Pads the board has sent since the last DrawCopper: their components' PadsAt follows.</summary>
        readonly HashSet<Entry> _padsSent = new HashSet<Entry>();
        /// <summary>Components by reference; null for one that several have.</summary>
        Dictionary<string, Entry> _refs;
        readonly Dictionary<string, IModelDoc2> _docs = new Dictionary<string, IModelDoc2>(StringComparer.OrdinalIgnoreCase);
        /// <summary>Parts changed since the last Save.</summary>
        readonly HashSet<IModelDoc2> _changed = new HashSet<IModelDoc2>();

        string CopperPartName => Path.GetFileNameWithoutExtension(AssemblyPath) + "-copper.SLDPRT";

        /// <summary>The read-only copper this board shows; setting it redraws.</summary>
        public CopperDetail Copper
        {
            get => State.Copper;
            set
            {
                if (State.Copper == value && State.Format == SyncState.CurrentFormat) return;
                State.Copper = value;
                _copperDirty = true;
                using (Quiet())
                {
                    DrawCopper();
                    Rebuild();
                }
            }
        }

        static bool IsPad(IdxObject o) => o is CopperObj c && !c.Editable && c.GeometryType == "COPPER_PAD";

        bool IsShown(CopperObj c) => State.Copper == CopperDetail.All || (State.Copper == CopperDetail.Pads && IsPad(c));

        /// <summary>The component a pin ("J1.23") is on. (References may have dots, so the longest one that fits.)</summary>
        Entry OwnerOf(string pin)
        {
            if (pin == null) return null;
            if (_refs == null)
            {
                _refs = new Dictionary<string, Entry>();
                foreach (var e in State.Entries)
                    if (e.Agreed is ComponentObj c && c.Ref != null) _refs[c.Ref] = _refs.ContainsKey(c.Ref) ? null : e;
            }
            for (var dot = pin.LastIndexOf('.'); dot > 0; dot = pin.LastIndexOf('.', dot - 1))
                if (_refs.TryGetValue(pin.Substring(0, dot), out var e)) return e;
            return null;
        }

        /// <summary>A component to show, with the pads its part should have.</summary>
        sealed class Placed
        {
            public Entry E;
            public ComponentObj C;
            /// <summary>Null: not in the assembly yet.</summary>
            public Component2 Comp;
            /// <summary>The part it shows, when that is one of ours.</summary>
            public DrawnPart Part;
            public readonly List<DrawnSheet> Want = new List<DrawnSheet>();
        }

        /// <summary>Read-only copper, and the components a baseline adds, as the agreed states have them.</summary>
        void DrawCopper()
        {
            var old = State.Format < SyncState.CurrentFormat;
            if (!_copperDirty && !old) return;
            _copperDirty = false;
            Trace("copper");
            using var _ = Timed("copper");
            if (old) FromFormat1();

            foreach (var e in State.Entries.Where(e => e.Owner == null && e.Agreed is CopperObj c && c.Pin != null && IsPad(c))) e.Owner = OwnerOf(((CopperObj)e.Agreed).Pin)?.Id.Object;
            foreach (var e in _padsSent)
                if (Component(e.Owner) is Entry owner) owner.PadsAt = ((ComponentObj)owner.Agreed).Placement;
            _padsSent.Clear();

            var placed = new Dictionary<string, Placed>();
            foreach (var e in State.Entries)
            {
                if (!(e.Agreed is ComponentObj c)) continue;
                var p = new Placed { E = e, C = c, Comp = ComponentOf(e) };
                if (p.Comp == null && e.Component != null) continue; // deleted in SolidWorks, and not answered yet
                if (e.ModelPart == null) p.Part = PartOf(p.Comp);
                placed[e.Id.Object] = p;
            }
            var loose = new List<DrawnSheet>();
            foreach (var e in State.Entries)
            {
                if (!(e.Agreed is CopperObj c) || c.Editable || !IsShown(c)) continue;
                if (e.Owner == null) loose.AddRange(Sheets(c).Select(Hashed));
                else if (placed.TryGetValue(e.Owner, out var p))
                {
                    // A component that shows another part (the model's, or one a person put there) has its pads beside it
                    if (Ours(p)) p.Want.AddRange(Sheets(c).Select(s => Local(s, p)));
                    else loose.AddRange(Sheets(c).Select(Hashed));
                }
            }

            var add = new List<(Placed p, string path)>();
            foreach (var g in placed.Values.Where(Ours).GroupBy(p => p.Part?.Package ?? PackageKey(p.C))) DrawPackage(g.Key, g.ToList(), add);
            add.AddRange(placed.Values.Where(p => p.Comp == null && !Ours(p)).Select(p => (p, PartFor(p.E, p.C))));
            AddNew(add);
            DrawLoose(loose);
        }

        /// <summary>Whether a component's part is ours to draw in: not a 3D model's, nor one a person replaced it with.</summary>
        bool Ours(Placed p) => p.Comp == null ? FindModelPart(p.C) == null : p.Part != null;

        Entry Component(string id) => id == null ? null : State.ById(id) is Entry e && e.Agreed is ComponentObj ? e : null;

        DrawnPart PartOf(Component2 comp)
        {
            var path = comp?.GetPathName();
            if (string.IsNullOrEmpty(path) || !string.Equals(Path.GetDirectoryName(path), Folder, StringComparison.OrdinalIgnoreCase)) return null;
            return State.Parts.FirstOrDefault(p => p.Package != null && string.Equals(p.File, Path.GetFileName(path), StringComparison.OrdinalIgnoreCase));
        }

        /// <summary>A copper item's sheets in the board's frame, at its layer's outer face.</summary>
        IEnumerable<DrawnSheet> Sheets(CopperObj c)
        {
            var (lo, hi) = Shown(c);
            var z = c.Layer.StartsWith("B.") ? lo : hi;
            return c.Regions.Concat(c.Strokes.Select(s => new Region { Outer = Geo.StrokeOutline(s) })).Select(r => new DrawnSheet { Z = z, Shape = r });
        }

        static DrawnSheet Hashed(DrawnSheet s)
        {
            var t = new StringBuilder();
            foreach (var l in new[] { s.Shape.Outer }.Concat(s.Shape.Holes))
            {
                if (l.IsCircle) t.Append('c').Append(l.Center).Append(Geo.Fmt(l.Radius));
                else foreach (var e in l.Segs) t.Append(e.A).Append(e.B).Append(Geo.Fmt(e.Sweep));
                t.Append('|');
            }
            s.Hash = Hash(t.ToString());
            return s;
        }

        static string Hash(string s)
        {
            using (var h = SHA256.Create()) return string.Concat(h.ComputeHash(Encoding.UTF8.GetBytes(s)).Take(10).Select(b => b.ToString("x2")));
        }

        /// <summary>A sheet on the board in its component's frame (the inverse of FootprintMatrix, where its pads' states have it).</summary>
        DrawnSheet Local(DrawnSheet s, Placed p)
        {
            var at = p.E.PadsAt ?? p.C.Placement;
            return new DrawnSheet
            {
                Z = Math.Round(at.Det < 0 ? -s.Z - p.C.ZOffset : s.Z - Thickness - p.C.ZOffset, 6),
                Shape = Geo.Transformed(s.Shape, at.InverseOrthogonal()),
            };
        }

        static bool SameSheets(List<DrawnSheet> a, List<DrawnSheet> b) => a.Count == b.Count && Match(a, b, out var left).Count == 0 && left.Count == 0;

        /// <summary>Pairs what is wanted with what is there: returns the wanted ones that aren't there, and @left, the
        /// ones there that aren't wanted. A wanted one that is there takes its feature.</summary>
        static List<DrawnSheet> Match(List<DrawnSheet> want, List<DrawnSheet> have, out List<DrawnSheet> left)
        {
            var missing = new List<DrawnSheet>();
            if (have.Any(s => s.Hash != null))
            {
                var by = have.GroupBy(s => s.Hash + "@" + Geo.Fmt(s.Z)).ToDictionary(g => g.Key, g => new Queue<DrawnSheet>(g));
                foreach (var w in want)
                    if (by.TryGetValue(w.Hash + "@" + Geo.Fmt(w.Z), out var q) && q.Count > 0) w.FeatureId = q.Dequeue().FeatureId;
                    else missing.Add(w);
                left = by.Values.SelectMany(q => q).ToList();
                return missing;
            }
            left = have.ToList();
            foreach (var w in want)
            {
                var i = left.FindIndex(w.Same);
                if (i < 0) { missing.Add(w); continue; }
                w.FeatureId = left[i].FeatureId;
                left.RemoveAt(i);
            }
            return missing;
        }

        /// <summary>One package's components: each shows the part with its pads, made, changed or copied where there isn't one.</summary>
        void DrawPackage(string package, List<Placed> all, List<(Placed p, string path)> add)
        {
            var kinds = new List<List<Placed>>();
            foreach (var p in all)
            {
                var same = kinds.FirstOrDefault(k => SameSheets(p.Want, k[0].Want));
                if (same != null) same.Add(p);
                else kinds.Add(new List<Placed> { p });
            }
            var free = State.Parts.Where(p => p.Package == package).ToList();
            var parts = new Dictionary<List<Placed>, DrawnPart>();
            void Take(List<Placed> kind, IEnumerable<DrawnPart> from)
            {
                // The one most of them show already
                var part = from.OrderByDescending(x => kind.Count(p => p.Part == x)).FirstOrDefault();
                if (part == null) return;
                parts[kind] = part;
                free.Remove(part);
            }
            kinds = kinds.OrderByDescending(k => k.Count).ToList();
            foreach (var k in kinds) Take(k, free.Where(p => SameSheets(k[0].Want, p.Sheets)));
            foreach (var k in kinds.Where(k => !parts.ContainsKey(k)).ToList()) Take(k, free.Where(p => k.Any(x => x.Part == p) || all.All(x => x.Part != p)).ToList());
            foreach (var k in kinds)
            {
                if (!parts.TryGetValue(k, out var part))
                {
                    var from = k.Select(p => p.Part).FirstOrDefault(p => p != null) ?? State.Parts.FirstOrDefault(p => p.Package == package);
                    part = parts[k] = from == null ? NewPackage(k[0].C) : CopyOf(from, k[0].C);
                }
                Draw(part, k[0].Want, $"{k[0].C.Label}'s pads");
                var path = Path.Combine(Folder, part.File);
                foreach (var p in k)
                    if (p.Comp == null) add.Add((p, path));
                    else if (p.Part != part) Swap(p.E, p.C, p.Comp, path);
            }
        }

        /// <summary>The board's copper part, made (and fixed at the assembly's origin, as the board is) when first needed.</summary>
        void DrawLoose(List<DrawnSheet> want)
        {
            var part = State.Parts.FirstOrDefault(p => p.Package == null);
            if (part == null)
            {
                if (want.Count == 0) return;
                part = new DrawnPart { File = CopperPartName };
                NewPart(part.File);
                State.Parts.Add(part);
                Fix(AddComponent(Path.Combine(Folder, part.File), Unmoved) ?? throw new InvalidOperationException("couldn't place the copper part in the assembly"));
            }
            Draw(part, want, "the board's pads, tracks, and fills");
        }

        /// <summary>@part's sheets become @want.</summary>
        void Draw(DrawnPart part, List<DrawnSheet> want, string what)
        {
            var missing = Match(want, part.Sheets, out var left);
            if (missing.Count == 0 && left.Count == 0) return;
            Trace($"draw {what}: {missing.Count} new, {left.Count} gone, {want.Count - missing.Count} kept");
            var doc = Doc(part.File);
            doc.FeatureManager.EnableFeatureTree = false;
            try
            {
                // The part's own colour, so that each sheet needn't have one (a package's body does)
                if (part.Sheets.Count == 0) doc.MaterialPropertyValues = Material(CopperColor);
                if (_bodies == null) _bodies = new SwBodies(_sw);
                SwBodies.Delete(doc, left.Select(s => s.FeatureId));
                var bad = 0;
                foreach (var s in missing)
                {
                    var f = _bodies.Sheet(s.Shape, s.Z) is IBody2 body ? SwBodies.Insert(doc, body) : null;
                    if (f == null) bad++;
                    s.FeatureId = f?.GetID() ?? 0;
                }
                if (bad > 0) Log.Add($"SolidWorks couldn't draw {bad} of {what}. {(bad == 1 ? "It isn't" : "They aren't")} shown. The board data is unchanged.");
            }
            finally { doc.FeatureManager.EnableFeatureTree = true; }
            part.Sheets = want.Select(s => new DrawnSheet { Z = s.Z, FeatureId = s.FeatureId, Hash = s.Hash, Shape = s.Hash == null ? s.Shape : null }).ToList();
            _changed.Add(doc);
        }

        // ---- Parts

        static readonly double[] Unmoved = { 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 };

        static double[] Material(double[] rgb) => new[] { rgb[0], rgb[1], rgb[2], 1, 1, 0.5, 0.3, 0, 0 };

        /// <summary>What a package's body is made from: components with the same key can share a part.</summary>
        static string PackageKey(ComponentObj c) =>
            Hash((c.PackageId?.ToString() ?? c.PackageName) + "|" + Geo.Fmt(c.Height) + "|" + string.Join(";", c.Outline.Select(r => string.Join(",", Geo.Flatten(r.Outer).Select(p => p.ToString())))));

        string FreeName(ComponentObj c)
        {
            var safe = new string((c.PackageName ?? "package").Select(ch => char.IsLetterOrDigit(ch) || ch == '-' || ch == '_' || ch == '.' ? ch : '_').ToArray());
            for (var n = 1; ; n++)
            {
                var name = $"{Path.GetFileNameWithoutExtension(AssemblyPath)}-{safe}-{n}.SLDPRT";
                if (!File.Exists(Path.Combine(Folder, name)) && !State.Parts.Any(p => string.Equals(p.File, name, StringComparison.OrdinalIgnoreCase))) return name;
            }
        }

        /// <summary>
        /// @f, with the documents it makes or opens kept without a window: a person importing a board doesn't want one
        /// for each package. (In a SolidWorks started hidden every document is already without one, and switching that
        /// back would bring its main window up.)
        /// </summary>
        T Windowless<T>(Func<T> f)
        {
            if (!_sw.Visible) return f();
            _sw.DocumentVisible(false, (int)swDocumentTypes_e.swDocPART);
            try { return f(); }
            finally { _sw.DocumentVisible(true, (int)swDocumentTypes_e.swDocPART); }
        }

        IModelDoc2 NewPart(string file) => Windowless(() =>
        {
            using var _ = Timed("new parts");
            var doc = NewDoc(swUserPreferenceStringValue_e.swDefaultTemplatePart);
            SaveAs(doc, Path.Combine(Folder, file));
            _docs[file] = doc;
            _opened.Add(doc);
            return doc;
        });

        /// <summary>One of our parts' documents: the one the assembly has loaded, else opened.</summary>
        IModelDoc2 Doc(string file)
        {
            if (_docs.TryGetValue(file, out var doc)) return doc;
            var path = Path.Combine(Folder, file);
            doc = _sw.GetOpenDocumentByName(path) as IModelDoc2;
            if (doc == null)
            {
                doc = Windowless(() => Open(path, swDocumentTypes_e.swDocPART));
                _opened.Add(doc);
            }
            return _docs[file] = doc;
        }

        /// <summary>A part for @c's package: its outline up to its height, without pads yet.</summary>
        DrawnPart NewPackage(ComponentObj c)
        {
            var part = new DrawnPart { File = FreeName(c), Package = PackageKey(c) };
            var doc = NewPart(part.File);
            if (_bodies == null) _bodies = new SwBodies(_sw);
            var outline = c.Outline.Count > 0 ? c.Outline : new List<Region> { new Region { Outer = Loop.Of(new[] { new Seg(new Pt(-0.5, -0.5), new Pt(0.5, -0.5)), new Seg(new Pt(0.5, -0.5), new Pt(0.5, 0.5)), new Seg(new Pt(0.5, 0.5), new Pt(-0.5, 0.5)), new Seg(new Pt(-0.5, 0.5), new Pt(-0.5, -0.5)) }) } };
            foreach (var r in outline)
            {
                var f = _bodies.Solid(r, c.Height) is IBody2 body ? SwBodies.Insert(doc, body) : null;
                if (f == null) throw new InvalidOperationException($"SolidWorks couldn't make {c.Label}'s package ({c.PackageName})");
                f.Name = outline.Count == 1 ? "Package" : $"Package {outline.IndexOf(r) + 1}";
                SwGeometry.Color(f, PackageColor[0], PackageColor[1], PackageColor[2]);
            }
            _changed.Add(doc);
            State.Parts.Add(part);
            return part;
        }

        /// <summary>A copy of one of our parts, for components whose pads are no longer like the others': everything in it keeps its ids.</summary>
        DrawnPart CopyOf(DrawnPart from, ComponentObj c)
        {
            var part = new DrawnPart { File = FreeName(c), Package = from.Package, Sheets = from.Sheets.ToList() };
            int err = 0, warn = 0;
            Trace($"copy {from.File} to {part.File}");
            if (!Doc(from.File).Extension.SaveAs3(Path.Combine(Folder, part.File), (int)swSaveAsVersion_e.swSaveAsCurrentVersion, (int)(swSaveAsOptions_e.swSaveAsOptions_Silent | swSaveAsOptions_e.swSaveAsOptions_Copy), null, null, ref err, ref warn))
                throw new InvalidOperationException($"couldn't copy {from.File}: error {err}, warning {warn}");
            State.Parts.Add(part);
            return part;
        }

        /// <summary>The part for @c's package, whatever its pads (DrawCopper sees to those).</summary>
        string PackagePart(ComponentObj c)
        {
            var key = PackageKey(c);
            return Path.Combine(Folder, (State.Parts.FirstOrDefault(p => p.Package == key && File.Exists(Path.Combine(Folder, p.File))) ?? NewPackage(c)).File);
        }

        /// <summary>Components placed together: SolidWorks updates the assembly once, not for each.</summary>
        void AddNew(List<(Placed p, string path)> add)
        {
            if (add.Count == 0) return;
            Trace($"add {add.Count} component(s)");
            using var _ = Timed("place");
            foreach (var path in add.Select(a => a.path).Distinct(StringComparer.OrdinalIgnoreCase)) Doc(path);
            var made = ((IAssemblyDoc)_asm).AddComponents3(add.Select(a => a.path).ToArray(), add.Select(a => (object)ToSw(MatrixFor(a.p.E, a.p.C))).ToArray(), add.Select(a => "").ToArray()) as object[];
            for (var i = 0; i < add.Count; i++)
                Placing(add[i].p.E, add[i].p.C, (i < made?.Length ? made[i] as Component2 : null) ?? throw new InvalidOperationException($"couldn't place {add[i].p.C.Label}"));
        }

        /// <summary>A board imported before SyncState.CurrentFormat: its copper's sketches and extrudes out of the board part.</summary>
        void FromFormat1()
        {
            var drawn = State.Entries.Where(e => e.FeatureId != 0 && e.Agreed is CopperObj c && !c.Editable).ToList();
            if (drawn.Count > 0)
            {
                Trace($"taking {drawn.Count} read-only copper features out of the board part");
                Activate(_part);
                SwBodies.Delete(_part, drawn.Select(e => e.FeatureId));
                _partChanged = true;
                foreach (var e in drawn) (e.FeatureId, e.FeatureName, e.Part) = (0, null, null);
                Log.Add("This board was imported with an older version of the add-in. Its pads, tracks, and fills were redrawn so updates are faster. Any mates attached to the old copper are broken. All other mates are unchanged.");
            }
            foreach (var e in State.Entries)
            {
                if (!(e.Agreed is ComponentObj c) || e.ModelPart != null || !(ComponentOf(e)?.GetPathName() is string path)) continue;
                if (!string.Equals(Path.GetDirectoryName(path), Folder, StringComparison.OrdinalIgnoreCase)) continue;
                if (!State.Parts.Any(p => string.Equals(p.File, Path.GetFileName(path), StringComparison.OrdinalIgnoreCase))) State.Parts.Add(new DrawnPart { File = Path.GetFileName(path), Package = PackageKey(c) });
            }
            State.Format = SyncState.CurrentFormat;
        }
    }
}
