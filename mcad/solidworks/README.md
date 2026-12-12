# SharedCopper for SolidWorks

A SolidWorks add-in for two-way ECAD-MCAD sync with SharedCopper over IDX 4.5.
See `plans/mcad-sync.md` for the goal and `docs/design/idx-reference.md` for the dialect.

Built on .NET Framework 4.8, COM and [xCAD.NET](https://xcad.net) 0.8.3 (MIT).

## Supported SolidWorks

The add-in embeds the interop types it uses (from `api\redist` of the local
install), so one build serves several SolidWorks versions. Target: this year's
and last year's release. Tested on SolidWorks 2026 SP4.1 (revision 34.4.1).

## Build

Needs MSBuild 17 (Visual Studio 2022 or its free Build Tools) and Python 3. It
does not need a .NET SDK or the .NET Framework 4.8 targeting pack:
`tools/restore.py` fetches the 4.8 reference assemblies, xCAD.NET and WebView2
from nuget.org into `packages/`.

```powershell
.\build.ps1              # Debug; .\build.ps1 Release
```

Output: `bin\Debug\SharedCopper.SolidWorks.dll`, and the test harness in `bin\harness\`.
Building against another SolidWorks install: `/p:SwApiRedist=<install>\api\redist\`.

## Register

SolidWorks only loads add-ins listed in `HKLM\SOFTWARE\SolidWorks\AddIns`; it has
no per-user list. So registration has two parts:

| Who | What | Command |
| --- | --- | --- |
| Admin, once per machine | List the add-in (title and description only) | `tools\register.ps1 -Machine` (elevated) |
| Each user, no admin | COM class in `HKCU\Software\Classes`, load-at-startup flag | `tools\register.ps1` |

`-NoStartup` registers without loading at startup (turn it on in Tools > Add-Ins).

Unregister: `tools\register.ps1 -Unregister` (this user), plus `-Machine` from an
elevated shell to remove the machine-wide entry.

## Test in a hidden SolidWorks

```powershell
bin\harness\Debug\SwHarness.exe smoke bin\Debug\SharedCopper.SolidWorks.dll
```

Starts SolidWorks through COM (no window), loads the add-in, calls it, unloads
it and exits SolidWorks. It refuses to run while SolidWorks is open, since COM
would attach to that session. A COM-started SolidWorks loads no startup add-ins,
so the harness loads it explicitly.

Log: `%LOCALAPPDATA%\SharedCopper\SolidWorks\addin.log`.
