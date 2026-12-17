using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using SharedCopper.SolidWorks.Idx;
using SolidWorks.Interop.sldworks;
using SolidWorks.Interop.swconst;
using Loop = SharedCopper.SolidWorks.Idx.Loop;

namespace SharedCopper.SolidWorks.Sync
{
    /// <summary>
    /// A board in SolidWorks, synced over IDX (plans/mcad-sync.md). An assembly holds the board part and one
    /// component per footprint:
    ///
    /// - the board part: the board body (its outline sketch, extruded to the board's thickness), drilled holes as one
    ///   cut, then one body per copper item and keepout, each on its own sketch, from its IDX z range. Copper areas
    ///   (zone outlines, filled copper shapes) and keepouts are editable; tracks, pads and zone fills are read-only
    ///   appearance bodies (idx-reference.md §4.7).
    /// - footprints: a part per package (its outline extruded to its height), or the SolidWorks part named like the
    ///   IDX 3D model when one is found beside the baseline; placed top side up at z = thickness, or upside down at z = 0
    ///   (R(θ)·diag(1,-1,-1) for IDX's R(θ)·diag(1,-1), idx-reference.md §4.4).
    ///
    /// The sidecar (SyncState) maps each IDX object to its feature or component and keeps the last agreed states, which
    /// is what a proposal is computed against.
    /// </summary>
    public sealed class SwBoard
    {
        readonly ISldWorks _sw;
        readonly IMathUtility _math;
        public string AssemblyPath { get; private set; }
        public SyncState State { get; private set; }
        IModelDoc2 _asm;
        IModelDoc2 _part;
        SwGeometry _geo;
        bool _holesDirty;
        /// <summary>Holes changed since the last FlushHoles: their loops before (null: new).</summary>
        readonly Dictionary<Entry, List<Loop>> _holesOld = new Dictionary<Entry, List<Loop>>();
        /// <summary>Holes removed since the last FlushHoles, with their loops and sketch entities.</summary>
        readonly List<(Entry e, List<Loop> old)> _holesGone = new List<(Entry, List<Loop>)>();
        /// <summary>Mates by the component they hold (component name), found once per Apply.</summary>
        Dictionary<string, List<string>> _mates;
        readonly Dictionary<string, string> _packages = new Dictionary<string, string>();
        readonly List<IModelDoc2> _opened = new List<IModelDoc2>();
        /// <summary>Folders searched for a SolidWorks part named like a component's 3D model.</summary>
        public List<string> ModelFolders { get; } = new List<string>();
        public List<string> Log { get; } = new List<string>();
        /// <summary>What each in-place edit kept (tests and the add-in's log): "board outline: 9 of 9 sketch entities kept".</summary>
        public List<string> InPlace { get; } = new List<string>();
        /// <summary>Each step as it starts (tests: which call a prompt came from).</summary>
        public static Action<string> Trace = _ => { };

        static readonly double[] BoardColor = { 0.1, 0.42, 0.22 };
        static readonly double[] AreaColor = { 0.93, 0.6, 0.25 };
        static readonly double[] CopperColor = { 0.72, 0.45, 0.2 };
        static readonly double[] KeepoutColor = { 0.9, 0.15, 0.15 };
        static readonly double[] PackageColor = { 0.18, 0.18, 0.2 };

        SwBoard(object sw)
        {
            _sw = (ISldWorks)sw;
            _math = (IMathUtility)_sw.GetMathUtility();
        }

        string Folder => Path.GetDirectoryName(AssemblyPath);
        string BoardPartPath => Path.Combine(Folder, State.Entries.Select(e => e.Part).FirstOrDefault(p => p != null) ?? BoardPartName);
        string BoardPartName => Path.GetFileNameWithoutExtension(AssemblyPath) + "-board.SLDPRT";

        // ---- Documents

        static string Template(ISldWorks sw, swUserPreferenceStringValue_e which)
        {
            var t = sw.GetUserPreferenceStringValue((int)which);
            if (string.IsNullOrEmpty(t) || !File.Exists(t)) throw new InvalidOperationException($"no default SolidWorks template ({which}): set one in Options > Default Templates");
            return t;
        }

        IModelDoc2 NewDoc(swUserPreferenceStringValue_e which) =>
            (IModelDoc2)_sw.NewDocument(Template(_sw, which), 0, 0, 0) ?? throw new InvalidOperationException("SolidWorks couldn't make a new document");

        void SaveAs(IModelDoc2 doc, string path)
        {
            int err = 0, warn = 0;
            if (!doc.Extension.SaveAs3(path, (int)swSaveAsVersion_e.swSaveAsCurrentVersion, (int)swSaveAsOptions_e.swSaveAsOptions_Silent, null, null, ref err, ref warn))
                throw new InvalidOperationException($"couldn't save {path}: error {err}, warning {warn}");
        }

        internal void Activate(IModelDoc2 doc)
        {
            int err = 0;
            _sw.ActivateDoc3(doc.GetTitle(), false, (int)swRebuildOnActivation_e.swDontRebuildActiveDoc, ref err);
        }

        IModelDoc2 Open(string path, swDocumentTypes_e type)
        {
            int err = 0, warn = 0;
            var doc = _sw.OpenDoc6(path, (int)type, (int)swOpenDocOptions_e.swOpenDocOptions_Silent, "", ref err, ref warn);
            if (doc == null) throw new InvalidOperationException($"couldn't open {path}: error {err}, warning {warn}");
            return doc;
        }

        /// <summary>A new board: an empty assembly and board part in @folder, then the baseline.</summary>
        /// <param name="modelFolders">Where to look for SolidWorks parts named like the IDX 3D models.</param>
        public static SwBoard Create(object sw, string folder, string name, IdxMessage baseline, IEnumerable<string> modelFolders = null)
        {
            folder = Path.GetFullPath(folder);
            Directory.CreateDirectory(folder);
            var b = new SwBoard(sw) { AssemblyPath = Path.Combine(Path.GetFullPath(folder), name + ".SLDASM"), State = new SyncState { Board = name } };
            if (modelFolders != null) b.ModelFolders.AddRange(modelFolders.Select(Path.GetFullPath));
            if (File.Exists(b.AssemblyPath)) throw new InvalidOperationException($"{b.AssemblyPath} exists");
            Trace("new board part");
            b._part = b.NewDoc(swUserPreferenceStringValue_e.swDefaultTemplatePart);
            Trace("save board part");
            b.SaveAs(b._part, Path.Combine(folder, b.BoardPartName));
            b.Activate(b._part);
            b._geo = new SwGeometry(b._part);
            Trace("new assembly");
            b._asm = b.NewDoc(swUserPreferenceStringValue_e.swDefaultTemplateAssembly);
            Trace("save assembly");
            b.SaveAs(b._asm, b.AssemblyPath);
            Trace("add board part");
            var asm = (IAssemblyDoc)b._asm;
            var comp = b.AddComponent(b._part.GetPathName(), new double[] { 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 })
                       ?? throw new InvalidOperationException("couldn't place the board part in the assembly");
            b._asm.ClearSelection2(true);
            if (!comp.IsFixed())
            {
                comp.Select4(false, null, false);
                asm.FixComponent();
                b._asm.ClearSelection2(true);
            }
            b.Apply(baseline);
            return b;
        }

