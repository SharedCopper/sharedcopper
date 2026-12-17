using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using SolidWorks.Interop.sldworks;

namespace SharedCopper.SolidWorks
{
    /// <summary>
    /// What a problem report (Report.cs) needs to explain a failure on a SolidWorks we don't have:
    ///
    /// - steps: what the add-in was doing, call by call (SwBoard.Trace), in the log and the last KeepSteps in memory;
    /// - failures: the exception whole (its HRESULT and call), the steps that led to it, and what SolidWorks itself
    ///   says is wrong (its message list, the active document's What's Wrong);
    /// - crashes: SolidWorks gone in the middle of the add-in's work, which an older SolidWorks' different vtables can
    ///   cause and no catch sees. Running leaves a file while work is in hand; one left by a process that is gone is a
    ///   crash, read the next time SolidWorks starts.
    ///
    /// Nothing here leaves the computer; nothing here may throw.
    /// </summary>
    internal static class Diagnostics
    {
        const int KeepSteps = 60, KeepFailures = 20;
        /// <summary>A crash older than this isn't asked about any more.</summary>
        static readonly TimeSpan CrashKept = TimeSpan.FromDays(14);

        internal sealed class Failure
        {
            public DateTimeOffset At;
            /// <summary>What the add-in was doing, to follow "while" ("importing a board").</summary>
            public string What;
            public string Error;
            public string HResult;
            /// <summary>How often it happened in a row.</summary>
            public int Times = 1;
            public List<string> Steps = new List<string>();
            /// <summary>What SolidWorks says is wrong.</summary>
            public List<string> SolidWorks = new List<string>();
        }

        static readonly object Gate = new object();
        static readonly Queue<string> _steps = new Queue<string>();
        static readonly List<Failure> _failures = new List<Failure>();

        /// <summary>The SolidWorks to ask about a failure (AddIn.ConnectToSW).</summary>
        public static ISldWorks Sw;

        /// <summary>The last IDX message read, for a report that includes the board's design.</summary>
        public static string LastMessage;

        /// <summary>The failures since SolidWorks started, oldest first, after a crash before it if there was one.</summary>
        public static List<Failure> Failures
        {
            get { lock (Gate) return (Crash != null ? new[] { Crash } : new Failure[0]).Concat(_failures).ToList(); }
        }

        /// <summary>SolidWorks closed in the middle of the add-in's work in an earlier session, and nobody has reported or
        /// dismissed it.</summary>
        public static Failure Crash { get; private set; }

        public static void Step(string what)
        {
            lock (Gate)
            {
                _steps.Enqueue($"{Now()} {what}");
                while (_steps.Count > KeepSteps) _steps.Dequeue();
            }
            Log.Step(what);
        }

        static string Now() => DateTimeOffset.Now.ToString("HH:mm:ss.fff", CultureInfo.InvariantCulture);

        /// <summary>Records @ex, from @what ("importing a board"). On SolidWorks' thread, so it can be asked too.</summary>
        public static void Fail(string what, Exception ex)
        {
            try
            {
                Log.Error(what + " failed", ex);
                var f = new Failure { At = DateTimeOffset.Now, What = what, Error = ex.ToString(), HResult = "0x" + ex.GetBaseException().HResult.ToString("X8") };
                lock (Gate)
                {
                    var last = _failures.LastOrDefault();
                    if (last != null && last.What == f.What && last.Error == f.Error)
                    {
                        last.Times++;
                        last.At = f.At;
                        return;
                    }
                    f.Steps = _steps.ToList();
                }
                f.SolidWorks = SolidWorksSays();
                foreach (var l in f.SolidWorks) Log.Info("SolidWorks says: " + l);
                lock (Gate)
                {
                    _failures.Add(f);
                    if (_failures.Count > KeepFailures) _failures.RemoveAt(0);
                }
            }
            catch (Exception e)
            {
                Log.Error("recording a failure failed", e);
            }
        }

        static List<string> SolidWorksSays()
        {
            var said = new List<string>();
            if (Sw == null) return said;
            void Ask(string what, Action f)
            {
                try { f(); }
                catch (Exception e) { said.Add($"({what}: {e.GetType().Name} 0x{e.HResult:X8} {e.Message})"); }
            }
            Ask("GetErrorMessages", () =>
            {
                Sw.GetErrorMessages(out var msgs, out var ids, out var types);
                var m = msgs as object[] ?? (msgs as string[])?.Cast<object>().ToArray() ?? new object[0];
                for (var i = 0; i < Math.Min(m.Length, 20); i++) said.Add($"message {(ids as int[])?.ElementAtOrDefault(i)} (type {(types as int[])?.ElementAtOrDefault(i)}): {m[i]}");
            });
            Ask("GetWhatsWrong", () =>
            {
                if (Sw.ActiveDoc is IModelDoc2 doc) said.AddRange(WhatsWrong(doc));
            });
            return said;
        }

