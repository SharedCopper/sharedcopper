using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using SharedCopper.SolidWorks.Net;
using SolidWorks.Interop.sldworks;

namespace SharedCopper.SolidWorks.Sync
{
    /// <summary>
    /// Live sync for one linked board (plans/mcad-sync.md step 6): changes cross in seconds, both ways, without
    /// pressing Get or Send.
    ///
    /// - In: the board's event stream (EventStream). On hello and on board, pull; the board's proposal is applied in
    ///   place and answered when SolidWorks is idle (no command, sketch or drag), else held as "Board changed" until
    ///   Apply. On answer, the board's answers to our proposals are taken (when idle).
    /// - Out: on a rebuild or save of the board's assembly or part, wait for edits to settle (2 s), diff against the
    ///   model, and send what changed: the copper and keepouts SolidWorks made as their own proposal (the board applies
    ///   those at once), everything else as another (reviewed on the board page).
    ///
    /// Everything runs on SolidWorks' thread (the SynchronizationContext given); only the network waits off it.
    /// </summary>
    public sealed class LiveSync : IDisposable
    {
        readonly ISldWorks _sw;
        readonly SynchronizationContext _ui;
        readonly string _by;
        public string AssemblyPath { get; }
        public string Link { get; private set; }
        string _code;
        EventStream _events;
        System.Threading.Timer _tick;
        IModelDoc2 _asmDoc, _partDoc;
        readonly List<Action> _detach = new List<Action>();

        /// <summary>Why SolidWorks isn't idle now, or null (tests replace it).</summary>
        public Func<string> Busy;
        /// <summary>Something the task pane shows changed.</summary>
        public Action Changed = () => { };
        /// <summary>The board's assembly was closed: live sync has stopped.</summary>
        public Action Closed = () => { };
        /// <summary>Each step, for the log (tests print it).</summary>
        public Action<string> Trace = m => Log.Info("live: " + m);
        public TimeSpan Settle = TimeSpan.FromSeconds(2);
        /// <summary>The stream's reconnect waits (tests shorten them).</summary>
        public Func<int, TimeSpan> Backoff;

        /// <summary>connecting, connected, reconnecting, stopped, unlinked.</summary>
        public string Connection { get; private set; } = "connecting";
        public string ConnectionNote { get; private set; }
        /// <summary>The last thing live sync did or heard ("Applied the board's changes: 2 accepted.").</summary>
        public string Note { get; private set; }
        /// <summary>The board changed while SolidWorks was busy: waiting for Apply.</summary>
        public bool BoardChanged => _held != null;

        string _held;
        bool _boardDue, _answersDue, _sendDue, _working, _again, _self;
        DateTime _sendAt;

        public LiveSync(object sw, string assemblyPath, string by, SynchronizationContext ui)
        {
            _sw = (ISldWorks)sw;
            AssemblyPath = assemblyPath;
            _by = by;
            _ui = ui ?? throw new ArgumentNullException(nameof(ui), "live sync needs SolidWorks' thread");
            Busy = () => BusyReason(_sw);
        }

        /// <summary>Why SolidWorks isn't idle: a command running, a sketch open, or a mouse drag in its window.</summary>
        public static string BusyReason(ISldWorks sw)
        {
            sw.GetRunningCommandInfo(out var id, out var title, out var _);
            if (id > 0) return string.IsNullOrEmpty(title) ? "a command is running" : title;
            if ((sw.ActiveDoc as IModelDoc2)?.SketchManager?.ActiveSketch != null) return "a sketch is open";
            if ((GetAsyncKeyState(0x01) & 0x8000) != 0 && GetForegroundWindow() is var w && w != IntPtr.Zero)
            {
                GetWindowThreadProcessId(w, out var pid);
                if (pid == System.Diagnostics.Process.GetCurrentProcess().Id) return "a drag";
            }
            return null;
        }