        /// <summary>
        /// An existing board. A SolidWorks started hidden must have ISldWorks.DocumentVisible(false) set for the whole
        /// session first, or OpenDoc6 brings its main window up (test/SwHarness/HiddenSolidWorks.cs).
        /// </summary>
        public static SwBoard Open(object sw, string assemblyPath)
        {
            var b = new SwBoard(sw) { AssemblyPath = Path.GetFullPath(assemblyPath) };
            b.State = SyncState.Load(b.AssemblyPath) ?? throw new InvalidOperationException($"{assemblyPath} isn't a SharedCopper board (no {SyncState.PathFor(assemblyPath)})");
            Trace("open assembly");
            b._asm = b.Open(b.AssemblyPath, swDocumentTypes_e.swDocASSEMBLY);
            Trace("open board part");
            b._part = b.Open(b.BoardPartPath, swDocumentTypes_e.swDocPART);
            b._geo = new SwGeometry(b._part);
            Trace("activate assembly");
            b.Activate(b._asm);
            Trace("opened");
            return b;
        }

        static int _keeping;

        /// <summary>Inside KeepActive: SolidWorks' active document changes are ours, not a person's.</summary>
        public static bool Keeping => _keeping > 0;

        /// <summary>
        /// @f, with SolidWorks' active document put back after: opening a board activates its assembly, and a person
        /// may be in another window (the board part's, a drawing's).
        /// </summary>
        public static T KeepActive<T>(object sw, Func<T> f)
        {
            var s = (ISldWorks)sw;
            var active = s.ActiveDoc as IModelDoc2;
            var path = active?.GetPathName();
            _keeping++;
            try { return f(); }
            finally
            {
                try
                {
                    if (active != null && !string.Equals((s.ActiveDoc as IModelDoc2)?.GetPathName(), path, StringComparison.OrdinalIgnoreCase))
                    {
                        int err = 0;
                        s.ActivateDoc3(active.GetTitle(), false, (int)swRebuildOnActivation_e.swDontRebuildActiveDoc, ref err);
                    }
                }
                catch (System.Runtime.InteropServices.COMException) { /* closed meanwhile */ }
                finally { _keeping--; }
            }
        }

        public void Save()
        {
            Trace("save");
            int err = 0, warn = 0;
            foreach (var d in new[] { _part }.Concat(_opened).Concat(new[] { _asm }))
                d.Save3((int)swSaveAsOptions_e.swSaveAsOptions_Silent, ref err, ref warn);
            State.Save(AssemblyPath);
        }

        public void Close()
        {
            foreach (var d in _opened.Concat(new[] { _part, _asm }).Where(d => d != null)) _sw.CloseDoc(d.GetTitle());
            _opened.Clear();
        }

        public IModelDoc2 AssemblyDoc => _asm;
        public IModelDoc2 BoardPart => _part;

        // ---- Incoming: a baseline or SharedCopper's proposal

        static int Order(IdxObject o) => o is BoardObj ? 0 : o is HoleObj ? 1 : o is CopperObj ? 2 : o is KeepoutObj ? 3 : 4;

        /// <summary>
        /// Takes a baseline (the board as SharedCopper has it: everything is replaced) or SharedCopper's proposal
        /// (each transaction applied, or refused whole). Returns the answer to a proposal (null for a baseline).
        /// </summary>
        public string Apply(IdxMessage msg, string by = "SolidWorks")
        {
            using (Quiet()) return ApplyCore(msg, by);
        }

        string ApplyCore(IdxMessage msg, string by)
        {
            if (msg.Kind == "baseline" || msg.Kind == "")
            {
                if (msg.Board == null) Log.Add("baseline has no board outline: taken as a supplementary (copper) baseline");
                State.Created = msg.Created ?? State.Created;
                var seen = new HashSet<Entry>();
                Activate(_part);
                foreach (var o in msg.Objects.OrderBy(Order))
                {
                    if (Order(o) > 1) FlushHoles();
                    seen.Add(Ensure(o));
                }
                if (msg.Board != null)
                    foreach (var e in State.Entries.Where(e => e.Agreed != null && !seen.Contains(e)).ToList()) Remove(e);
                FlushHoles();
                Rebuild();
                return null;
            }
            // Components first (a held one refuses its holes too), then holes, copper and keepouts; answered in order
            int Rank(Transaction tr) => tr.Changes.Select(c => msg.Find(c.NewItem) is IdxObject o ? (o is BoardObj ? 0 : o is ComponentObj ? 1 : o is HoleObj ? 2 : o is CopperObj ? 3 : 4) : 5).DefaultIfEmpty(5).Min();
            var order = msg.Transactions.Select((tr, i) => (tr, i)).OrderBy(x => Rank(x.tr)).ThenBy(x => x.i).ToList();
            var accepts = new bool[msg.Transactions.Count];
            var comments = new string[msg.Transactions.Count];
            var held = new HashSet<string>();
            _mates = null;
            Activate(_part);
            foreach (var (tr, i) in order)
            {
                try
                {
                    foreach (var c in tr.Changes.OrderBy(c => Order(msg.Find(c.NewItem) ?? (IdxObject)new KeepoutObj())))
                    {
                        var entry = State.Find(c.Predecessor) ?? State.Find(c.NewItem) ?? State.FindKey(c.Key);
                        var item = msg.Find(c.NewItem);
                        if (item == null)
                        {
                            // A deletion (its next state has no instances), or an item SolidWorks doesn't show (the stackup)
                            if (msg.Empty.Contains(IdxMessage.StateKey(c.NewItem)) || c.Deleted.Count > 0)
                            {
                                if (entry != null) Remove(entry);
                            }
                            continue;
                        }
                        if (item is HoleObj h && h.Owner != null && held.Contains(h.Owner))
                            throw new Refused($"{h.Owner} is held in place by mates in SolidWorks, so its holes stay too");
                        try { Ensure(item); }
                        catch (Refused) when (item is ComponentObj cm)
                        {
                            held.Add(cm.Ref ?? cm.Name);
                            throw;
                        }
                    }
                    FlushHoles();
                    accepts[i] = true;
                }
                catch (Exception ex)
                {
                    Log.Add($"refused a change: {ex.Message}");
                    if (!(ex is Refused)) Diagnostics.Fail("applying a board change", ex);
                    accepts[i] = false;
                    comments[i] = ex is Refused ? ex.Message : $"SolidWorks couldn't apply it: {ex.Message}";
                }
            }
            Rebuild();
            return IdxWriter.Answer(msg, accepts.ToList(), comments.ToList(), by);
        }

        int _quiet;

