using System;
using System.IO;

namespace SharedCopper.SolidWorks
{
    /// <summary>Plain-text log in %LOCALAPPDATA%\SharedCopper\SolidWorks\addin.log.</summary>
    internal static class Log
    {
        private static readonly object Gate = new object();

        public static string Folder { get; } = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "SharedCopper", "SolidWorks");

        public static void Info(string message) => Write("info", message);

        public static void Error(string message, Exception ex = null) =>
            Write("error", ex == null ? message : $"{message}: {ex}");

        private static void Write(string level, string message)
        {
            try
            {
                lock (Gate)
                {
                    Directory.CreateDirectory(Folder);
                    File.AppendAllText(Path.Combine(Folder, "addin.log"),
                        $"{DateTime.Now:yyyy-MM-dd HH:mm:ss} {level} {message}{Environment.NewLine}");
                }
            }
            catch
            {
                // Logging must never take SolidWorks down.
            }
        }
    }
}
