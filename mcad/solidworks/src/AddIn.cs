using System;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using SolidWorks.Interop.sldworks;
using SolidWorks.Interop.swpublished;

namespace SharedCopper.SolidWorks
{
    /// <summary>
    /// Automation surface for scripts and tests. Reach it from outside with
    /// ISldWorks.GetAddInObject("{E5585E12-E2B2-4AEB-9C42-34F49A88D881}") and late binding.
    /// </summary>
    [ComVisible(true)]
    [Guid("E9F01EAF-C48A-4412-BE6B-4D9102181B47")]
    [InterfaceType(ComInterfaceType.InterfaceIsDual)]
    public interface ISharedCopperAutomation
    {
        /// <summary>Add-in version and the SolidWorks revision it is running in.</summary>
        string Ping();
    }

    /// <summary>
    /// The add-in SolidWorks loads. It implements ISwAddin itself, with the interop types embedded, rather than
    /// deriving from xCAD's SwAddInEx: xCAD is built against one SolidWorks interop version (34.1 for xCAD 0.8.3),
    /// and SolidWorks keeps its own, newer copy beside SLDWORKS.exe with no GAC entry or publisher policy, so
    /// .NET finds that copy first and refuses it as the wrong version. A class deriving from xCAD's would fail to
    /// load before any of our code ran. So the static constructor first hands any SolidWorks interop request the
    /// copy SolidWorks has, and only then is xCAD used (XCadBridge).
    /// </summary>
    [ComVisible(true)]
    [Guid(ClassId)]
    [ProgId(ProgIdName)]
    [ClassInterface(ClassInterfaceType.None)]
    [ComDefaultInterface(typeof(ISharedCopperAutomation))]
    public class AddIn : ISwAddin, ISharedCopperAutomation
    {
        public const string ClassId = "E5585E12-E2B2-4AEB-9C42-34F49A88D881";
        public const string ProgIdName = "SharedCopper.SolidWorks.AddIn";

        static AddIn()
        {
            AppDomain.CurrentDomain.AssemblyResolve += Resolve;
        }

        /// <summary>SolidWorks interop, any version: the one already loaded, else the one beside the host exe.</summary>
        static Assembly Resolve(object sender, ResolveEventArgs e)
        {
            var name = new AssemblyName(e.Name).Name;
            var here = Path.GetDirectoryName(typeof(AddIn).Assembly.Location);
            if (!name.StartsWith("SolidWorks.Interop.", StringComparison.OrdinalIgnoreCase))
            {
                // SolidWorks loads the add-in on its own (LoadFile), so its dependencies (xCAD, WebView2) aren't
                // probed beside it: they are served from the add-in's folder
                var mine = Path.Combine(here, name + ".dll");
                if (File.Exists(mine)) return Assembly.LoadFrom(mine);
                Log.Info($"unresolved assembly {e.Name} (for {e.RequestingAssembly?.GetName().Name})");
                return null;
            }
            var loaded = AppDomain.CurrentDomain.GetAssemblies().FirstOrDefault(a => string.Equals(a.GetName().Name, name, StringComparison.OrdinalIgnoreCase));
            if (loaded != null) return loaded;
            foreach (var dir in new[]
            {
                Path.GetDirectoryName(System.Diagnostics.Process.GetCurrentProcess().MainModule.FileName),
                here,
            })
            {
                var f = Path.Combine(dir, name + ".dll");
                if (File.Exists(f)) return Assembly.LoadFrom(f);
            }
            Log.Info($"no {name} for {e.RequestingAssembly?.GetName().Name}");
            return null;
        }

        public AddIn()
        {
            Log.Info($"created in {System.Diagnostics.Process.GetCurrentProcess().ProcessName}");
        }

        ISldWorks _sw;
        object _view;
        Ui.TaskPane _pane;

        public bool ConnectToSW(object ThisSW, int Cookie)
        {
            Sync.SwBoard.Trace = Diagnostics.Step;
            Diagnostics.FindCrash();
            try
            {
                _sw = (ISldWorks)ThisSW;
                Diagnostics.Sw = _sw;
                // What GetAddInObject hands out (scripts, tests)
                _sw.SetAddinCallbackInfo2(0, this, Cookie);
                Log.Info($"connect: SolidWorks {_sw.RevisionNumber()}, add-in {Version} {Revision}");
            }
            catch (Exception ex)
            {
                Diagnostics.Fail("starting in SolidWorks", ex);
                throw;
            }
            try { Log.Info("xCAD: " + XCadBridge.Describe(ThisSW)); }
            catch (Exception ex) { Log.Info("xCAD: " + ex.Message); }
            try
            {
                // The task pane: a WinForms control hosting WebView2, shown in a SolidWorks task pane view by its window
                var view = _sw.CreateTaskpaneView2("", "SharedCopper");
                _pane = new Ui.TaskPane(_sw);
                _pane.CreateControl();
                view.DisplayWindowFromHandlex64(_pane.Handle.ToInt64());
                _view = view;
            }
            catch (Exception ex)
            {
                Diagnostics.Fail("opening the task pane", ex);
            }
            return true;
        }

        public bool DisconnectFromSW()
        {
            try
            {
                (_view as ITaskpaneView)?.DeleteView();
                _pane?.Dispose();
            }
            catch (Exception ex)
            {
                Log.Info("disconnect: " + ex.Message);
            }
            _view = null;
            _pane = null;
            _sw = null;
            Diagnostics.Sw = null;
            GC.Collect();
            GC.WaitForPendingFinalizers();
            Log.Info("disconnect");
            return true;
        }

        public string Ping() => $"SharedCopper {Version} in SolidWorks {_sw?.RevisionNumber()}";

        internal static string Version => typeof(AddIn).Assembly.GetName().Version.ToString(3);

        /// <summary>The git revision it was built from (build.ps1).</summary>
        internal static string Revision => typeof(AddIn).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion;
    }
}
