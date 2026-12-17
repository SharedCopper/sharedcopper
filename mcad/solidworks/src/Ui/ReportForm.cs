using System;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using SharedCopper.SolidWorks.Net;
using SharedCopper.SolidWorks.Sync;
using SolidWorks.Interop.sldworks;

namespace SharedCopper.SolidWorks.Ui
{
    /// <summary>
    /// The task pane's "Report a problem": shows what a report (Report.cs) holds, then sends it to the board's server, or
    /// saves it as a file, when the user presses that button; nothing is sent otherwise. It opens no document and waits
    /// for no server on SolidWorks' thread, so it works when the rest of the pane doesn't.
    ///
    /// Commands: reportOpen, reportSend {text, design, upstream}, reportSave {design}, crashDismiss.
    /// It posts `report`, with some of {open, details, host, linked, upstream, why, sending, sent, saved, error}.
    /// </summary>
    internal sealed class ReportForm
    {
        readonly ISldWorks _sw;
        readonly SynchronizationContext _ui;
        readonly Action<object> _post;
        readonly Func<string> _board;
        Report _report;

        /// <summary>The link last tried: a board whose import failed isn't linked yet, and that is when a report matters
        /// most.</summary>
        public (string link, string code)? Tried;

        /// <summary>Asks where to save a file of this name (tests answer themselves).</summary>
        public Func<string, string> PickFile;

        /// <param name="board">The active board's assembly, or null.</param>
        public ReportForm(ISldWorks sw, SynchronizationContext ui, Action<object> post, Func<string> board, Func<string, string> pickFile)
        {
            _sw = sw;
            _ui = ui;
            _post = post;
            _board = board;
            PickFile = pickFile;
        }

        /// <summary>What the pane's Help shows: the versions, whether this SolidWorks is tested, and a crash to report.</summary>
        public object Help()
        {
            var year = 0;
            try { year = Report.YearOf(_sw.RevisionNumber()); }
            catch (Exception ex) { Log.Error("asking SolidWorks' version failed", ex); }
            return new
            {
                version = $"SharedCopper {AddIn.Version} in SolidWorks{(year > 0 ? " " + year : "")}.",
                untested = year == Report.TestedYear ? null : $"SharedCopper is tested with SolidWorks {Report.TestedYear}. Other versions may work. If something breaks, send a problem report.",
                crash = Diagnostics.Crash != null ? $"SolidWorks closed unexpectedly while SharedCopper was {Diagnostics.Crash.What}." : null,
            };
        }

        /// <summary>Runs @cmd if it is the form's.</summary>
        public bool Handle(string cmd, Func<string, string> arg)
        {
            try
            {
                switch (cmd)
                {
                    case "reportOpen": Open(); return true;
                    case "reportSend": Send(arg("text"), arg("design") == "true", arg("upstream") == "true"); return true;
                    case "reportSave": Save(arg("design") == "true"); return true;
                    case "crashDismiss":
                        Diagnostics.ForgetCrash();
                        _post(new { help = Help() });
                        return true;
                }
                return false;
            }
            catch (Exception ex)
            {
                Failed(ex);
                return true;
            }
        }

        void Failed(Exception ex)
        {
            Log.Error("problem report", ex);
            _post(new { report = new { error = Words(ex) } });
        }

        /// <summary>HttpClient's own message says only that sending failed; the one inside says why.</summary>
        static string Words(Exception ex) =>
            ex is TaskCanceledException ? "the server didn't answer in time" : (ex is HttpRequestException ? ex.InnerException ?? ex : ex).Message.TrimEnd('.');

        /// <summary>The server to send to: the active board's, else the one last tried.</summary>
        (string link, string code)? Server()
        {
            var link = Try(_board) is string asm ? Try(() => SyncState.Load(asm)?.Link) : null;
            if (link != null && Try(() => LinkCodes.Load(link)) is string code) return (link, code);
            return Tried;
        }

        static string Try(Func<string> f)
        {
            try { return f(); }
            catch (Exception ex)
            {
                Log.Error("problem report", ex);
                return null;
            }
        }

        Report Make() => _report = new Report(_sw, Try(_board));

        void Open()
        {
            var r = Make();
            var to = Server();
            var host = to is var (link, _) ? new Uri(link).Authority : null;
            // `linked`: null until the server has said whether it takes reports
            _post(new { report = new { open = true, details = r.Details(), host, linked = host == null ? (bool?)false : null, upstream = false } });
            if (!(to is var (l, c))) return;
            Task.Run(async () => { using (var s = new ServerLink(l, c)) return await s.ReportSettings().ConfigureAwait(false); })
                .ContinueWith(t => _ui.Post(_ =>
                {
                    if (t.Exception == null) _post(new { report = new { linked = true, upstream = t.Result } });
                    else
                    {
                        var ex = t.Exception.Flatten().InnerException;
                        Log.Error("the server doesn't take reports", ex);
                        _post(new { report = new { linked = false, why = Words(ex) } });
                    }
                }, null), TaskScheduler.Default);
        }

        void Send(string text, bool design, bool upstream)
        {
            if (!(Server() is var (link, code))) throw new InvalidOperationException("This board isn't linked to a server: save the report as a file instead.");
            var r = _report ?? Make();
            // Exactly what the form showed, made here; only the sending waits off this thread
            var (json, zip) = (r.Submit(text, upstream), r.Zip(design));
            _post(new { report = new { sending = true } });
            Task.Run(async () => { using (var s = new ServerLink(link, code)) return await s.Report(json, zip).ConfigureAwait(false); })
                .ContinueWith(t => _ui.Post(_ =>
                {
                    if (t.Exception != null)
                    {
                        var ex = t.Exception.Flatten().InnerException;
                        Log.Error("sending the problem report failed", ex);
                        _post(new { report = new { sending = false, error = Words(ex) } });
                        return;
                    }
                    Log.Info($"problem report sent to {new Uri(link).Authority}: {t.Result}");
                    Diagnostics.ForgetCrash();
                    _report = null;
                    _post(new { report = new { sent = t.Result }, help = Help() });
                }, null), TaskScheduler.Default);
        }

        void Save(bool design)
        {
            var file = PickFile($"sharedcopper-report-{DateTime.Now:yyyy-MM-dd-HHmm}.zip");
            if (file == null) return;
            File.WriteAllBytes(file, (_report ?? Make()).Zip(design));
            Log.Info("problem report saved");
            _post(new { report = new { saved = file } });
        }

        /// <summary>For a pane without WebView2: the whole report as a file. Returns the file, or null.</summary>
        public string SaveNow()
        {
            var file = PickFile($"sharedcopper-report-{DateTime.Now:yyyy-MM-dd-HHmm}.zip");
            if (file != null) File.WriteAllBytes(file, Make().Zip(false));
            return file;
        }
    }
}
