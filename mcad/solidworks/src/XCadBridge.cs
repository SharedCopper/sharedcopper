using System.Runtime.CompilerServices;
using Xarial.XCad.SolidWorks;

namespace SharedCopper.SolidWorks
{
    /// <summary>
    /// The add-in's xCAD.NET side: SolidWorks wrapped as an xCAD application. Kept apart from AddIn, and never
    /// inlined, so that xCAD loads only after AddIn's resolver can give it SolidWorks' own interop.
    /// </summary>
    internal static class XCadBridge
    {
        [MethodImpl(MethodImplOptions.NoInlining)]
        public static string Describe(object sw)
        {
            var app = SwApplicationFactory.FromPointer((global::SolidWorks.Interop.sldworks.ISldWorks)sw);
            return $"{app.Version} ({app.Sw.RevisionNumber()})";
        }
    }
}