        /// <summary>
        /// While open, the board part's FeatureManager tree and view don't update: with a feature per copper item,
        /// redrawing them after each sketch edit is most of an edit's time. Restored when the last one closes.
        /// </summary>
        internal IDisposable Quiet()
        {
            if (_quiet++ == 0)
            {
                _part.FeatureManager.EnableFeatureTree = false;
                if (_part.ActiveView is IModelView v) v.EnableGraphicsUpdate = false;
            }
            return new Done(() =>
            {
                if (--_quiet > 0) return;
                _part.FeatureManager.EnableFeatureTree = true;
                if (_part.ActiveView is IModelView v) v.EnableGraphicsUpdate = true;
            });
        }

        sealed class Done : IDisposable
        {
            Action _a;
            public Done(Action a) { _a = a; }
            public void Dispose() { _a?.Invoke(); _a = null; }
        }

        internal void Rebuild()
        {
            Trace("rebuild");
            _part.ForceRebuild3(false);
            // An edit in place that SolidWorks can't rebuild throws nothing: noted here, for the log and a report
            foreach (var l in Diagnostics.WhatsWrong(_part)) Trace("board part after rebuild: " + l);
            Activate(_asm);
            _asm.ForceRebuild3(false);
        }

        /// <summary>Make SolidWorks show @o (create or update), and record it as agreed.</summary>
        internal Entry Ensure(IdxObject o)
        {
            Trace($"ensure {o.Kind} {o.Id}");
            var e = State.Find(o.Id) ?? State.FindKey(o.Key);
            if (e == null)
            {
                e = new Entry();
                State.Entries.Add(e);
            }
            switch (o)
            {
                case BoardObj b: EnsureBoard(e, b); break;
                case HoleObj h:
                {
                    e.Part = BoardPartName;
                    var before = (e.Current ?? e.Agreed) as HoleObj;
                    var was = before == null ? null : HoleLoops(before);
                    if (was == null || !Geo.SameLoops(was, HoleLoops(h)))
                    {
                        if (!_holesOld.ContainsKey(e)) _holesOld[e] = was;
                        _holesDirty = true;
                    }
                    break;
                }
                case CopperObj c: EnsureBody(e, c, c.Kind, CopperLoops(c), Shown(c), c.Editable ? AreaColor : CopperColor, 0, $"{(c.Editable ? "Copper area" : "Copper")} {c.Layer}{(string.IsNullOrEmpty(c.Net) ? "" : " " + c.Net)}"); break;
                case KeepoutObj k: EnsureBody(e, k, k.Kind, k.Outline.SelectMany(r => new[] { r.Outer }.Concat(r.Holes)), KeepoutZ(k), KeepoutColor, 0.75, $"{(k.KeepIn ? "Keep-in" : "Keepout")}{(string.IsNullOrEmpty(k.KicadName) ? "" : " " + k.KicadName)}"); break;
                case ComponentObj c: EnsureComponent(e, c); break;
            }
            e.Id = o.Id;
            e.Agreed = o.Clone();
            e.Current = o.Clone();
            e.Rejected = false;
            return e;
        }

        void Remove(Entry e)
        {
            if (e.Component != null)
            {
                var comp = ((IAssemblyDoc)_asm).GetComponentByName(e.Component);
                if (comp != null)
                {
                    Activate(_asm);
                    _asm.ClearSelection2(true);
                    comp.Select4(false, null, false);
                    _asm.EditDelete();
                    _asm.ClearSelection2(true);
                    Activate(_part);
                }
            }
            else if ((e.Current ?? e.Agreed) is HoleObj h)
            {
                _holesOld.Remove(e);
                _holesGone.Add((e, HoleLoops(h)));
                _holesDirty = true;
            }
            else if (_geo.Feature(e.FeatureId, e.FeatureName) is IFeature f) _geo.Delete(f);
            State.Entries.Remove(e);
        }

        double Thickness => State.Entries.Select(e => e.Agreed).OfType<BoardObj>().Select(b => b.Thickness).FirstOrDefault(t => t > 0) is var t && t > 0 ? t : 1.6;

        LayerInfo LayerZ(string layer) => State.Entries.Select(e => e.Agreed).OfType<BoardObj>().SelectMany(b => b.Layers).FirstOrDefault(l => l.Name == layer);

        (double, double) CopperZ(CopperObj c)
        {
            if (c.HasBounds && c.Upper > c.Lower) return (c.Lower, c.Upper);
            var l = LayerZ(c.Layer);
            if (l != null && l.Upper > l.Lower) return (l.Lower, l.Upper);
            var T = Thickness;
            return c.Layer == "B.Cu" ? (0, 0.035) : c.Layer == "F.Cu" ? (T - 0.035, T) : (T / 2 - 0.0175, T / 2 + 0.0175);
        }

        /// <summary>
        /// The z range a copper body is drawn over: its layer's, stretched 1 µm (read-only copper) or 2 µm (copper
        /// areas) out of the board, so that faces shared with the board, and an area over its own fill, don't fight
        /// on screen. The IDX z range is kept as sent (the sidecar), and only the sketch is read back.
        /// </summary>
        (double, double) Shown(CopperObj c)
        {
            var (lo, hi) = CopperZ(c);
            var d = c.Editable ? 0.002 : 0.001;
            return c.Layer.StartsWith("B.") ? (lo - d, hi) : (lo, hi + d);
        }

        /// <summary>Keepouts are shown 1 mm away from their surface when unbounded (idx-reference.md §4.5: zero height at a surface).</summary>
        (double, double) KeepoutZ(KeepoutObj k)
        {
            var T = Thickness;
            if (k.Lower.HasValue && k.Upper.HasValue)
            {
                double lo = Math.Min(k.Lower.Value, k.Upper.Value), hi = Math.Max(k.Lower.Value, k.Upper.Value);
                // Padded 10 µm so that a keepout through the board doesn't share its faces on screen
                if (hi - lo > 1e-6) return (lo - 0.01, hi + 0.01);
                return lo >= T - 1e-6 ? (T, T + 1) : lo <= 1e-6 && k.Side == "BOTTOM" ? (-1, 0) : lo <= 1e-6 && k.Side != "TOP" ? (-1, T + 1) : (T, T + 1);
            }
            return k.Side == "TOP" ? (T, T + 1) : k.Side == "BOTTOM" ? (-1, 0) : (-1, T + 1);
        }

        static IEnumerable<Loop> CopperLoops(CopperObj c) =>
            c.Regions.SelectMany(r => new[] { r.Outer }.Concat(r.Holes)).Concat(c.Strokes.Select(Geo.StrokeOutline));

