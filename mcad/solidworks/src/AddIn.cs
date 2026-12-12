using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Xarial.XCad.Base.Attributes;
using Xarial.XCad.SolidWorks;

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

    [ComVisible(true)]
    [Guid(AddIn.ClassId)]
    [ProgId(AddIn.ProgIdName)]
    [ClassInterface(ClassInterfaceType.None)]
    [ComDefaultInterface(typeof(ISharedCopperAutomation))]
    [Title("SharedCopper")]
    [Description("Two-way ECAD-MCAD sync with SharedCopper over IDX 4.5")]
    public class AddIn : SwAddInEx, ISharedCopperAutomation
    {
        public const string ClassId = "E5585E12-E2B2-4AEB-9C42-34F49A88D881";
        public const string ProgIdName = "SharedCopper.SolidWorks.AddIn";

        static AddIn()
        {
            AppDomain.CurrentDomain.AssemblyResolve += (s, e) =>
            {
                Log.Info($"unresolved assembly {e.Name} (for {e.RequestingAssembly?.GetName().Name})");
                return null;
            };
        }

        public AddIn()
        {
            Log.Info($"created in {System.Diagnostics.Process.GetCurrentProcess().ProcessName}");
        }

        private object _view;
        private Ui.TaskPane _pane;

        public override void OnConnect()
        {
            Log.Info($"connect: SolidWorks {Application.Sw.RevisionNumber()}, add-in {Version}");
            try
            {
                // The task pane: a WinForms control hosting WebView2, shown in a SolidWorks task pane view by its window
                var view = Application.Sw.CreateTaskpaneView2("", "SharedCopper");
                _pane = new Ui.TaskPane(Application.Sw);
                _pane.CreateControl();
                view.DisplayWindowFromHandlex64(_pane.Handle.ToInt64());
                _view = view;
            }
            catch (Exception ex)
            {
                Log.Info("connect: no task pane: " + ex);
            }
        }

        public override void OnDisconnect()
        {
            try
            {
                (_view as dynamic)?.DeleteView();
                _pane?.Dispose();
            }
            catch (Exception ex)
            {
                Log.Info("disconnect: " + ex.Message);
            }
            _view = null;
            _pane = null;
            Log.Info("disconnect");
        }

        public string Ping() => $"SharedCopper {Version} in SolidWorks {Application.Sw.RevisionNumber()}";

        internal static string Version => typeof(AddIn).Assembly.GetName().Version.ToString();
    }
}
