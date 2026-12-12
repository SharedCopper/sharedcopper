// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The SOLIDWORKS backend (plans/mcad-sync.md, step 4): a board as an assembly. Next to <name>.SLDASM:
//   PCB.SLDPRT              the board: one Top Plane sketch ("Board outline": the outline, its cutouts and the
//                           drilled holes) extruded to the board's thickness ("Board")
//   Packages/<name>.SLDPRT  one part per package: its outline extruded to its height, in footprint coordinates
// The board component is fixed at the origin; each component is a package part placed by its transform, with no
// mates of ours, so the user's own mates and moves are what we read back. Bindings (SyncState.Bindings) name each
// object's SOLIDWORKS side: "component:<persistent reference>" for the board and components, "none" for a component
// with nothing to show, and "package:<number>" keys hold each package part's path.

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using SharedCopper.Mcad;
using SharedCopper.Mcad.Idx;
using SharedCopper.Mcad.Sync;
using SolidWorks.Interop.sldworks;
using SolidWorks.Interop.swconst;
using Loop = SharedCopper.Mcad.Loop;

namespace SharedCopper.SolidWorks;

public sealed class SwBoard(ISldWorks sw, string assemblyPath) : ICadBoard
{
    public const string BoardPart = "PCB.SLDPRT";
    public const string OutlineSketch = "Board outline";
    public const string BoardFeature = "Board";
    private const string None = "none";
    private const string ComponentRef = "component:";
    private const string PackageKey = "package:";

    /// <summary>Lowest component a package gets when its height is unknown (mm).</summary>
    public const double MinHeight = 0.1;

    public string AssemblyPath { get; } = Path.GetFullPath(assemblyPath);
    private string Folder => Path.GetDirectoryName(AssemblyPath)!;
    private string BoardPath => Path.Combine(Folder, BoardPart);

    private IModelDoc2 Assembly() => SwModel.Activate(sw, SwModel.Open(sw, AssemblyPath));

    // ---- building ----

    public void Build(Design design, IDictionary<string, string> bindings)
    {
        if (File.Exists(AssemblyPath)) throw new SwException($"{AssemblyPath} exists: a baseline goes into a new assembly");
        var board = design.Board ?? throw new SwException("the baseline has no board");
        BuildBoardPart(design, board);
        var asm = SwModel.New(sw, swDocumentTypes_e.swDocASSEMBLY);
        SwModel.SaveAs(asm, AssemblyPath);
        var boardComp = Insert(asm, BoardPath, Rigid.Identity);
        asm.ClearSelection2(true);
        boardComp.Select4(false, null, false);
        ((IAssemblyDoc)asm).FixComponent();
        asm.ClearSelection2(true);
        bindings[board.External] = ComponentRef + PersistRef(asm, boardComp);
        foreach (var c in design.All<ComponentObject>().OrderBy(c => c.Ref, StringComparer.Ordinal)) Show(asm, design, c, bindings, Rigid.Identity);
        asm.EditRebuild3();
        SwModel.Save(asm);
    }

    private void BuildBoardPart(Design design, BoardObject board)
    {
        var doc = SwModel.New(sw, swDocumentTypes_e.swDocPART);
        var sketch = SwModel.Sketch(doc, OutlineSketch, BoardLoops(design, board));
        SwModel.Extrude(doc, sketch, board.Thickness, BoardFeature);
        SwModel.SaveAs(doc, BoardPath);
    }

    /// <summary>What the board sketch draws: each outline region and its cutouts, and the drilled holes that aren't
    /// vias (thousands of via holes would only weigh the model down).</summary>
    private static IEnumerable<Loop> BoardLoops(Design design, BoardObject board) =>
        board.Outline.SelectMany(r => new[] { r.Outer }.Concat(r.Holes)).Concat(DrilledHoles(design));

    private static IEnumerable<Loop> DrilledHoles(Design design) => design.All<HoleObject>().Where(h => !h.Via).Select(h => h.Outline());

