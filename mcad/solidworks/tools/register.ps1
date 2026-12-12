<#
.SYNOPSIS
  Register the SharedCopper add-in with SolidWorks.
.DESCRIPTION
  Per user, no admin:
    - the build copied to %LOCALAPPDATA%\SharedCopper\SolidWorks\addin (SolidWorks
      didn't load the add-in from a deep build folder under a dot folder,
      C:\Users\...\.t3\scratch\...; from a plain folder it does);
    - COM class in HKCU\Software\Classes (RegAsm /regfile output, redirected
      from HKEY_CLASSES_ROOT; RegAsm writes a file, not the registry);
    - load-at-startup flag in HKCU\Software\SolidWorks\AddInsStartup.
  Machine-wide, admin, once per machine (-Machine, from an elevated shell):
    - HKLM\SOFTWARE\SolidWorks\AddIns\{clsid}. SolidWorks only loads add-ins
      listed there; it has no per-user list (checked on SolidWorks 2026 SP4.1).
      The entry holds only a title and description, so it can stay when the
      DLL moves or a user unregisters.
  Works in Windows PowerShell 5.1 and PowerShell 7.
.EXAMPLE
  tools\register.ps1                  # this user: install the Release build, COM class, load at startup
  tools\register.ps1 -Configuration Debug   # install the Debug build instead
  tools\register.ps1 -InPlace         # register the build where it is (not copied)
  tools\register.ps1 -NoStartup       # this user, load only from Tools > Add-Ins
  tools\register.ps1 -Machine         # elevated, once: list the add-in in SolidWorks
  tools\register.ps1 -Unregister      # remove this user's keys
  tools\register.ps1 -Unregister -Machine   # elevated: also remove the machine entry
#>
param(
  [ValidateSet('Release', 'Debug')] [string] $Configuration = 'Release',
  [string] $Dll = (Join-Path $PSScriptRoot "..\bin\$Configuration\SharedCopper.SolidWorks.dll"),
  [string] $InstallDir = (Join-Path $env:LOCALAPPDATA 'SharedCopper\SolidWorks\addin'),
  [switch] $InPlace,
  [switch] $NoStartup,
  [switch] $Machine,
  [switch] $Unregister
)
$ErrorActionPreference = 'Stop'

$clsid = '{E5585E12-E2B2-4AEB-9C42-34F49A88D881}'
$progId = 'SharedCopper.SolidWorks.AddIn'
$machineKey = "HKLM:\SOFTWARE\SolidWorks\AddIns\$clsid"
$startupKey = "HKCU:\Software\SolidWorks\AddInsStartup\$clsid"

if ($Machine) {
  $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole('Administrators')
  if (-not $admin) { throw '-Machine needs an elevated (Run as administrator) shell' }
  if ($Unregister) {
    if (Test-Path $machineKey) { Remove-Item $machineKey -Recurse -Force; "removed $machineKey" }
  } else {
    New-Item $machineKey -Force | Out-Null
    Set-ItemProperty $machineKey '(default)' 0 -Type DWord
    Set-ItemProperty $machineKey 'Title' 'SharedCopper'
    Set-ItemProperty $machineKey 'Description' 'Two-way ECAD-MCAD sync with SharedCopper over IDX 4.5'
    "listed in $machineKey"
  }
}

if ($Unregister) {
  foreach ($k in "HKCU:\Software\Classes\CLSID\$clsid", "HKCU:\Software\Classes\$progId", $startupKey) {
    if (Test-Path $k) { Remove-Item $k -Recurse -Force; "removed $k" }
  }
  return
}

if (-not (Test-Path $Dll)) { throw "no add-in build at ${Dll}: build it first (.\build.ps1 $Configuration), or pass -Dll" }
$Dll = (Resolve-Path $Dll).Path
if (-not $InPlace) {
  # The add-in and what it loads beside it (xCAD, WebView2 and its native loader)
  New-Item $InstallDir -ItemType Directory -Force | Out-Null
  Get-ChildItem (Split-Path $Dll) -File | Where-Object { $_.Extension -in '.dll', '.pdb', '.xml' } | Copy-Item -Destination $InstallDir -Force
  $Dll = Join-Path $InstallDir (Split-Path $Dll -Leaf)
}
$regasm = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\RegAsm.exe"
$tmp = Join-Path ([IO.Path]::GetTempPath()) "sharedcopper-addin-$PID.reg"

# Run a native tool; its exit code decides. Windows PowerShell 5.1 turns a native tool's stderr into an error
# record under 'Stop' (RegAsm warns on stderr, reg.exe reports success there), so 'Stop' is off around the call.
function Invoke-Native([string] $what, [scriptblock] $call) {
  $ErrorActionPreference = 'Continue'
  $out = & $call 2>&1 | ForEach-Object { "$_" }
  if ($LASTEXITCODE) { throw "$what failed ($LASTEXITCODE): $($out -join "`n")" }
}

# /codebase on an unsigned assembly warns (RA0000); harmless for a per-user add-in.
Invoke-Native 'RegAsm' { & $regasm /nologo /codebase "/regfile:$tmp" $Dll }
(Get-Content $tmp -Raw) -replace '\[HKEY_CLASSES_ROOT\\', '[HKEY_CURRENT_USER\Software\Classes\' | Set-Content $tmp -Encoding Unicode
Invoke-Native 'reg import' { reg.exe import $tmp }
Remove-Item $tmp

New-Item $startupKey -Force | Out-Null
Set-ItemProperty $startupKey '(default)' ([int](-not $NoStartup)) -Type DWord
"registered $Dll for $env:USERNAME"
if (-not (Test-Path $machineKey)) {
  Write-Warning "SolidWorks will not load the add-in until it is listed machine-wide: run 'tools\register.ps1 -Machine' once from an elevated shell."
}