        void EnsureBoard(Entry e, BoardObj b)
        {
            e.Part = BoardPartName;
            var loops = b.Outline.SelectMany(r => new[] { r.Outer }.Concat(r.Holes)).ToList();
            var f = _geo.Feature(e.FeatureId, e.FeatureName);
            if (f != null)
            {
                InPlaceEdit(SwGeometry.SketchFeatureOf(f), "board outline", loops, true);
                var old = e.Agreed as BoardObj;
                if (old != null && Math.Abs(old.Thickness - b.Thickness) > 1e-6)
                    Log.Add($"board thickness changed to {Geo.Fmt(b.Thickness)} mm: SolidWorks keeps {Geo.Fmt(old.Thickness)} until the board is imported again");
                return;
            }
            var sketch = _geo.Sketch("Board outline", loops, true);
            f = _geo.Extrude(sketch, 0, b.Thickness, "Board");
            SwGeometry.Color(f, BoardColor[0], BoardColor[1], BoardColor[2]);
            e.FeatureId = f.GetID();
            e.FeatureName = f.Name;
        }

        void EnsureBody(Entry e, IdxObject o, ObjKind kind, IEnumerable<Loop> loops, (double lo, double hi) z, double[] color, double transparency, string name)
        {
            e.Part = BoardPartName;
            var list = loops.ToList();
            var f = _geo.Feature(e.FeatureId, e.FeatureName);
            if (f != null)
            {
                InPlaceEdit(SwGeometry.SketchFeatureOf(f), o.Label, list, o.Editable);
                if (f.IsSuppressed()) f.SetSuppression2((int)swFeatureSuppressionAction_e.swUnSuppressFeature, (int)swInConfigurationOpts_e.swAllConfiguration, null);
                return;
            }
            var sketch = _geo.Sketch(name + " sketch", list, o.Editable);
            f = _geo.Extrude(sketch, z.lo, z.hi, name);
            SwGeometry.Color(f, color[0], color[1], color[2], transparency);
            e.FeatureId = f.GetID();
            e.FeatureName = f.Name;
        }

        /// <summary>A sketch's loops changed in place (SketchEdit), with what that kept logged.</summary>
        void InPlaceEdit(IFeature sketch, string name, List<Loop> loops, bool join)
        {
            var ed = new SketchEdit(_geo);
            var g = ed.Apply(sketch, name, loops, join);
            Log.AddRange(ed.Log);
            InPlace.Add($"{name}: {g.Kept} of {g.Result.Count} sketch entities kept{(g.Redrawn ? " (redrawn)" : "")}");
        }

        static List<Loop> HoleLoops(HoleObj h) =>
            h.Loops.Select(l => Geo.Transformed(l, h.Placement))
                .Concat(h.Strokes.Select(s => Geo.StrokeOutline(new Stroke { A = h.Placement.Apply(s.A), B = h.Placement.Apply(s.B), Sweep = s.Sweep * (h.Placement.Det < 0 ? -1 : 1), Width = s.Width })))
                .ToList();

        static List<string> Ids(string segments) => string.IsNullOrEmpty(segments) ? null : segments.Split(';').ToList();

        /// <summary>
        /// Every hole in one cut through the board (they are read-only, so one feature is enough). Each hole keeps its
        /// own sketch entities (Entry.Segments): a hole that moves is moved in place, so a mate on its face holds.
        /// </summary>
        void FlushHoles()
        {
            if (!_holesDirty) return;
            Trace("holes");
            _holesDirty = false;
            var holes = State.Entries.Where(e => e.Agreed is HoleObj || e.Current is HoleObj).ToList();
            var feats = _geo.Features();
            var id = holes.Concat(_holesGone.Select(x => x.e)).Select(e => e.FeatureId).FirstOrDefault(i => i != 0 && feats.ContainsKey(i));
            if (id != 0 && holes.Count == 0) _geo.Delete(feats[id]);
            else if (id != 0)
            {
                var groups = new List<SketchEdit.Group>();
                var of = new Dictionary<SketchEdit.Group, Entry>();
                foreach (var kv in _holesOld)
                {
                    var h = (HoleObj)(kv.Key.Current ?? kv.Key.Agreed);
                    var g = new SketchEdit.Group { Name = h.Label, Ids = Ids(kv.Key.Segments), Old = kv.Value, Target = HoleLoops(h) };
                    groups.Add(g);
                    of[g] = kv.Key;
                }
                foreach (var (e, old) in _holesGone)
                    groups.Add(new SketchEdit.Group { Name = (e.Current ?? e.Agreed)?.Label ?? "hole", Ids = Ids(e.Segments), Old = old });
                var ed = new SketchEdit(_geo);
                ed.Apply(SwGeometry.SketchFeatureOf(feats[id]), groups, false, false);
                Log.AddRange(ed.Log);
                foreach (var g in groups.Where(of.ContainsKey)) of[g].Segments = string.Join(";", g.Result);
                var moved = groups.Where(g => g.Target != null && g.Old != null).ToList();
                if (moved.Count > 0)
                    InPlace.Add($"holes: {moved.Sum(g => g.Kept)} of {moved.Sum(g => g.Result.Count)} sketch entities kept over {moved.Count} moved hole(s){(moved.Any(g => g.Redrawn) ? " (some redrawn)" : "")}");
            }
            else if (holes.Count > 0)
            {
                var board = State.Entries.FirstOrDefault(e => e.Agreed is BoardObj);
                var after = board != null && feats.TryGetValue(board.FeatureId, out var bf) ? bf.Name : null;
                var loops = holes.Select(e => HoleLoops((HoleObj)(e.Current ?? e.Agreed))).ToList();
                var ids = new List<List<string>>();
                var f = _geo.CutThrough(_geo.Sketch("Holes sketch", loops.SelectMany(l => l), false, ids), "Holes", after);
                id = f.GetID();
                var k = 0;
                for (var i = 0; i < holes.Count; i++)
                {
                    holes[i].Segments = string.Join(";", ids.Skip(k).Take(loops[i].Count).SelectMany(x => x));
                    k += loops[i].Count;
                }
            }
            foreach (var e in holes) { e.FeatureId = id; e.FeatureName = "Holes"; }
            _holesOld.Clear();
            _holesGone.Clear();
        }

        // ---- Components

        /// <summary>A component's footprint placement as a 4x4 (row-major, mm, column vectors) in the assembly.</summary>
        double[] FootprintMatrix(ComponentObj c)
        {
            var p = c.Placement;
            var bottom = p.Det < 0;
            var z = bottom ? -c.ZOffset : Thickness + c.ZOffset;
            return new[]
            {
                p.Xx, p.Xy, 0, p.Tx,
                p.Yx, p.Yy, 0, p.Ty,
                0, 0, bottom ? -1.0 : 1.0, z,
                0, 0, 0, 1,
            };
        }

        static double[] Mul(double[] a, double[] b)
        {
            var r = new double[16];
            for (var i = 0; i < 4; i++)
                for (var j = 0; j < 4; j++)
                    for (var k = 0; k < 4; k++) r[i * 4 + j] += a[i * 4 + k] * b[k * 4 + j];
            return r;
        }

