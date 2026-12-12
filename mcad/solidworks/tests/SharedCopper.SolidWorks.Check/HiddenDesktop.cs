// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Run this check again on a hidden desktop of the session: SOLIDWORKS, which it starts, inherits that desktop, so
// its splash and any dialog stay off the screen of whoever is using the machine.

using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace SharedCopper.SolidWorks.Check;

internal static class HiddenDesktop
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct StartupInfo
    {
        public int cb;
        public string? lpReserved;
        public string? lpDesktop;
        public string? lpTitle;
        public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
        public short wShowWindow, cbReserved2;
        public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInformation
    {
        public IntPtr hProcess, hThread;
        public int dwProcessId, dwThreadId;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr devmode, int flags, uint access, IntPtr sa);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool CloseDesktop(IntPtr h);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcess(string? app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string? dir, ref StartupInfo si, out ProcessInformation pi);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr h);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr h, uint ms);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr h, out uint code);

    private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern IntPtr GetThreadDesktop(int threadId);

    [DllImport("kernel32.dll")]
    private static extern int GetCurrentThreadId();

    [DllImport("user32.dll")]
    private static extern bool EnumDesktopWindows(IntPtr desktop, EnumWindowsProc fn, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hwnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);

    [DllImport("user32.dll")]
    private static extern int GetWindowThreadProcessId(IntPtr hwnd, out int pid);

    /// <summary>The visible windows on this thread's desktop: what a hung start is waiting on (a dialog nobody can see).</summary>
    public static string[] VisibleWindows()
    {
        var found = new System.Collections.Generic.List<string>();
        EnumDesktopWindows(GetThreadDesktop(GetCurrentThreadId()), (h, _) =>
        {
            if (!IsWindowVisible(h)) return true;
            var t = new StringBuilder(512);
            GetWindowText(h, t, t.Capacity);
            GetWindowThreadProcessId(h, out int pid);
            string proc;
            try
            {
                proc = Process.GetProcessById(pid).ProcessName;
            }
            catch (ArgumentException)
            {
                proc = "?";
            }
            found.Add($"{proc} ({pid}): '{t}'");
            return true;
        }, IntPtr.Zero);
        return found.ToArray();
    }

    /// <summary>The processes that own a window on this thread's desktop: only ours can, as it's hidden.</summary>
    public static int[] DesktopProcesses()
    {
        var pids = new System.Collections.Generic.HashSet<int>();
        EnumDesktopWindows(GetThreadDesktop(GetCurrentThreadId()), (h, _) =>
        {
            GetWindowThreadProcessId(h, out int pid);
            pids.Add(pid);
            return true;
        }, IntPtr.Zero);
        return pids.ToArray();
    }

    private const uint GenericAll = 0x10000000;
    private const uint CreateNoWindow = 0x08000000;

    private static string Quote(string a) => a.Length > 0 && !a.Any(c => char.IsWhiteSpace(c) || c == '"') ? a : "\"" + a.Replace("\"", "\\\"") + "\"";

    /// <summary>Run this program with @p args on a new hidden desktop, echo its log as it grows, and return its exit
    /// code.</summary>
    public static int Rerun(string[] args, string log)
    {
        string name = $"sharedcopper-check-{Process.GetCurrentProcess().Id}";
        var desk = CreateDesktop(name, IntPtr.Zero, IntPtr.Zero, 0, GenericAll, IntPtr.Zero);
        if (desk == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateDesktop");
        try
        {
            string exe = Process.GetCurrentProcess().MainModule!.FileName;
            var cmd = new StringBuilder(string.Join(" ", new[] { exe }.Concat(args).Concat(new[] { "--log", log }).Select(Quote)));
            var si = new StartupInfo { cb = Marshal.SizeOf<StartupInfo>(), lpDesktop = name };
            if (!CreateProcess(exe, cmd, IntPtr.Zero, IntPtr.Zero, false, CreateNoWindow, IntPtr.Zero, Directory.GetCurrentDirectory(), ref si, out var pi))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateProcess");
            CloseHandle(pi.hThread);
            Console.WriteLine($"running on hidden desktop {name} (pid {pi.dwProcessId}); log {log}");
            long shown = 0;
            void Echo()
            {
                if (!File.Exists(log)) return;
                using var f = new FileStream(log, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
                if (f.Length <= shown) return;
                f.Seek(shown, SeekOrigin.Begin);
                var buf = new byte[f.Length - shown];
                int n = f.Read(buf, 0, buf.Length);
                shown += n;
                Console.Write(Encoding.UTF8.GetString(buf, 0, n));
            }
            try
            {
                while (WaitForSingleObject(pi.hProcess, 1000) != 0) Echo();
                Thread.Sleep(200);
                Echo();
                if (!GetExitCodeProcess(pi.hProcess, out uint code)) throw new Win32Exception(Marshal.GetLastWin32Error(), "GetExitCodeProcess");
                return (int)code;
            }
            finally
            {
                CloseHandle(pi.hProcess);
            }
        }
        finally
        {
            CloseDesktop(desk);
        }
    }
}
