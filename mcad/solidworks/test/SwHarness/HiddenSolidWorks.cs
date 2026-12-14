using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using SolidWorks.Interop.sldworks;

namespace SharedCopper.SolidWorks.Harness
{
    /// <summary>
    /// A SolidWorks instance started through COM, which keeps it off screen.
    /// Refuses to run when SolidWorks is already open: COM would attach to that
    /// session, which may be someone else's.
    ///
    /// SolidWorks still shows notification balloons (class swBalloonTip), and a notification
    /// pop-up at exit after an add-in unloads, when hidden;
    /// turning them off is a SolidWorks setting, which a test must not change. So a
    /// WinEvent hook hides a balloon the moment it is shown (it takes no focus),
    /// with a 250 ms poll as a backstop. Any other window kills the instance by PID:
    /// a modal prompt would otherwise sit on someone's screen and block the run.
    /// Its sounds are muted (its own audio session, AppMute) while it runs, and unmuted before it exits.
    /// </summary>
    internal sealed class HiddenSolidWorks : IDisposable
    {
        public ISldWorks Sw { get; }
        public int ProcessId { get; }

        private readonly Timer _watchdog;
        private readonly Thread _hookThread;
        private uint _hookThreadId;
        private volatile string _killedFor;
        private readonly List<string> _hidden = new List<string>();
        private WinEventProc _hookProc;
        private AppMute _mute;

        public HiddenSolidWorks()
        {
            if (Running().Any())
                throw new InvalidOperationException("SolidWorks is already running; not attaching to someone else's session.");

            var type = Type.GetTypeFromProgID("SldWorks.Application", throwOnError: true);
            Sw = (ISldWorks)Activator.CreateInstance(type);
            ProcessId = Running().Select(p => p.Id).FirstOrDefault();
            _mute = new AppMute(ProcessId);
            _mute.Poll();
            Sw.Visible = false;
            Sw.UserControl = false;
            // Documents opened or made from here on get no window, for the whole session (a session switch, not a
            // saved setting). Without it OpenDoc6 brings SolidWorks' main window up; switching it back mid-session
            // does too, at the next activation.
            foreach (var t in new[] { 1, 2, 3 }) Sw.DocumentVisible(false, t); // part, assembly, drawing
            _hookThread = new Thread(HookLoop) { IsBackground = true, Name = "SolidWorks window hook" };
            _hookThread.Start();
            _watchdog = new Timer(_ => Watch(), null, 0, 250);
        }

        /// <summary>Why the watchdog killed SolidWorks, or null.</summary>
        public string KilledFor => _killedFor;

        /// <summary>Balloons hidden as they showed.</summary>
        public IReadOnlyList<string> Hidden { get { lock (_hidden) return _hidden.ToList(); } }

        private static bool IsBalloon(string cls) => cls == "swBalloonTip" || cls == "tooltips_class32";

        private void HookLoop()
        {
            _hookThreadId = GetCurrentThreadId();
            _hookProc = (hook, ev, hwnd, idObject, idChild, thread, time) =>
            {
                if (idObject != 0 || idChild != 0 || hwnd == IntPtr.Zero) return;
                Check(hwnd);
            };
            var hook = SetWinEventHook(EventObjectShow, EventObjectShow, IntPtr.Zero, _hookProc, (uint)ProcessId, 0, WinEventOutOfContext);
            while (GetMessage(out var msg, IntPtr.Zero, 0, 0) > 0)
            {
                TranslateMessage(ref msg);
                DispatchMessage(ref msg);
            }
            if (hook != IntPtr.Zero) UnhookWinEvent(hook);
        }

        /// <summary>A shown top-level window of SolidWorks': a balloon is hidden, anything else kills SolidWorks.</summary>
        private void Check(IntPtr h)
        {
            if (_killedFor != null || GetAncestor(h, GaRoot) != h || !IsWindowVisible(h)) return;
            GetWindowThreadProcessId(h, out var owner);
            if (owner != ProcessId) return;
            var d = Describe(h, out var cls);
            // SolidWorks' notification pop-up (shown at exit after an add-in unloads; its template's placeholder
            // texts) is a notification like the balloons, not a question
            if (IsBalloon(cls) || (cls == "#32770" && d.Contains("Hyperlink Text 1")))
            {
                ShowWindow(h, SwHide);
                lock (_hidden) _hidden.Add(d);
                Console.Error.WriteLine($"watchdog: hid a SolidWorks notification ({d})");
                return;
            }
            _killedFor = d;
            _mute.Restore();
            Console.Error.WriteLine($"watchdog: SolidWorks showed a window ({d}); killing PID {ProcessId}");
            try { Process.GetProcessById(ProcessId).Kill(); } catch (ArgumentException) { }
        }