        /// <summary>The inverse of a rigid 4x4 (rotation and translation).</summary>
        static double[] InvRigid(double[] m)
        {
            var r = new double[16];
            for (var i = 0; i < 3; i++)
                for (var j = 0; j < 3; j++) r[i * 4 + j] = m[j * 4 + i];
            for (var i = 0; i < 3; i++) r[i * 4 + 3] = -(r[i * 4] * m[3] + r[i * 4 + 1] * m[7] + r[i * 4 + 2] * m[11]);
            r[15] = 1;
            return r;
        }

        /// <summary>A 4x4 (mm, column vectors) as SolidWorks' transform: rows are the images of the axes, then the origin in metres.</summary>
        MathTransform ToSw(double[] m) => (MathTransform)_math.CreateTransform(new[]
        {
            m[0], m[4], m[8],
            m[1], m[5], m[9],
            m[2], m[6], m[10],
            m[3] / 1000, m[7] / 1000, m[11] / 1000,
            1, 0, 0, 0,
        });

        static double[] FromSw(MathTransform t)
        {
            var d = (double[])t.ArrayData;
            return new[]
            {
                d[0], d[3], d[6], d[9] * 1000,
                d[1], d[4], d[7], d[10] * 1000,
                d[2], d[5], d[8], d[11] * 1000,
                0, 0, 0, 1,
            };
        }

        string FindModelPart(ComponentObj c)
        {
            var id = c.Model?.Identifier;
            if (string.IsNullOrEmpty(id)) return null;
            var stem = Path.GetFileNameWithoutExtension(id);
            return ModelFolders.Select(f => Path.Combine(f, stem + ".SLDPRT")).FirstOrDefault(File.Exists);
        }

        string PackagePart(ComponentObj c)
        {
            var key = (c.PackageId?.ToString() ?? c.PackageName) + "|" + Geo.Fmt(c.Height) + "|" + string.Join(";", c.Outline.Select(r => string.Join(",", Geo.Flatten(r.Outer).Select(p => p.ToString()))));
            if (_packages.TryGetValue(key, out var path) && File.Exists(path)) return path;
            var safe = new string((c.PackageName ?? "package").Select(ch => char.IsLetterOrDigit(ch) || ch == '-' || ch == '_' || ch == '.' ? ch : '_').ToArray());
            var n = 1;
            do path = Path.Combine(Folder, $"{Path.GetFileNameWithoutExtension(AssemblyPath)}-{safe}-{n++}.SLDPRT"); while (File.Exists(path));
            var doc = NewDoc(swUserPreferenceStringValue_e.swDefaultTemplatePart);
            // A new document isn't active when documents are hidden, and an untitled one can't be activated by name
            SaveAs(doc, path);
            Activate(doc);
            var geo = new SwGeometry(doc);
            var outline = c.Outline.Count > 0 ? c.Outline : new List<Region> { new Region { Outer = Loop.Of(new[] { new Seg(new Pt(-0.5, -0.5), new Pt(0.5, -0.5)), new Seg(new Pt(0.5, -0.5), new Pt(0.5, 0.5)), new Seg(new Pt(0.5, 0.5), new Pt(-0.5, 0.5)), new Seg(new Pt(-0.5, 0.5), new Pt(-0.5, -0.5)) }) } };
            var f = geo.Extrude(geo.Sketch("Package outline", outline.SelectMany(r => new[] { r.Outer }.Concat(r.Holes)), false), 0, c.Height, "Package");
            SwGeometry.Color(f, PackageColor[0], PackageColor[1], PackageColor[2]);
            int err = 0, warn = 0;
            doc.Save3((int)swSaveAsOptions_e.swSaveAsOptions_Silent, ref err, ref warn);
            _opened.Add(doc);
            _packages[key] = path;
            Activate(_part);
            return path;
        }

        void EnsureComponent(Entry e, ComponentObj c)
        {
            var comp = ComponentOf(e);
            var old = e.Agreed as ComponentObj;
            var samePackage = old != null && old.PackageId?.SameState(c.PackageId) != false && Math.Abs(old.Height - c.Height) < 1e-9 && old.Model?.Identifier == c.Model?.Identifier;
            if (comp != null && !samePackage)
            {
                // Another part in the same component (its name, and the mates on it, kept where its faces allow)
                var before = comp.Transform2;
                var path = PartFor(e, c);
                Trace($"replace component {e.Component} with {path}");
                Activate(_asm);
                _asm.ClearSelection2(true);
                comp.Select4(false, null, false);
                var ok = ((IAssemblyDoc)_asm).ReplaceComponents2(path, "", false, (int)swReplaceComponentsConfiguration_e.swReplaceComponentsConfiguration_MatchName, true);
                _asm.ClearSelection2(true);
                Activate(_part);
                var at = MatrixFor(e, c);
                comp = !ok ? null : ComponentOf(e) ?? ((object[])((IAssemblyDoc)_asm).GetComponents(true) ?? new object[0]).Cast<Component2>()
                    .FirstOrDefault(x => string.Equals(x.GetPathName(), path, StringComparison.OrdinalIgnoreCase) && SameMatrix(FromSw(x.Transform2), FromSw((MathTransform)before)));
                if (comp != null) e.Component = comp.Name2;
                if (comp == null) throw new InvalidOperationException($"SolidWorks couldn't swap {c.Ref}'s part for {Path.GetFileName(path)}");
                Log.Add($"{c.Ref}: its package changed, so its part is now {Path.GetFileName(path)}: check the mates on it");
            }
            if (comp == null)
            {
                var path = PartFor(e, c);
                Trace($"add component {path}");
                comp = AddComponent(path, MatrixFor(e, c)) ?? throw new InvalidOperationException($"couldn't place {c.Ref}");
                try { comp.Name2 = c.Ref; } catch (Exception) { /* names follow file names in this SolidWorks: keep its own */ }
                e.Component = comp.Name2;
                comp.Transform2 = ToSw(MatrixFor(e, c));
                Activate(_part);
                return;
            }
            Move(e, comp, c);
        }

        /// <summary>The part a component shows: the SolidWorks part named like its 3D model, else one made for its package.</summary>
        string PartFor(Entry e, ComponentObj c)
        {
            var model = FindModelPart(c);
            if (model == null)
            {
                e.ModelPart = null;
                e.ModelMatrix = null;
                return PackagePart(c);
            }
            e.ModelPart = model;
            e.ModelMatrix = c.Model.Matrix;
            int err = 0, warn = 0;
            var doc = _sw.OpenDoc6(model, (int)swDocumentTypes_e.swDocPART, (int)swOpenDocOptions_e.swOpenDocOptions_Silent | (int)swOpenDocOptions_e.swOpenDocOptions_ReadOnly, "", ref err, ref warn);
            if (doc == null) throw new InvalidOperationException($"couldn't open the model {model}: error {err}");
            return model;
        }

        double[] MatrixFor(Entry e, ComponentObj c)
        {
            var m = FootprintMatrix(c);
            return e.ModelMatrix != null ? Mul(m, e.ModelMatrix) : m;
        }

        static bool SameMatrix(double[] a, double[] b) =>
            Enumerable.Range(0, 12).All(i => Math.Abs(a[i] - b[i]) < (i % 4 == 3 ? 1e-4 : 1e-7));

