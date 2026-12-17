using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using Microsoft.Win32;
using SharedCopper.SolidWorks.Sync;
using SolidWorks.Interop.sldworks;
using SolidWorks.Interop.swconst;

namespace SharedCopper.SolidWorks
{
    /// <summary>
    /// A problem report: the versions and settings that decide how the add-in meets SolidWorks, the failures
    /// (Diagnostics), the log, and, if the user includes it, the board's design. Made on this computer and shown to the
    /// user, who sends it (Ui/ReportForm.cs) or saves it. Folder names, the Windows user name and the computer's name are
    /// taken out of all of it; link codes are never in it.
    /// </summary>
    internal sealed class Report
    {
        /// <summary>The SolidWorks release this build is tested with: others may work.</summary>
        public const int TestedYear = 2026;

        const int LogBytes = 1 << 20;
        /// <summary>The server takes 60 KB of JSON with the message in it; its copy for the developers, 64 KB.</summary>
        const int DetailBytes = 36 << 10;

        public readonly Dictionary<string, object> Environment;
        public readonly List<Diagnostics.Failure> Failures;
        readonly string _log;
        readonly string _assembly;
        readonly Redactor _redact = new Redactor();

        /// <summary>@sw and @assembly (the board's, or null) may each be broken: whatever can't be read says so.</summary>
        public Report(ISldWorks sw, string assembly)
        {
            _assembly = assembly;
            Environment = (Dictionary<string, object>)_redact.All(Describe(sw, assembly));
            Failures = Diagnostics.Failures;
            _log = _redact.Text(Log.Tail(LogBytes));
        }

        // ---- What it holds

        /// <summary>SolidWorks' release ("2026"), from its revision ("34.2.1").</summary>
        public static int YearOf(string revision) => int.TryParse((revision ?? "").Split('.')[0], out var major) ? 1992 + major : 0;

        static object Try(Func<object> f)
        {
            try { return f(); }
            catch (Exception e) { return $"failed: {e.GetType().Name} 0x{e.HResult:X8} {e.Message}"; }
        }

        static Dictionary<string, object> Describe(ISldWorks sw, string assembly)
        {
            var me = typeof(Report).Assembly;
            var d = new Dictionary<string, object>
            {
                ["addIn"] = AddIn.Version,
                ["revision"] = Try(() => me.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion),
                ["interop"] = Try(() => me.GetCustomAttributes<AssemblyMetadataAttribute>().FirstOrDefault(a => a.Key == "SolidWorksInterop")?.Value),
                ["process"] = Try(() => $"{Process.GetCurrentProcess().ProcessName} {FileVersionInfo.GetVersionInfo(Process.GetCurrentProcess().MainModule.FileName).FileVersion}"),
                ["elevated"] = Try(() => new System.Security.Principal.WindowsPrincipal(System.Security.Principal.WindowsIdentity.GetCurrent()).IsInRole(System.Security.Principal.WindowsBuiltInRole.Administrator)),
            };
            if (sw != null)
            {
                d["solidWorks"] = Try(() => sw.RevisionNumber());
                d["release"] = Try(() => YearOf(sw.RevisionNumber()));
                d["testedRelease"] = TestedYear;
                d["build"] = Try(() =>
                {
                    sw.GetBuildNumbers2(out var b, out var current, out var fixes);
                    return $"{b} {current} {fixes}".Trim();
                });
                d["language"] = Try(() => sw.GetCurrentLanguage());
                d["partTemplate"] = Try(() => Template(sw, swUserPreferenceStringValue_e.swDefaultTemplatePart));
                d["assemblyTemplate"] = Try(() => Template(sw, swUserPreferenceStringValue_e.swDefaultTemplateAssembly));
                d["openDocuments"] = Try(() => sw.GetDocumentCount());
                d["activeDocument"] = Try(() => (sw.ActiveDoc as IModelDoc2)?.GetType() is int t ? ((swDocumentTypes_e)t).ToString() : "none");
            }
            d["windows"] = Try(() =>
            {
                using (var k = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64).OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion"))
                    // (The registry calls Windows 11 "Windows 10")
                    return $"{(int.TryParse(k.GetValue("CurrentBuildNumber") as string, out var n) && n >= 22000 ? $"{k.GetValue("ProductName")}".Replace("Windows 10", "Windows 11") : k.GetValue("ProductName"))} {k.GetValue("DisplayVersion")} (build {k.GetValue("CurrentBuildNumber")}.{k.GetValue("UBR")})";
            });
            d["dotNet"] = Try(() =>
            {
                using (var k = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64).OpenSubKey(@"SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full"))
                    return $"{k.GetValue("Version")} (release {k.GetValue("Release")})";
            });
            d["webView2"] = Try(() => WebView2Version());
            // Number formats are a classic way for one computer to differ
            d["culture"] = Try(() => $"{CultureInfo.CurrentCulture.Name} (decimal \"{CultureInfo.CurrentCulture.NumberFormat.NumberDecimalSeparator}\"), UI {CultureInfo.CurrentUICulture.Name}");
            d["assemblies"] = Try(() => AppDomain.CurrentDomain.GetAssemblies().Select(a => a.GetName())
                .Where(n => new[] { "SolidWorks.Interop.", "SharedCopper", "Xarial.", "Microsoft.Web.WebView2" }.Any(p => n.Name.StartsWith(p, StringComparison.OrdinalIgnoreCase)))
                .Select(n => $"{n.Name} {n.Version}").Distinct().OrderBy(n => n, StringComparer.Ordinal).Cast<object>().ToArray());
            if (assembly != null) d["board"] = Try(() => Board(assembly));
            return d;
        }