        private void Watch()
        {
            if (ProcessId == 0 || _killedFor != null) return;
            lock (_mute) if (_mute.Poll() > 0) Console.Error.WriteLine($"muted SolidWorks (PID {ProcessId}) until it exits");
            EnumWindows((h, _) => { Check(h); return true; }, IntPtr.Zero);
        }

        private static Process[] Running() => Process.GetProcessesByName("SLDWORKS");

        public void Dispose()
        {
            _watchdog.Dispose();
            lock (_mute) _mute.Restore();
            if (_killedFor == null)
            {
                try { Sw.ExitApp(); } catch (COMException) { }
            }
            try { Marshal.FinalReleaseComObject(Sw); } catch (InvalidComObjectException) { }
            if (_hookThreadId != 0) PostThreadMessage(_hookThreadId, WmQuit, IntPtr.Zero, IntPtr.Zero);
            if (ProcessId != 0)
            {
                try
                {
                    var p = Process.GetProcessById(ProcessId);
                    if (!p.WaitForExit(60000))
                    {
                        Console.Error.WriteLine($"SolidWorks PID {ProcessId} did not exit; killing it");
                        p.Kill();
                    }
                }
                catch (ArgumentException) { /* already gone */ }
            }
            if (_killedFor != null) throw new InvalidOperationException("SolidWorks showed a window: " + _killedFor);
        }

        private static string Describe(IntPtr h, out string cls)
        {
            var title = new StringBuilder(256);
            GetWindowText(h, title, title.Capacity);
            var c = new StringBuilder(256);
            GetClassName(h, c, c.Capacity);
            cls = c.ToString();
            GetWindowRect(h, out var r);
            // A dialog's text, so a report says what it asked
            var texts = new List<string>();
            EnumChildWindows(h, (c, _) =>
            {
                var t = new StringBuilder(512);
                GetWindowText(c, t, t.Capacity);
                if (t.Length > 0) texts.Add(t.ToString());
                return true;
            }, IntPtr.Zero);
            return $"{(title.Length > 0 ? title.ToString() : "untitled")} [{cls}] 0x{h.ToInt64():X} at {r.Left},{r.Top} {r.Right - r.Left}x{r.Bottom - r.Top}" +
                   (texts.Count > 0 ? $" \"{string.Join(" | ", texts)}\"" : "");
        }

        private const uint EventObjectShow = 0x8002, WinEventOutOfContext = 0, WmQuit = 0x0012, GaRoot = 2;
        private const int SwHide = 0;

        private delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
        private delegate void WinEventProc(IntPtr hook, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time);
        [StructLayout(LayoutKind.Sequential)] private struct Rect { public int Left, Top, Right, Bottom; }
        [StructLayout(LayoutKind.Sequential)] private struct Msg { public IntPtr Hwnd; public uint Message; public IntPtr WParam, LParam; public uint Time; public int X, Y; }

        [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc f, IntPtr lParam);
        [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, EnumProc f, IntPtr lParam);
        [DllImport("user32.dll")] private static extern int GetWindowThreadProcessId(IntPtr hwnd, out int pid);
        [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
        [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hwnd, int cmd);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, StringBuilder s, int n);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder s, int n);
        [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hwnd, out Rect r);
        [DllImport("user32.dll")] private static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr module, WinEventProc proc, uint pid, uint thread, uint flags);
        [DllImport("user32.dll")] private static extern bool UnhookWinEvent(IntPtr hook);
        [DllImport("user32.dll")] private static extern int GetMessage(out Msg msg, IntPtr hwnd, uint min, uint max);
        [DllImport("user32.dll")] private static extern bool TranslateMessage(ref Msg msg);
        [DllImport("user32.dll")] private static extern IntPtr DispatchMessage(ref Msg msg);
        [DllImport("user32.dll")] private static extern bool PostThreadMessage(uint thread, uint msg, IntPtr w, IntPtr l);
        [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
    }
}