        /// <summary>
        /// A component to its new place by its transform (it stays the same component, so mates on it hold). One that
        /// mates hold in place doesn't move: the change is refused, with the mates named. SolidWorks moves a component
        /// whatever its mates when told to (a Lock mate re-solves around the new place), so "held" is read from the
        /// mates first: fully defined or fixed is held; an under-defined one is moved, solved, and put back if the
        /// mates didn't let it land where it was sent.
        /// </summary>
        void Move(Entry e, Component2 comp, ComponentObj c)
        {
            var m = MatrixFor(e, c);
            if (SameMatrix(FromSw(comp.Transform2), m)) return;
            var label = c.Ref ?? c.Name ?? e.Component;
            if (comp.IsFixed()) throw new Refused($"{label} is fixed in SolidWorks");
            var mates = MatesOf(comp);
            if (mates.Count == 0)
            {
                comp.Transform2 = ToSw(m);
                return;
            }
            var held = $"{label} is held in place by mates in SolidWorks ({string.Join(", ", mates)})";
            var status = comp.GetConstrainedStatus();
            if (status == (int)swConstrainedStatus_e.swUnknownConstraint)
            {
                // Not solved yet in this session (an assembly just opened): solve, then ask again
                Activate(_asm);
                _asm.ForceRebuild3(true);
                Activate(_part);
                status = comp.GetConstrainedStatus();
            }
            Trace($"{label}: mates {string.Join(", ", mates)}, constrained status {status}");
            if (status != (int)swConstrainedStatus_e.swUnderConstrained) throw new Refused(held);
            var before = comp.Transform2;
            Activate(_asm);
            try
            {
                comp.Transform2 = ToSw(m);
                _asm.ForceRebuild3(true);
                if (SameMatrix(FromSw(comp.Transform2), m) && !MateErrors(mates)) return;
                comp.Transform2 = before;
                _asm.ForceRebuild3(true);
                throw new Refused(held);
            }
            finally { Activate(_part); }
        }

        /// <summary>The unsuppressed mates on a component, by name.</summary>
        List<string> MatesOf(Component2 comp)
        {
            if (_mates == null)
            {
                _mates = new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase);
                foreach (var (f, mate) in Mates())
                {
                    if (f.IsSuppressed()) continue;
                    for (var i = 0; i < mate.GetMateEntityCount(); i++)
                    {
                        var name = mate.MateEntity(i).ReferenceComponent?.Name2;
                        if (name == null) continue;
                        if (!_mates.TryGetValue(name, out var list)) _mates[name] = list = new List<string>();
                        if (!list.Contains(f.Name)) list.Add(f.Name);
                    }
                }
            }
            return _mates.TryGetValue(comp.Name2, out var l) ? l : new List<string>();
        }

        IEnumerable<(IFeature f, IMate2 mate)> Mates()
        {
            for (var g = (IFeature)_asm.FirstFeature(); g != null; g = (IFeature)g.GetNextFeature())
            {
                if (g.GetTypeName2() != "MateGroup") continue;
                for (var f = (IFeature)g.GetFirstSubFeature(); f != null; f = (IFeature)f.GetNextSubFeature())
                    if (f.GetSpecificFeature2() is IMate2 mate) yield return (f, mate);
            }
        }

        bool MateErrors(List<string> names) =>
            Mates().Any(x => names.Contains(x.f.Name) && x.f.GetErrorCode2(out _) != 0);

        /// <summary>A component by its name in the assembly.</summary>
        Component2 ComponentOf(Entry e) => e.Component != null ? ((IAssemblyDoc)_asm).GetComponentByName(e.Component) : null;

        /// <summary>A part placed in the assembly (AddComponents3: works on an assembly that isn't the active document).</summary>
        Component2 AddComponent(string path, double[] m)
        {
            var r = ((IAssemblyDoc)_asm).AddComponents3(new[] { path }, new object[] { ToSw(m) }, new[] { "" }) as object[];
            return r != null && r.Length > 0 ? r[0] as Component2 : null;
        }

        /// <summary>A component's footprint placement as SolidWorks has it now: IDX's d2 matrix (det -1 when upside down).</summary>
        public Affine PlacementOf(Entry e)
        {
            var comp = ((IAssemblyDoc)_asm).GetComponentByName(e.Component);
            if (comp == null) return null;
            var m = FromSw(comp.Transform2);
            if (e.ModelMatrix != null) m = Mul(m, InvRigid(e.ModelMatrix));
            // Projected onto the board: the angle of the local X axis; upside down when the local Z axis points down
            var angle = Math.Atan2(m[4], m[0]) * 180 / Math.PI;
            return Affine.Placement(Geo.Normalize180(angle), m[10] < 0, Math.Round(m[3], 6), Math.Round(m[7], 6));
        }

        /// <summary>Where SolidWorks has a component's part: its 4x4 in the assembly (row-major, mm, column vectors).</summary>
        public double[] ComponentMatrix(Entry e)
        {
            var comp = ((IAssemblyDoc)_asm).GetComponentByName(e.Component);
            return comp == null ? null : FromSw(comp.Transform2);
        }

        public void SetPlacement(Entry e, Affine p)
        {
            var c = (ComponentObj)(e.Current ?? e.Agreed).Clone();
            c.Placement = p;
            var comp = ((IAssemblyDoc)_asm).GetComponentByName(e.Component);
            var m = FootprintMatrix(c);
            if (e.ModelMatrix != null) m = Mul(m, e.ModelMatrix);
            comp.Transform2 = ToSw(m);
        }

        // ---- Outgoing: what SolidWorks changed since the last agreed state

        /// <summary>Read an editable object as SolidWorks has it now (null: its feature or component is gone).</summary>
        IdxObject ReadNow(Entry e, Dictionary<int, IFeature> feats, List<string> warnings)
        {
            var o = (e.Current ?? e.Agreed).Clone();
            switch (o)
            {
                case ComponentObj c:
                {
                    var p = PlacementOf(e);
                    if (p == null) return null;
                    c.Placement = p;
                    c.BottomByName = false;
                    return c;
                }
                case BoardObj b:
                {
                    if (!feats.TryGetValue(e.FeatureId, out var f)) return null;
                    b.Outline = Geo.RegionsByNesting(SwGeometry.Loops(SwGeometry.SketchOf(f), warnings));
                    return b;
                }
                case CopperObj c:
                {
                    if (!feats.TryGetValue(e.FeatureId, out var f) || f.IsSuppressed()) return null;
                    c.Regions = Geo.RegionsByNesting(SwGeometry.Loops(SwGeometry.SketchOf(f), warnings));
                    return c;
                }
                case KeepoutObj k:
                {
                    if (!feats.TryGetValue(e.FeatureId, out var f) || f.IsSuppressed()) return null;
                    k.Outline = Geo.RegionsByNesting(SwGeometry.Loops(SwGeometry.SketchOf(f), warnings));
                    return k;
                }
            }
            return o;
        }

