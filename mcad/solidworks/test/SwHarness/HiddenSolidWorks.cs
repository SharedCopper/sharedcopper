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
    /// session, which may be someone else's. A watchdog kills the instance if it
    /// ever shows a window (a modal prompt would otherwise sit on someone's screen
    /// and block the run).
    /// </summary>
    internal sealed class HiddenSolidWorks : IDisposable
    {
        public ISldWorks Sw { get; }
        public int ProcessId { get; }

        private readonly Timer _watchdog;
        private volatile string _killedFor;

        public HiddenSolidWorks()
        {
            if (Running().Any())
                throw new InvalidOperationException("SolidWorks is already running; not attaching to someone else's session.");

            var type = Type.GetTypeFromProgID("SldWorks.Application", throwOnError: true);
            Sw = (ISldWorks)Activator.CreateInstance(type);
            ProcessId = Running().Select(p => p.Id).FirstOrDefault();
            Sw.Visible = false;
            Sw.UserControl = false;
            _watchdog = new Timer(_ => Watch(), null, 0, 250);
        }

        /// <summary>Why the watchdog killed SolidWorks, or null.</summary>
        public string KilledFor => _killedFor;

        private void Watch()
        {
            if (ProcessId == 0 || _killedFor != null) return;
            var shown = VisibleWindows(ProcessId);
            if (shown.Count == 0) return;
            _killedFor = string.Join("; ", shown);
            Console.Error.WriteLine($"watchdog: SolidWorks showed a window ({_killedFor}); killing PID {ProcessId}");
            try { Process.GetProcessById(ProcessId).Kill(); } catch (ArgumentException) { }
        }

        private static Process[] Running() => Process.GetProcessesByName("SLDWORKS");

        public void Dispose()
        {
            _watchdog.Dispose();
            if (_killedFor == null)
            {
                try { Sw.ExitApp(); } catch (COMException) { }
            }
            try { Marshal.FinalReleaseComObject(Sw); } catch (InvalidComObjectException) { }
            if (ProcessId == 0) return;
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
            if (_killedFor != null) throw new InvalidOperationException("SolidWorks showed a window: " + _killedFor);
        }

        private delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
        [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc f, IntPtr lParam);
        [DllImport("user32.dll")] private static extern int GetWindowThreadProcessId(IntPtr hwnd, out int pid);
        [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, StringBuilder s, int n);

        /// <summary>Titles of the visible top-level windows a process owns.</summary>
        private static List<string> VisibleWindows(int pid)
        {
            var found = new List<string>();
            EnumWindows((h, _) =>
            {
                GetWindowThreadProcessId(h, out var owner);
                if (owner == pid && IsWindowVisible(h))
                {
                    var title = new StringBuilder(256);
                    GetWindowText(h, title, title.Capacity);
                    found.Add(title.Length > 0 ? title.ToString() : $"untitled 0x{h.ToInt64():X}");
                }
                return true;
            }, IntPtr.Zero);
            return found;
        }
    }
}
