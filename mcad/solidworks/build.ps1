<#
.SYNOPSIS
  Restore packages and build the SharedCopper SolidWorks add-in and its test harness.
.DESCRIPTION
  Needs MSBuild 17 (Visual Studio 2022 or its Build Tools) and Python 3.
  Does not need a .NET SDK or the .NET Framework 4.8 targeting pack.
#>
param([ValidateSet('Debug', 'Release')] [string] $Configuration = 'Debug')
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

python -I tools/restore.py
if ($LASTEXITCODE) { throw 'package restore failed' }

$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$msbuild = & $vswhere -latest -products * -requires Microsoft.Component.MSBuild -find 'MSBuild\**\Bin\MSBuild.exe' | Select-Object -First 1
if (-not $msbuild) { throw 'MSBuild not found: install Visual Studio 2022 or its Build Tools' }

# What the add-in says of its build in a problem report
$revision = git rev-parse --short HEAD
if ($LASTEXITCODE) { throw 'no git revision: build from a git checkout' }
if (git status --porcelain -- src) { $revision += '-changed' }

foreach ($proj in 'src\SharedCopper.SolidWorks.csproj', 'test\SwHarness\SwHarness.csproj') {
  & $msbuild $proj -nologo -v:minimal "-p:Configuration=$Configuration" "-p:ScRevision=$revision"
  if ($LASTEXITCODE) { throw "build failed: $proj" }
}