        static bool Same(IdxObject a, IdxObject b)
        {
            switch (a)
            {
                case ComponentObj c: return b is ComponentObj d && c.Placement.Same(d.Placement);
                case BoardObj x1: return b is BoardObj y1 && Geo.SameRegions(x1.Outline, y1.Outline);
                case CopperObj x2: return b is CopperObj y2 && x2.Layer == y2.Layer && (x2.Net ?? "") == (y2.Net ?? "") && Geo.SameRegions(x2.Regions, y2.Regions);
                case KeepoutObj x3: return b is KeepoutObj y3 && Geo.SameRegions(x3.Outline, y3.Outline);
            }
            return true;
        }

        /// <summary>SolidWorks' changes against the agreed states: one edit per object, new states at the next sequence.</summary>
        public List<IdxWriter.Edit> Changes(List<string> warnings = null)
        {
            var feats = _geo.Features();
            var edits = new List<IdxWriter.Edit>();
            foreach (var e in State.Entries)
            {
                var base_ = e.Agreed;
                if (e.Rejected) continue;
                if (base_ != null && !base_.Editable) continue;
                if (base_ is HoleObj) continue;
                var now = ReadNow(e, feats, warnings);
                // Already proposed, and still waiting for the board's answer: not again
                var waiting = Waiting(e);
                if (waiting != null && (waiting.Now == null ? now == null : now != null && Same(now, waiting.Now))) continue;
                if (base_ == null)
                {
                    if (now != null) edits.Add(new IdxWriter.Edit { Now = now });
                    continue;
                }
                if (now == null)
                {
                    edits.Add(new IdxWriter.Edit { Before = base_ });
                    continue;
                }
                if (Same(now, base_)) continue;
                now.Id = base_.Id.WithSequence(NextSequence(e));
                edits.Add(new IdxWriter.Edit { Now = now, Before = base_ });
            }
            return edits;
        }

        /// <summary>The next unused sequence of an object: after the agreed one and any still proposed.</summary>
        int NextSequence(Entry e)
        {
            var s = e.Agreed?.Id.Seq ?? -1;
            foreach (var p in State.Pending)
                foreach (var c in p.Changes)
                    if (c.NewItem.Object == e.Id.Object) s = Math.Max(s, c.NewItem.Seq);
            return s + 1;
        }

        /// <summary>A proposal of SolidWorks' changes (null when there are none), recorded as waiting for its answer.</summary>
        public string Propose(string by, string comment, out string id, List<string> warnings = null)
        {
            id = null;
            var edits = Changes(warnings);
            return edits.Count == 0 ? null : Propose(edits, by, comment, out id);
        }

        /// <summary>
        /// SolidWorks' changes as one or two proposals: the copper areas and keepouts the add-in made, on their own (the
        /// board takes a proposal of only those at once), and everything else (a person reviews it). Each recorded as
        /// waiting for its answer.
        /// </summary>
        public List<(string text, string id, int changes)> ProposeSplit(string by, string comment, List<string> warnings = null)
        {
            var edits = Changes(warnings);
            var r = new List<(string, string, int)>();
            foreach (var set in new[] { edits.Where(x => !Owned(x)).ToList(), edits.Where(Owned).ToList() })
                if (set.Count > 0) r.Add((Propose(set, by, comment, out var id), id, set.Count));
            return r;
        }

        /// <summary>A change to a copper area or keepout drawn in SolidWorks (its identifier is the add-in's), or a new one.</summary>
        static bool Owned(IdxWriter.Edit ed) =>
            (ed.Now ?? ed.Before) is IdxObject o && (o is CopperObj || o is KeepoutObj) && (ed.Before == null || ed.Before.Id?.Scope == IdxWriter.AddInScope);

        /// <summary>The newest state of @e proposed and not answered yet.</summary>
        PendingChange Waiting(Entry e) =>
            e.Id == null ? null : State.Pending.SelectMany(p => p.Changes).LastOrDefault(c => c.NewItem.Object == e.Id.Object);

        string Propose(List<IdxWriter.Edit> edits, string by, string comment, out string id)
        {
            // Ids are times to the millisecond (Iso), each later than the last: compare at that precision, or two
            // proposals made in the same millisecond (a split send) get one id
            var t = DateTime.UtcNow;
            var now = new DateTime(t.Ticks - t.Ticks % TimeSpan.TicksPerMillisecond, DateTimeKind.Utc);
            var last = State.Pending.Select(p => p.Id).Where(p => p != null).Select(p => DateTime.Parse(p, null, System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal)).DefaultIfEmpty(DateTime.MinValue).Max();
            if (now <= last) now = last.AddMilliseconds(1);
            id = IdxWriter.Iso(now);
            var text = IdxWriter.Proposal(edits, by, State.Created, id, comment);
            var pending = new Pending { Id = id };
            foreach (var ed in edits)
                pending.Changes.Add(new PendingChange
                {
                    NewItem = ed.Now?.Id ?? ed.Before.Id.WithSequence(ed.Before.Id.Seq + 1),
                    Now = ed.Now?.Clone(),
                    Before = ed.Before?.Clone(),
                });
            State.Pending.Add(pending);
            return text;
        }

        /// <summary>
        /// SharedCopper's answer to one of our proposals: accepted states become agreed; a rejected change is undone in
        /// SolidWorks (idx-reference.md §9.3 MUST 5), and a rejected new object's feature is suppressed and left out of
        /// later proposals. Returns how many changes were accepted and rejected.
        /// </summary>
        public (int accepted, int rejected) TakeAnswer(IdxMessage answer)
        {
            using (Quiet()) return TakeAnswerCore(answer);
        }

        (int accepted, int rejected) TakeAnswerCore(IdxMessage answer)
        {
            string Norm(string s) => DateTime.TryParse(s, null, System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal, out var t) ? IdxWriter.Iso(t) : s;
            var p = State.Pending.FirstOrDefault(x => Norm(x.Id) == Norm(answer.Modified ?? answer.Created));
            if (p == null) throw new InvalidOperationException($"no proposal of ours is waiting for an answer dated {answer.Modified}");
            int yes = 0, no = 0;
            Activate(_part);
            foreach (var tr in answer.Transactions)
            {
                // A transaction is answered whole (idx-reference.md §5.3)
                var values = tr.Changes.Select(c => answer.Accepts.TryGetValue(IdxMessage.StateKey(c.NewItem), out var v) ? v : null).ToList();
                var ok = values.Count > 0 && values.All(v => v == true);
                foreach (var c in tr.Changes)
                {
                    var pc = p.Changes.FirstOrDefault(x => x.NewItem.SameState(c.NewItem));
                    if (pc == null) continue;
                    var e = State.Find(pc.NewItem);
                    if (ok)
                    {
                        yes++;
                        if (pc.Now == null) { if (e != null) State.Entries.Remove(e); continue; }
                        if (e == null) continue;
                        e.Id = pc.NewItem;
                        e.Agreed = pc.Now.Clone();
                        e.Current = pc.Now.Clone();
                        continue;
                    }
                    no++;
                    if (e == null && pc.Before != null) e = State.Find(pc.Before.Id);
                    if (pc.Before == null)
                    {
                        // Our new object, refused: suppressed, kept for the person to delete or change
                        if (e != null && _geo.Feature(e.FeatureId, e.FeatureName) is IFeature f)
                            f.SetSuppression2((int)swFeatureSuppressionAction_e.swSuppressFeature, (int)swInConfigurationOpts_e.swAllConfiguration, null);
                        if (e != null) e.Rejected = true;
                        Log.Add($"{pc.Now?.Label}: refused by the board{(tr.Description != null ? $" ({tr.Description})" : "")}; its feature is suppressed");
                        continue;
                    }
                    // Undo in SolidWorks: back to the agreed state (re-created if we deleted it)
                    if (e == null)
                    {
                        e = new Entry();
                        State.Entries.Add(e);
                    }
                    Ensure(pc.Before);
                    Log.Add($"{pc.Before.Label}: refused by the board{(tr.Description != null ? $" ({tr.Description})" : "")}; put back");
                }
            }
            FlushHoles();
            State.Pending.Remove(p);
            Rebuild();
            return (yes, no);
        }

