<#
.SYNOPSIS
  A problem report for when the SharedCopper add-in doesn't load in SolidWorks at all.
.DESCRIPTION
  When the task pane works, use its "Report a problem" instead. This writes a zip with:
    - report.txt: the SolidWorks releases installed, Windows, .NET and WebView2 versions, how the add-in is registered
      and which files it has, and what Windows logged about SolidWorks crashing in the last 14 days;
    - addin.log, addin.1.log: the add-in's log.
  Folder paths, your Windows user name and the computer's name are taken out; board and file names stay. It changes
  nothing and sends nothing: look through the zip, then pass it on. Needs no admin rights. Works in Windows PowerShell
  5.1 and PowerShell 7.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\report.ps1
  tools\report.ps1 -Out C:\somewhere\report.zip
#>
param([string] $Out = (Join-Path (Get-Location) "sharedcopper-report-$(Get-Date -Format 'yyyy-MM-dd-HHmm').zip"))
$ErrorActionPreference = 'Stop'
if (Test-Path -LiteralPath $Out) { throw "$Out exists: pass another -Out" }

$clsid = '{E5585E12-E2B2-4AEB-9C42-34F49A88D881}'
$data = Join-Path $env:LOCALAPPDATA 'SharedCopper\SolidWorks'

# As src/Report.cs's Redactor: a path keeps its file name only
function Hide([string] $text) {
  $text = [regex]::Replace($text, '(?:\b[A-Za-z]:|\\\\[^\\/:*?"<>|\r\n]+)[\\/]+(?:[^\\/:*?"<>|\r\n]+[\\/]+)*', '<folder>\')
  foreach ($n in @(@($env:USERNAME, '<user>'), @((Split-Path $env:USERPROFILE -Leaf), '<user>'), @($env:COMPUTERNAME, '<computer>'))) {
    if ($n[0]) { $text = [regex]::Replace($text, "(?<!\w)$([regex]::Escape($n[0]))(?!\w)", $n[1], 'IgnoreCase') }
  }
  $text
}

$lines = New-Object System.Collections.Generic.List[string]
# One section; a part that can't be read says why, and the rest still comes
function Section([string] $title, [scriptblock] $body) {
  $lines.Add("== $title")
  try { foreach ($l in @(& $body)) { $lines.Add("$l") } } catch { $lines.Add("failed: $($_.Exception.Message)") }
  $lines.Add('')
}
function Version([string] $path) { if (Test-Path -LiteralPath $path) { (Get-Item -LiteralPath $path).VersionInfo.FileVersion } else { 'missing' } }
function Key([string] $path) {
  if (-not (Test-Path -LiteralPath $path)) { return "$path : missing" }
  $k = Get-Item -LiteralPath $path
  "$path : " + (@($k.GetValueNames() | ForEach-Object { "$(if ($_) { $_ } else { '(default)' }) = $($k.GetValue($_))" }) -join '; ')
}

Section 'Windows' {
  $w = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
  # (The registry calls Windows 11 "Windows 10")
  $name = if ([int]$w.CurrentBuildNumber -ge 22000) { $w.ProductName -replace '^Windows 10', 'Windows 11' } else { $w.ProductName }
  "$name $($w.DisplayVersion) (build $($w.CurrentBuildNumber).$($w.UBR)), $((Get-Culture).Name)"
  $n = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full'
  ".NET Framework $($n.Version) (release $($n.Release))"
}
Section 'WebView2' {
  $id = '{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
  $found = foreach ($k in "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\$id", "HKCU:\Software\Microsoft\EdgeUpdate\Clients\$id") {
    if (Test-Path -LiteralPath $k) { (Get-ItemProperty -LiteralPath $k).pv }
  }
  if ($found) { $found } else { 'not installed' }
}
Section 'SolidWorks installed' {
  $found = Get-ChildItem 'HKLM:\SOFTWARE\SolidWorks' | Where-Object { $_.PSChildName -match '^SOLIDWORKS \d{4}$' } | ForEach-Object {
    $folder = (Get-ItemProperty "$($_.PSPath)\Setup" -ErrorAction SilentlyContinue).'SolidWorks Folder'
    "$($_.PSChildName): $(if ($folder) { "SLDWORKS.exe $(Version (Join-Path $folder 'SLDWORKS.exe')), interop $(Version (Join-Path $folder 'SolidWorks.Interop.sldworks.dll'))" } else { 'no folder' })"
  }
  if ($found) { $found } else { 'none' }
}
Section 'Add-in registered' {
  Key "HKLM:\SOFTWARE\SolidWorks\AddIns\$clsid"
  Key "HKCU:\Software\SolidWorks\AddInsStartup\$clsid"
  Key "HKCU:\Software\Classes\CLSID\$clsid\InprocServer32"
  Key "HKLM:\SOFTWARE\Classes\CLSID\$clsid\InprocServer32"
}
Section 'Add-in files' {
  $addin = Join-Path $data 'addin'
  if (Test-Path -LiteralPath $addin) {
    Get-ChildItem -LiteralPath $addin -File | ForEach-Object {
      # A file from the web Windows still blocks doesn't load
      $blocked = Get-Item -LiteralPath $_.FullName -Stream Zone.Identifier -ErrorAction SilentlyContinue
      "$($_.Name) $($_.VersionInfo.FileVersion) $($_.VersionInfo.ProductVersion) $($_.Length) bytes$(if ($blocked) { ' BLOCKED' })"
    }
  } else { 'none installed' }
}
Section 'SolidWorks crashes Windows logged (14 days)' {
  $since = (Get-Date).AddDays(-14)
  $events = Get-WinEvent -FilterHashtable @{ LogName = 'Application'; ProviderName = 'Application Error', '.NET Runtime', 'Windows Error Reporting'; StartTime = $since } -ErrorAction SilentlyContinue |
    Where-Object { $_.Message -match 'sldworks' } | Select-Object -First 20
  if ($events) { $events | ForEach-Object { "$($_.TimeCreated.ToString('yyyy-MM-dd HH:mm:sszzz')) $($_.ProviderName) $($_.Id)"; $_.Message; '' } } else { 'none' }
}

Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::Open($Out, 'Create')
try {
  function Put([string] $name, [string] $text) {
    $w = New-Object IO.StreamWriter($zip.CreateEntry($name).Open(), (New-Object Text.UTF8Encoding($false)))
    try { $w.Write((Hide $text)) } finally { $w.Dispose() }
  }
  Put 'report.txt' ($lines -join "`r`n")
  foreach ($log in 'addin.log', 'addin.1.log') {
    $f = Join-Path $data $log
    if (Test-Path -LiteralPath $f) { Put $log ([IO.File]::ReadAllText($f)) }
  }
} finally { $zip.Dispose() }
"Wrote $Out"
'Nothing was sent. Look through it, then give it to the people who run your SharedCopper server, or attach it to an issue'
'at https://github.com/SharedCopper/sharedcopper/issues (issues there are public).'