        static string Template(ISldWorks sw, swUserPreferenceStringValue_e which)
        {
            var t = sw.GetUserPreferenceStringValue((int)which);
            return string.IsNullOrEmpty(t) ? "not set" : $"{Path.GetFileName(t)}{(File.Exists(t) ? "" : " (missing)")}";
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        static string WebView2Version() => Microsoft.Web.WebView2.Core.CoreWebView2Environment.GetAvailableBrowserVersionString();

        /// <summary>The board's numbers, and what about its path (not the path) could matter.</summary>
        static Dictionary<string, object> Board(string assembly)
        {
            var s = SyncState.Load(assembly);
            var link = s?.Link != null ? new Uri(s.Link) : null;
            return new Dictionary<string, object>
            {
                ["objects"] = s?.Entries.GroupBy(e => (e.Current ?? e.Agreed)?.GetType().Name ?? "none").ToDictionary(g => g.Key, g => (object)g.Count()),
                ["waiting"] = s?.Pending.Count,
                ["server"] = link?.Authority,
                ["link"] = link?.AbsolutePath,
                ["pathLength"] = assembly.Length,
                ["network"] = assembly.StartsWith(@"\\", StringComparison.Ordinal) || new DriveInfo(Path.GetPathRoot(assembly)).DriveType == DriveType.Network,
                ["oneDrive"] = assembly.IndexOf("OneDrive", StringComparison.OrdinalIgnoreCase) >= 0,
                ["nonAscii"] = assembly.Any(c => c > 127),
            };
        }

        Dictionary<string, object> Plain(Diagnostics.Failure f, int error, int steps) => (Dictionary<string, object>)_redact.All(new Dictionary<string, object>
        {
            ["at"] = f.At.ToString("yyyy-MM-ddTHH:mm:sszzz", CultureInfo.InvariantCulture),
            ["while"] = f.What,
            ["error"] = Cut(f.Error, error),
            ["hresult"] = f.HResult,
            ["times"] = f.Times,
            ["solidWorksSays"] = f.SolidWorks.Select(l => (object)Cut(l, 300)).ToArray(),
            ["steps"] = f.Steps.Skip(Math.Max(0, f.Steps.Count - steps)).Select(l => (object)Cut(l, 300)).ToArray(),
        });

        static string Cut(string s, int n) => s == null || s.Length <= n ? s : s.Substring(0, n) + $"… ({s.Length - n} more characters)";

        static string Json(object o) => new JavaScriptSerializer { MaxJsonLength = int.MaxValue }.Serialize(o);

        /// <summary>The details sent beside the message (and shown to the user first): the newest failures, shortened to fit.
        /// The file has all of it.</summary>
        public Dictionary<string, object> Details()
        {
            var failures = Failures.Skip(Math.Max(0, Failures.Count - 5)).Select(f => Plain(f, 4000, 15)).ToList();
            while (true)
            {
                var d = new Dictionary<string, object> { ["solidworks"] = Environment, ["failures"] = failures };
                if (failures.Count == 0 || Encoding.UTF8.GetByteCount(Json(d)) <= DetailBytes) return d;
                failures.RemoveAt(0);
            }
        }

        /// <summary>The report's file, a zip: report.json, addin.log, and with @design the board as the add-in last had it.</summary>
        public byte[] Zip(bool design)
        {
            using (var m = new MemoryStream())
            {
                using (var zip = new ZipArchive(m, ZipArchiveMode.Create, true))
                {
                    void Add(string name, string text)
                    {
                        using (var w = new StreamWriter(zip.CreateEntry(name, CompressionLevel.Optimal).Open(), new UTF8Encoding(false))) w.Write(text);
                    }
                    Add("report.json", Json(new Dictionary<string, object> { ["solidworks"] = Environment, ["failures"] = Failures.Select(f => Plain(f, int.MaxValue, int.MaxValue)).ToArray() }));
                    Add("addin.log", _log);
                    if (design)
                    {
                        var state = _assembly == null ? null : SyncState.PathFor(_assembly);
                        if (state != null && File.Exists(state)) Add("design/board.sharedcopper.xml", _redact.Text(File.ReadAllText(state)));
                        if (Diagnostics.LastMessage != null) Add("design/last-message.idx", _redact.Text(Diagnostics.LastMessage));
                    }
                }
                return m.ToArray();
            }
        }

        /// <summary>The feedback form's JSON (app/src/feedback-types.ts FeedbackSubmit).</summary>
        public string Submit(string text, bool upstream)
        {
            text = (text ?? "").Trim();
            if (text.Length == 0) text = Failures.LastOrDefault() is Diagnostics.Failure f ? _redact.Text(Cut($"(No message) Failed while {f.What}: {f.Error.Split('\r', '\n')[0]}", 1000)) : "(No message)";
            return Json(new Dictionary<string, object>
            {
                ["kind"] = "bug",
                ["text"] = text,
                // (The server puts the board's page here)
                ["page"] = "/",
                ["picks"] = new object[0],
                ["metadata"] = Details(),
                ["upstream"] = upstream,
                ["reply"] = false,
            });
        }

        // ---- What it leaves out

        internal sealed class Redactor
        {
            /// <summary>A drive or network path's folders, up to its last separator: the file name stays.</summary>
            static readonly Regex Folders = new Regex(@"(?:\b[A-Za-z]:|\\\\[^\\/:*?""<>|\r\n]+)[\\/]+(?:[^\\/:*?""<>|\r\n]+[\\/]+)*", RegexOptions.Compiled);
            readonly List<(Regex name, string with)> _names = new List<(Regex, string)>();

            public Redactor() : this(System.Environment.UserName, Path.GetFileName(System.Environment.GetFolderPath(System.Environment.SpecialFolder.UserProfile)), System.Environment.MachineName) { }

            public Redactor(string user, string profile, string computer)
            {
                void Name(string n, string with)
                {
                    if (!string.IsNullOrWhiteSpace(n)) _names.Add((new Regex($@"(?<!\w){Regex.Escape(n)}(?!\w)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant), with));
                }
                Name(user, "<user>");
                if (!string.Equals(user, profile, StringComparison.OrdinalIgnoreCase)) Name(profile, "<user>");
                Name(computer, "<computer>");
            }

            public string Text(string s)
            {
                if (string.IsNullOrEmpty(s)) return s;
                s = Folders.Replace(s, @"<folder>\");
                foreach (var (name, with) in _names) s = name.Replace(s, with);
                return s;
            }

            /// <summary>Every string inside @o.</summary>
            public object All(object o)
            {
                switch (o)
                {
                    case string s: return Text(s);
                    case Dictionary<string, object> d: return d.ToDictionary(kv => kv.Key, kv => All(kv.Value));
                    case IEnumerable e: return e.Cast<object>().Select(All).ToArray();
                    default: return o;
                }
            }
        }
    }
}