    /// <summary>A package's part: made the first time a component needs it.</summary>
    private string? PackagePart(PackageShape p, IDictionary<string, string> bindings)
    {
        if (bindings.TryGetValue(PackageKey + p.Number, out var known) && File.Exists(Path.Combine(Folder, known))) return Path.Combine(Folder, known);
        if (p.Outline.Count == 0) return null;
        string name = Safe(string.IsNullOrEmpty(p.Name) ? p.Number : p.Name);
        string rel = Path.Combine("Packages", name + ".SLDPRT");
        for (int i = 2; bindings.Values.Contains(rel, StringComparer.OrdinalIgnoreCase) || File.Exists(Path.Combine(Folder, rel)); i++)
            rel = Path.Combine("Packages", $"{name} ({i}).SLDPRT");
        var doc = SwModel.New(sw, swDocumentTypes_e.swDocPART);
        var sketch = SwModel.Sketch(doc, "Package outline", p.Outline.SelectMany(r => new[] { r.Outer }.Concat(r.Holes)));
        SwModel.Extrude(doc, sketch, Math.Max(p.Height, MinHeight), "Package");
        SwModel.SaveAs(doc, Path.Combine(Folder, rel));
        bindings[PackageKey + p.Number] = rel;
        return Path.Combine(Folder, rel);
    }

    private static string Safe(string name)
    {
        var bad = Path.GetInvalidFileNameChars();
        return new string(name.Select(ch => bad.Contains(ch) ? '_' : ch).ToArray()).Trim();
    }

    /// <summary>Put component @p c in the assembly, placed relative to the board component's @p boardT.</summary>
    private void Show(IModelDoc2 asm, Design design, ComponentObject c, IDictionary<string, string> bindings, Rigid boardT)
    {
        var part = PackagePart(c.Package, bindings);
        if (part == null)
        {
            bindings[c.External] = None;
            return;
        }
        var comp = Insert(asm, part, boardT.Compose(SwFrame.Placement(c.Placement, design.Thickness)));
        bindings[c.External] = ComponentRef + PersistRef(asm, comp);
    }

    private IComponent2 Insert(IModelDoc2 asm, string path, Rigid t)
    {
        SwModel.Open(sw, path);
        var comp = ((IAssemblyDoc)asm).AddComponent5(path, (int)swAddComponentConfigOptions_e.swAddComponentConfigOptions_CurrentSelectedConfig, "", false, "", 0, 0, 0)
            ?? throw new SwException($"can't insert {path}");
        Place(comp, t);
        return comp;
    }

    private void Place(IComponent2 comp, Rigid t)
    {
        var mu = (IMathUtility)sw.GetMathUtility();
        comp.Transform2 = (MathTransform)mu.CreateTransform(SwFrame.ArrayData(t));
    }

    private static string PersistRef(IModelDoc2 asm, object o) =>
        Convert.ToBase64String(asm.Extension.GetPersistReference3(o) as byte[] ?? throw new SwException("no persistent reference"));

    private static IComponent2? Find(IModelDoc2 asm, string? binding)
    {
        if (binding == null || !binding.StartsWith(ComponentRef, StringComparison.Ordinal)) return null;
        int err = 0;
        return asm.Extension.GetObjectByPersistReference3(Convert.FromBase64String(binding.Substring(ComponentRef.Length)), out err) as IComponent2;
    }

    private static Rigid TransformOf(IComponent2 comp) => SwFrame.FromArrayData((double[])comp.Transform2.ArrayData);

    private Rigid BoardTransform(IModelDoc2 asm, Design design, IDictionary<string, string> bindings) =>
        design.Board != null && Find(asm, bindings.TryGetValue(design.Board.External, out var b) ? b : null) is { } comp ? TransformOf(comp) : throw new SwException("the board component is gone");

    // ---- reading ----

    public CadReading Read(Design design, IDictionary<string, string> bindings)
    {
        var reading = new CadReading();
        var asm = Assembly();
        var board = design.Board ?? throw new SwException("the design has no board");
        var boardComp = Find(asm, bindings.TryGetValue(board.External, out var bb) ? bb : null);
        if (boardComp == null)
        {
            reading.Missing.Add(board.External);
            return reading;
        }
        var boardT = TransformOf(boardComp);
        reading.Objects[board.External] = ReadBoard(design, board, (IPartDoc)SwModel.Open(sw, BoardPath), reading.Problems);
        var toBoard = boardT.Inverse();
        foreach (var c in design.All<ComponentObject>())
        {
            if (!bindings.TryGetValue(c.External, out var binding) || binding == None) continue;
            var comp = Find(asm, binding);
            if (comp == null)
            {
                reading.Missing.Add(c.External);
                continue;
            }
            var (placement, z, tilt) = SwFrame.PlacementOf(toBoard.Compose(TransformOf(comp)));
            double expectZ = placement.Det < 0 ? 0 : design.Thickness;
            if (tilt > 1e-3) reading.Problems.Add($"{c.Ref} is tilted {Geo.Fmt(tilt, 3)}° off the board: components lie flat on a face");
            else if (Math.Abs(z - expectZ) > 1e-3) reading.Problems.Add($"{c.Ref} is {Geo.Fmt(z - expectZ, 3)} mm off the board's {(placement.Det < 0 ? "bottom" : "top")} face");
            else reading.Objects[c.External] = c with { Placement = placement };
        }
        return reading;
    }