        /// <summary>The board, as the pane opens it, with SolidWorks' active document put back after.</summary>
        T WithBoard<T>(Func<SwBoard, T> f) => SwBoard.KeepActive(_sw, () => f(SwBoard.Open(_sw, AssemblyPath)));

        public void Start()
        {
            WithBoard(b =>
            {
                Link = b.State.Link ?? throw new InvalidOperationException("this board isn't linked to a SharedCopper server");
                _asmDoc = b.AssemblyDoc;
                _partDoc = b.BoardPart;
                return 0;
            });
            _code = LinkCodes.Load(Link) ?? throw new InvalidOperationException("no link code saved for this board on this computer: link it again");
            Attach();
            _events = new EventStream(Link, _code);
            if (Backoff != null) _events.Backoff = Backoff;
            _events.OnEvent = ev => _ui.Post(_ => OnEvent(ev), null);
            _events.OnState = (state, why) => _ui.Post(_ =>
            {
                if (Connection == "unlinked") return;
                Connection = state;
                ConnectionNote = why;
                Trace($"{state}{(why != null ? ": " + why : "")}");
                Changed();
            }, null);
            _events.Start();
            _tick = new System.Threading.Timer(_ => _ui.Post(__ => { if (_answersDue || _sendDue) Pump(); }, null), null, 500, 500);
            Trace($"started for {AssemblyPath}");
        }

        public void Stop()
        {
            _tick?.Dispose();
            _tick = null;
            _events?.Dispose();
            _events = null;
            foreach (var d in _detach) try { d(); } catch (COMException) { }
            _detach.Clear();
        }

        public void Dispose() => Stop();

        // ---- SolidWorks' events: a rebuild or a save of the board is an edit to look at

        void Attach()
        {
            if (_asmDoc is AssemblyDoc a)
            {
                var ev = (DAssemblyDocEvents_Event)a;
                DAssemblyDocEvents_RegenPostNotify2EventHandler regen = s => { Edited("assembly rebuilt"); return 0; };
                DAssemblyDocEvents_FileSavePostNotifyEventHandler save = (t, f) => { Edited("assembly saved"); return 0; };
                DAssemblyDocEvents_DestroyNotify2EventHandler closed = t => { _ui.Post(_ => { Stop(); Closed(); }, null); return 0; };
                ev.RegenPostNotify2 += regen;
                ev.FileSavePostNotify += save;
                ev.DestroyNotify2 += closed;
                _detach.Add(() => { ev.RegenPostNotify2 -= regen; ev.FileSavePostNotify -= save; ev.DestroyNotify2 -= closed; });
            }
            if (_partDoc is PartDoc p)
            {
                var ev = (DPartDocEvents_Event)p;
                DPartDocEvents_RegenPostNotify2EventHandler regen = s => { Edited("board part rebuilt"); return 0; };
                DPartDocEvents_FileSavePostNotifyEventHandler save = (t, f) => { Edited("board part saved"); return 0; };
                ev.RegenPostNotify2 += regen;
                ev.FileSavePostNotify += save;
                _detach.Add(() => { ev.RegenPostNotify2 -= regen; ev.FileSavePostNotify -= save; });
            }
        }

        /// <summary>A rebuild or save: look for changes once edits have settled.</summary>
        public void Edited(string what)
        {
            if (_self) return;
            _sendDue = true;
            _sendAt = DateTime.UtcNow + Settle;
        }

        // ---- The stream's events

        void OnEvent(EventStream.Event ev)
        {
            Trace($"event {ev.Name} {string.Join(", ", ev.Data.Select(kv => $"{kv.Key}={kv.Value}"))}");
            switch (ev.Name)
            {
                case "hello":
                    // No replay: whatever happened while away is pulled now, and any answers taken
                    Connection = "connected";
                    ConnectionNote = null;
                    _boardDue = true;
                    _answersDue = true;
                    break;
                case "board":
                    _boardDue = true;
                    break;
                case "answer":
                    Note = $"Proposal {ev.Int("n")}: {ev.Int("accepted")} accepted, {ev.Int("rejected")} refused.";
                    _answersDue = true;
                    break;
                case "unlinked":
                    Connection = "unlinked";
                    ConnectionNote = null;
                    Note = "This board was unlinked on SharedCopper. Link it again to sync.";
                    LinkCodes.Forget(Link);
                    Changed();
                    _ui.Post(_ => Stop(), null);
                    return;
            }
            Pump();
        }

