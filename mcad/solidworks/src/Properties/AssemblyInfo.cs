using System.Reflection;
using System.Runtime.InteropServices;

[assembly: AssemblyTitle("SharedCopper SolidWorks add-in")]
[assembly: AssemblyProduct("SharedCopper")]
[assembly: AssemblyVersion("0.3.0.0")]
[assembly: AssemblyFileVersion("0.3.0.0")]
// The git revision and the SolidWorks interop it was built with: obj\Build.cs (WriteBuild in the .csproj)
[assembly: ComVisible(false)]
[assembly: System.Runtime.CompilerServices.InternalsVisibleTo("SwHarness")]
