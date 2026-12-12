using System;
using System.IO;

namespace SharedCopper.SolidWorks.Harness
{
    /// <summary>
    /// Drives add-ins in a hidden SolidWorks.
    ///   SwHarness smoke &lt;add-in dll&gt;             load ours, ping it, unload
    ///   SwHarness tryload &lt;dll&gt; &lt;{clsid}&gt;      load any add-in, report whether it appeared
    ///   SwHarness chiral &lt;out.step&gt;             the bottom-side check's L-shaped part
    /// A SolidWorks started through COM loads no startup add-ins, so these load explicitly.
    /// </summary>
    internal static class Program
    {
        private const string AddInId = "{E5585E12-E2B2-4AEB-9C42-34F49A88D881}";

        private static int Main(string[] args)
        {
            try
            {
                switch (args.Length > 0 ? args[0] : "")
                {
                    case "smoke": return Smoke(Path.GetFullPath(args[1]));
                    case "tryload": return TryLoad(Path.GetFullPath(args[1]), args[2]);
                    case "chiral":
                        using (var sw = new HiddenSolidWorks()) Fixtures.ChiralPart(sw.Sw, args[1]);
                        Console.WriteLine("wrote " + args[1]);
                        return 0;
                    default:
                        Console.Error.WriteLine("usage: SwHarness smoke <add-in dll> | tryload <dll> <{clsid}>");
                        return 2;
                }
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine(ex);
                return 1;
            }
        }

        private static int TryLoad(string dll, string clsid)
        {
            using (var sw = new HiddenSolidWorks())
            {
                var r = sw.Sw.LoadAddIn(dll);
                var loaded = sw.Sw.GetAddInObject(clsid) != null;
                Console.WriteLine($"LoadAddIn = {r}, loaded={loaded}");
                if (loaded) sw.Sw.UnloadAddIn(dll);
                return loaded ? 0 : 1;
            }
        }

        private static int Smoke(string dll)
        {
            using (var sw = new HiddenSolidWorks())
            {
                Console.WriteLine($"SolidWorks {sw.Sw.RevisionNumber()} PID {sw.ProcessId}, visible={sw.Sw.Visible}");

                // LoadAddIn returns 0 even when SolidWorks does not know the add-in,
                // so success is judged by GetAddInObject.
                var load = sw.Sw.LoadAddIn(dll);
                dynamic addIn = sw.Sw.GetAddInObject(AddInId);
                Console.WriteLine($"LoadAddIn: {load}, loaded={addIn != null}");
                if (addIn == null)
                {
                    Console.WriteLine("not loaded: is HKLM\\SOFTWARE\\SolidWorks\\AddIns\\" + AddInId + " present? (see README)");
                    return 1;
                }
                Console.WriteLine($"Ping: {addIn.Ping()}");

                var unload = sw.Sw.UnloadAddIn(dll);
                var gone = sw.Sw.GetAddInObject(AddInId) == null;
                Console.WriteLine($"UnloadAddIn: {unload}, unloaded={gone}");
                return unload == 0 && gone ? 0 : 1;
            }
        }
    }
}
