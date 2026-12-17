using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;

namespace SharedCopper.SolidWorks
{
    /// <summary>
    /// Plain-text log in %LOCALAPPDATA%\SharedCopper\SolidWorks\addin.log, one line each "time pid level message" (a
    /// message's own line breaks stay). Every line is on disk before the next SolidWorks call, so that it survives
    /// SolidWorks crashing. At MaxBytes it starts over, keeping the last one as addin.1.log.
    /// </summary>
    internal static class Log
    {
        private static readonly object Gate = new object();
        private const long MaxBytes = 5 << 20;
        private static readonly int Pid = Process.GetCurrentProcess().Id;

        /// <summary>The add-in's folder for this user (tests point it elsewhere).</summary>
        public static string Folder { get; set; } = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "SharedCopper", "SolidWorks");

        private static string Current => Path.Combine(Folder, "addin.log");
        private static string Previous => Path.Combine(Folder, "addin.1.log");

        public static void Info(string message) => Write("info", message);

        /// <summary>A step of the work in hand (Diagnostics.Step).</summary>
        public static void Step(string message) => Write("step", message);

        public static void Error(string message, Exception ex = null) =>
            Write("error", ex == null ? message : $"{message}: {ex}");

        private static void Write(string level, string message)
        {
            try
            {
                lock (Gate)
                {
                    Directory.CreateDirectory(Folder);
                    var f = new FileInfo(Current);
                    if (f.Exists && f.Length > MaxBytes)
                    {
                        File.Delete(Previous);
                        f.MoveTo(Previous);
                    }
                    File.AppendAllText(Current,
                        $"{DateTimeOffset.Now.ToString("yyyy-MM-dd HH:mm:ss.fffzzz", CultureInfo.InvariantCulture)} {Pid} {level} {message}{Environment.NewLine}");
                }
            }
            catch
            {
                // Logging must never take SolidWorks down.
            }
        }

        /// <summary>The log's last @bytes or so, whole lines, from both files.</summary>
        public static string Tail(int bytes)
        {
            lock (Gate)
            {
                var text = End(Current, bytes);
                var left = bytes - Encoding.UTF8.GetByteCount(text);
                return left > 1024 ? End(Previous, left) + text : text;
            }
        }

        private static string End(string path, int bytes)
        {
            if (!File.Exists(path)) return "";
            using (var s = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            {
                var cut = s.Length > bytes;
                if (cut) s.Seek(-bytes, SeekOrigin.End);
                using (var r = new StreamReader(s, Encoding.UTF8))
                {
                    if (cut) r.ReadLine();
                    return r.ReadToEnd();
                }
            }
        }

        /// <summary>The last @n lines process @pid logged.</summary>
        public static List<string> LinesOf(int pid, int n)
        {
            var mark = $" {pid} ";
            var lines = Tail(512 << 10).Split(new[] { "\r\n", "\n" }, StringSplitOptions.RemoveEmptyEntries)
                // "2026-12-17 09:00:00.000-08:00 1234 step ...": the pid follows the 29-character time
                .Where(l => l.Length > 29 + mark.Length && string.CompareOrdinal(l, 29, mark, 0, mark.Length) == 0).ToList();
            return lines.Skip(Math.Max(0, lines.Count - n)).ToList();
        }
    }
}