        /// <summary>Apply the board's changes held while SolidWorks was busy (the pane's Apply).</summary>
        public void ApplyNow()
        {
            if (_held == null) return;
            var text = _held;
            _held = null;
            Apply(text);
            Changed();
        }

        /// <summary>Does what is due, one thing at a time.</summary>
        async void Pump()
        {
            if (_working) { _again = true; return; }
            _working = true;
            try
            {
                do
                {
                    _again = false;
                    if (_boardDue)
                    {
                        _boardDue = false;
                        var (link, code, by) = (Link, _code, _by);
                        var m = await Task.Run(() => { using (var s = new ServerLink(link, code)) return s.Pull(by).GetAwaiter().GetResult(); });
                        if (m == null) Trace("pulled: nothing to apply");
                        else if (Busy() is string why)
                        {
                            _held = m.Text;
                            Trace($"board changed; held ({why})");
                            Changed();
                        }
                        else
                        {
                            _held = null;
                            Apply(m.Text);
                        }
                    }
                    if (_answersDue && Busy() == null)
                    {
                        _answersDue = false;
                        var said = Self(() => WithBoard(b => b.State.Pending.Any(p => p.ServerN > 0) ? Session.TakeAnswers(b) : null));
                        if (said != null)
                        {
                            Trace("answers: " + said);
                            if (!said.Contains("not answered yet")) Note = "The board answered: " + said;
                        }
                    }
                    if (_sendDue && DateTime.UtcNow >= _sendAt && Busy() == null)
                    {
                        _sendDue = false;
                        await Send();
                    }
                    Changed();
                } while (_again);
            }
            catch (Exception ex)
            {
                Note = ex.Message;
                Trace("failed: " + ex.Message);
                Diagnostics.Fail("running live sync", ex);
                Changed();
            }
            finally { _working = false; }
        }

        T Self<T>(Func<T> f)
        {
            _self = true;
            try { using (Diagnostics.Running("running live sync")) return f(); }
            finally { _self = false; }
        }

        void Apply(string text)
        {
            Note = Self(() => WithBoard(b =>
            {
                using (var s = new ServerLink(Link, _code)) return Session.ApplyAndAnswer(b, s, text, _by);
            }));
            Trace(Note);
        }

        /// <summary>SolidWorks' changes, if any, as proposals (made here; sent off this thread).</summary>
        async Task Send()
        {
            var proposals = Self(() => WithBoard(b =>
            {
                var r = b.ProposeSplit(_by, null);
                if (r.Count > 0) b.Save();
                return r;
            }));
            if (proposals.Count == 0)
            {
                Trace("edited: nothing to send");
                return;
            }
            var (link, code) = (Link, _code);
            var sent = new List<(string id, ServerLink.Proposed r, Exception error)>();
            await Task.Run(() =>
            {
                using (var s = new ServerLink(link, code))
                    foreach (var (text, id, _) in proposals)
                        try { sent.Add((id, s.Propose(text).GetAwaiter().GetResult(), null)); }
                        catch (Exception ex) { sent.Add((id, null, ex)); }
            });
            var notes = Self(() => WithBoard(b =>
            {
                var said = new List<string>();
                foreach (var (id, r, error) in sent)
                    if (error == null) said.Add(Session.Sent(b, id, r));
                    else
                    {
                        Session.NotSent(b, id);
                        said.Add($"Couldn't send SolidWorks' changes: {error.Message}");
                    }
                return said;
            }));
            Note = string.Join(". ", notes) + ".";
            Trace(Note);
        }

        [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr hwnd, out int pid);
    }
}
