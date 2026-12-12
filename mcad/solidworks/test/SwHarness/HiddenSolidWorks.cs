using System;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;
using SolidWorks.Interop.sldworks;

namespace SharedCopper.SolidWorks.Harness
{
    /// <summary>
    /// A SolidWorks instance started through COM, which keeps it off screen.
    /// Refuses to run when SolidWorks is already open: COM would attach to that
    /// session, which may be someone else's.
    /// </summary>
    internal sealed class HiddenSolidWorks : IDisposable
    {
        public ISldWorks Sw { get; }
        public int ProcessId { get; }

        public HiddenSolidWorks()
        {
            if (Running().Any())
                throw new InvalidOperationException("SolidWorks is already running; not attaching to someone else's session.");

            var type = Type.GetTypeFromProgID("SldWorks.Application", throwOnError: true);
            Sw = (ISldWorks)Activator.CreateInstance(type);
            ProcessId = Running().Select(p => p.Id).FirstOrDefault();
            Sw.Visible = false;
            Sw.UserControl = false;
        }

        private static Process[] Running() => Process.GetProcessesByName("SLDWORKS");

        public void Dispose()
        {
            try { Sw.ExitApp(); } catch (COMException) { }
            Marshal.FinalReleaseComObject(Sw);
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
        }
    }
}