    private static BoardObject ReadBoard(Design design, BoardObject board, IPartDoc part, List<string> problems)
    {
        var (regions, lower, upper) = SwModel.TopFaces(part);
        if (Math.Abs(lower) > 1e-3) problems.Add($"the board's bottom face is at z = {Geo.Fmt(lower, 3)} mm: it stays on the Top Plane");
        var drilled = DrilledHoles(design).ToList();
        var outline = regions.Select(r => r with { Holes = r.Holes.Where(h => !drilled.Any(d => d.SameAs(h))).ToList() }).ToList();
        return board with { Thickness = Math.Round((upper - lower) * 1e6) / 1e6, Outline = outline };
    }

    // ---- showing SharedCopper's changes ----

    public void Update(Design design, IReadOnlyList<IncomingChange> changes, IDictionary<string, string> bindings)
    {
        var asm = Assembly();
        bool board = false;
        foreach (var ch in changes)
        {
            if (ch.Removed || ch.Now == null)
            {
                if (ch.Removed) Remove(asm, ch.Target, bindings);
                continue;
            }
            if (ch.Target != ch.Now.External && bindings.TryGetValue(ch.Target, out var was))
            {
                bindings.Remove(ch.Target);
                bindings[ch.Now.External] = was;
            }
            board |= ShowChange(asm, design, ch.Now, bindings);
        }
        Finish(asm, design, board);
    }

    public void Revert(Design design, IReadOnlyCollection<string> externals, IDictionary<string, string> bindings)
    {
        var asm = Assembly();
        bool board = false;
        foreach (var e in externals)
        {
            if (design.Objects.TryGetValue(e, out var o)) board |= ShowChange(asm, design, o, bindings);
            else Remove(asm, e, bindings);
        }
        Finish(asm, design, board);
    }

    /// <summary>Show @p o's state: true when the board part must be redrawn.</summary>
    private bool ShowChange(IModelDoc2 asm, Design design, McadObject o, IDictionary<string, string> bindings)
    {
        switch (o)
        {
            case BoardObject:
            case HoleObject:
                return true;
            case ComponentObject c:
                var comp = Find(asm, bindings.TryGetValue(c.External, out var b) ? b : null);
                var boardT = BoardTransform(asm, design, bindings);
                if (comp == null) Show(asm, design, c, bindings, boardT);
                else Place(comp, boardT.Compose(SwFrame.Placement(c.Placement, design.Thickness)));
                return false;
            default:
                // Copper and keepouts: step 4e
                return false;
        }
    }

    private void Remove(IModelDoc2 asm, string external, IDictionary<string, string> bindings)
    {
        if (!bindings.TryGetValue(external, out var b)) return;
        bindings.Remove(external);
        if (Find(asm, b) is not { } comp) return;
        asm.ClearSelection2(true);
        comp.Select4(false, null, false);
        asm.EditDelete();
        asm.ClearSelection2(true);
    }

    private void Finish(IModelDoc2 asm, Design design, bool board)
    {
        if (board && design.Board is { } b)
        {
            var part = SwModel.Activate(sw, SwModel.Open(sw, BoardPath));
            var sketch = (IFeature)((IPartDoc)part).FeatureByName(OutlineSketch) ?? throw new SwException($"{BoardPart} has no '{OutlineSketch}' sketch");
            SwModel.Redraw(part, sketch, BoardLoops(design, b));
            var extrusion = (IFeature)((IPartDoc)part).FeatureByName(BoardFeature) ?? throw new SwException($"{BoardPart} has no '{BoardFeature}' extrusion");
            if (Math.Abs(SwModel.Depth(extrusion) - b.Thickness) > Geo.Tolerance) SwModel.SetDepth(part, extrusion, b.Thickness);
            part.EditRebuild3();
            SwModel.Save(part);
        }
        SwModel.Activate(sw, asm);
        asm.EditRebuild3();
        SwModel.Save(asm);
    }
}