        // ---- What a person does in SolidWorks (also the tests' edits)

        /// <summary>A new copper area drawn in SolidWorks (plans/mcad-sync.md: "copper shapes defined in SolidWorks"),
        /// proposed to the board with the add-in's own identifier.</summary>
        public Entry AddCopperArea(string layer, string net, Region region)
        {
            Activate(_part);
            var c = new CopperObj
            {
                Id = new IdxId(IdxWriter.AddInScope, "copper:" + Guid.NewGuid().ToString("N").Substring(0, 12)),
                Layer = layer, Net = net, IsEditable = true, GeometryType = "COPPER_AREA",
                Regions = new List<Region> { region },
            };
            var z = CopperZ(c);
            c.Lower = z.Item1;
            c.Upper = z.Item2;
            c.HasBounds = true;
            c.InstanceName = c.Id.Number;
            var e = new Entry { Id = c.Id, Current = c };
            EnsureBody(e, c, ObjKind.Copper, new[] { region.Outer }.Concat(region.Holes), Shown(c), AreaColor, 0, $"Copper area {layer}{(string.IsNullOrEmpty(net) ? "" : " " + net)}");
            State.Entries.Add(e);
            Rebuild();
            return e;
        }

        public Entry EntryOf(string key) => State.FindKey(key) ?? State.Entries.FirstOrDefault(e => (e.Current ?? e.Agreed) is ComponentObj c && c.Ref == key);

        /// <summary>Redraw an object's outline in SolidWorks (an edit, as a person would make it).</summary>
        public void Redraw(Entry e, IEnumerable<Region> regions)
        {
            Activate(_part);
            var f = _geo.Feature(e.FeatureId, e.FeatureName) ?? throw new KeyNotFoundException($"{e.FeatureName} is gone");
            _geo.Redraw(SwGeometry.SketchFeatureOf(f), regions.SelectMany(r => new[] { r.Outer }.Concat(r.Holes)), true);
            Rebuild();
        }

        /// <summary>Move every sketch point of an object's outline at @from to @to (a person dragging a corner).</summary>
        public int DragCorner(Entry e, Pt from, Pt to)
        {
            Activate(_part);
            var sk = SwGeometry.SketchFeatureOf(_geo.Feature(e.FeatureId, e.FeatureName) ?? throw new KeyNotFoundException($"{e.FeatureName} is gone"));
            _part.ClearSelection2(true);
            sk.Select2(false, 0);
            _part.EditSketch();
            var sketch = (ISketch)sk.GetSpecificFeature2();
            var m = (double[])((MathTransform)sketch.ModelToSketchTransform).ArrayData;
            double[] ToSketch(Pt p) => new[] { (p.X / 1000) * m[0] + (p.Y / 1000) * m[3] + m[9], (p.X / 1000) * m[1] + (p.Y / 1000) * m[4] + m[10] };
            var a = ToSketch(from);
            var b = ToSketch(to);
            var moved = 0;
            foreach (ISketchPoint p in (object[])sketch.GetSketchPoints2() ?? new object[0])
                if (Math.Abs(p.X - a[0]) < 1e-7 && Math.Abs(p.Y - a[1]) < 1e-7)
                {
                    p.SetCoords(b[0], b[1], p.Z);
                    moved++;
                }
            _part.SketchManager.InsertSketch(true);
            Rebuild();
            return moved;
        }

        public void Delete(Entry e)
        {
            Activate(_part);
            if (e.Component != null)
            {
                Activate(_asm);
                var comp = ((IAssemblyDoc)_asm).GetComponentByName(e.Component);
                _asm.ClearSelection2(true);
                comp.Select4(false, null, false);
                _asm.EditDelete();
            }
            else _geo.Delete(_geo.Feature(e.FeatureId, e.FeatureName) ?? throw new KeyNotFoundException($"{e.FeatureName} is gone"));
            Rebuild();
        }

        /// <summary>What SolidWorks shows, by kind, for a report.</summary>
        public string Summary()
        {
            var feats = _geo.Features();
            var objs = State.Entries.Select(e => e.Agreed ?? e.Current).ToList();
            var copper = objs.OfType<CopperObj>().ToList();
            var lines = new List<string>
            {
                $"board: {objs.OfType<BoardObj>().Count()} ({string.Join(", ", objs.OfType<BoardObj>().Select(b => $"{b.Outline.Count} region(s), {b.Outline.Sum(r => r.Holes.Count)} cutout(s), {Geo.Fmt(b.Thickness)} mm, {b.Layers.Count} layers"))})",
                $"components: {objs.OfType<ComponentObj>().Count()} ({string.Join(", ", State.Entries.Where(e => e.Component != null).Select(e => $"{((ComponentObj)(e.Agreed ?? e.Current)).Ref}{(((ComponentObj)(e.Agreed ?? e.Current)).Bottom ? " bottom" : "")}{(e.ModelPart != null ? " [model part]" : "")}"))})",
                $"holes: {objs.OfType<HoleObj>().Count()} in one cut",
                $"copper areas (editable): {string.Join(", ", copper.Where(c => c.Editable).Select(c => $"{c.Layer} {c.Net}"))}",
                $"read-only copper: {string.Join(", ", copper.Where(c => !c.Editable).Select(c => c.Label))}",
                $"keepouts: {string.Join(", ", objs.OfType<KeepoutObj>().Select(k => $"{k.Label} [{string.Join("+", k.Purposes)}] {k.Layers}"))}",
            };
            return string.Join("\n", lines);
        }
    }

    /// <summary>A change SolidWorks answers "no" to, for this reason (sent as the answer's comment).</summary>
    public sealed class Refused : Exception
    {
        public Refused(string why) : base(why) { }
    }
}