        /// <summary>What @doc's What's Wrong lists: each feature with its swFeatureError_e. Empty when all is well.</summary>
        internal static List<string> WhatsWrong(IModelDoc2 doc)
        {
            var said = new List<string>();
            if (doc.Extension.GetWhatsWrongCount() == 0) return said;
            doc.Extension.GetWhatsWrong(out var features, out var codes, out var warnings);
            var f = features as object[] ?? new object[0];
            said.Add($"What's Wrong lists {f.Length} feature(s)");
            for (var i = 0; i < Math.Min(f.Length, 20); i++)
                said.Add($"{(f[i] as IFeature)?.Name}: error {(codes as int[])?.ElementAtOrDefault(i)}{((warnings as bool[])?.ElementAtOrDefault(i) == true ? " (warning)" : "")}");
            return said;
        }

        // ---- Crashes

        static string RunningFolder => Path.Combine(Log.Folder, "running");
        static int _running;

        /// <summary>Work in SolidWorks in hand, until disposed. If SolidWorks goes away first, that is a crash.</summary>
        public static IDisposable Running(string what)
        {
            var me = Process.GetCurrentProcess();
            var file = Path.Combine(RunningFolder, me.Id + ".txt");
            if (_running++ == 0)
                try
                {
                    Directory.CreateDirectory(RunningFolder);
                    File.WriteAllLines(file, new[] { me.StartTime.ToUniversalTime().Ticks.ToString(CultureInfo.InvariantCulture), DateTimeOffset.Now.ToString("o", CultureInfo.InvariantCulture), what });
                    Step("begin " + what);
                }
                catch (Exception e) { Log.Error("noting work in hand failed", e); }
            return new Done(() =>
            {
                if (--_running > 0) return;
                try { File.Delete(file); }
                catch (Exception e) { Log.Error("noting finished work failed", e); }
            });
        }

        sealed class Done : IDisposable
        {
            Action _a;
            public Done(Action a) { _a = a; }
            public void Dispose() { _a?.Invoke(); _a = null; }
        }

        /// <summary>Looks for work a SolidWorks that is gone left unfinished (Crash: the newest).</summary>
        public static void FindCrash()
        {
            try
            {
                Crash = null;
                foreach (var file in Left())
                {
                    var l = File.ReadAllLines(file);
                    if (l.Length < 3 || !DateTimeOffset.TryParse(l[1], CultureInfo.InvariantCulture, DateTimeStyles.None, out var at) || DateTimeOffset.Now - at > CrashKept)
                    {
                        File.Delete(file);
                        continue;
                    }
                    if (Crash != null && Crash.At > at) continue;
                    Crash = new Failure
                    {
                        At = at,
                        What = l[2],
                        Error = "SolidWorks closed before this finished",
                        Steps = Log.LinesOf(int.Parse(Path.GetFileNameWithoutExtension(file), CultureInfo.InvariantCulture), KeepSteps),
                    };
                }
                if (Crash != null) Log.Info($"SolidWorks closed while {Crash.What} ({Crash.At:o})");
            }
            catch (Exception e) { Log.Error("looking for a crash failed", e); }
        }

        /// <summary>The crash was reported or dismissed.</summary>
        public static void ForgetCrash()
        {
            try
            {
                foreach (var file in Left()) File.Delete(file);
                Crash = null;
            }
            catch (Exception e) { Log.Error("forgetting a crash failed", e); }
        }

        /// <summary>The files of processes that are gone (a running one with the same id started at another time).</summary>
        static List<string> Left()
        {
            if (!Directory.Exists(RunningFolder)) return new List<string>();
            return Directory.GetFiles(RunningFolder, "*.txt").Where(file =>
            {
                if (!int.TryParse(Path.GetFileNameWithoutExtension(file), out var pid)) return false;
                try
                {
                    var started = File.ReadLines(file).FirstOrDefault();
                    using (var p = Process.GetProcessById(pid)) return p.StartTime.ToUniversalTime().Ticks.ToString(CultureInfo.InvariantCulture) != started;
                }
                catch (ArgumentException) { return true; }
                // Another user's process took the id: ours is gone
                catch (System.ComponentModel.Win32Exception) { return true; }
            }).ToList();
        }
    }
}
