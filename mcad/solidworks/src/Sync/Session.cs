using System;
using System.Collections.Generic;
using System.Linq;
using SharedCopper.SolidWorks.Idx;
using SharedCopper.SolidWorks.Net;

namespace SharedCopper.SolidWorks.Sync
{
    /// <summary>
    /// What the task pane's buttons do with a board linked to a SharedCopper server: link and import the baseline,
    /// pull the board's changes (applied, then answered), send SolidWorks' changes, and take the board's answers.
    /// Offline, the same steps go through .idx files (SwBoard.Apply, SwBoard.Propose).
    /// </summary>
    public static class Session
    {
        static ServerLink LinkOf(SwBoard b)
        {
            var link = b.State.Link ?? throw new InvalidOperationException("this board isn't linked to a SharedCopper server");
            var code = LinkCodes.Load(link) ?? throw new InvalidOperationException("no link code saved for this board on this computer: link it again");
            return new ServerLink(link, code);
        }

        /// <summary>A new board in @folder from the server's baseline; the link code is kept for this Windows user.</summary>
        public static SwBoard LinkAndImport(object sw, string link, string code, string folder, string name, string by, IEnumerable<string> modelFolders = null)
        {
            using (var server = new ServerLink(link, code))
            {
                var m = server.Baseline(by).GetAwaiter().GetResult();
                var board = SwBoard.Create(sw, folder, name, IdxReader.Read(m.Text), modelFolders);
                board.State.Link = server.Link;
                LinkCodes.Save(server.Link, code);
                board.Save();
                return board;
            }
        }

        /// <summary>The board's changes since SolidWorks' model, applied and answered (per transaction). Returns what happened.</summary>
        public static string Pull(SwBoard b, string by)
        {
            using (var server = LinkOf(b))
            {
                var m = server.Pull(by).GetAwaiter().GetResult();
                if (m == null) return "In sync: nothing changed on the board.";
                var msg = IdxReader.Read(m.Text);
                var answer = b.Apply(msg, by);
                var (yes, no) = server.Answer(answer).GetAwaiter().GetResult();
                b.Save();
                return $"Applied the board's changes: {yes} accepted{(no > 0 ? $", {no} refused ({string.Join("; ", b.Log)})" : "")}.";
            }
        }

        /// <summary>SolidWorks' changes, sent as a proposal for the board's people to review. Returns what the server made of each.</summary>
        public static string Send(SwBoard b, string by, string comment)
        {
            var text = b.Propose(by, string.IsNullOrWhiteSpace(comment) ? null : comment.Trim(), out var id);
            if (text == null) return "Nothing to send: SolidWorks matches the board.";
            using (var server = LinkOf(b))
            {
                var (n, lines) = server.Propose(text).GetAwaiter().GetResult();
                var p = b.State.Pending.First(x => x.Id == id);
                p.ServerN = n;
                b.Save();
                var refused = lines.Where(l => !l.Ok).ToList();
                return $"Sent {lines.Count} change(s) for review" +
                       (refused.Count > 0 ? $"; the board can't take {refused.Count}: {string.Join("; ", refused.Select(l => $"{l.What} ({l.Why})"))}" : "") + ".";
            }
        }

        /// <summary>The board's answers to our proposals, where someone has given one: accepted changes become agreed,
        /// refused ones are put back in SolidWorks.</summary>
        public static string TakeAnswers(SwBoard b)
        {
            var waiting = b.State.Pending.Where(p => p.ServerN > 0).ToList();
            if (waiting.Count == 0) return "No proposal is waiting for an answer.";
            var said = new List<string>();
            using (var server = LinkOf(b))
                foreach (var p in waiting)
                {
                    var m = server.AnswerTo(p.ServerN).GetAwaiter().GetResult();
                    if (m == null) { said.Add($"proposal {p.ServerN}: not answered yet"); continue; }
                    var (yes, no) = b.TakeAnswer(IdxReader.Read(m.Text));
                    said.Add($"proposal {p.ServerN}: {yes} accepted, {no} refused");
                }
            b.Save();
            return string.Join("; ", said) + ".";
        }
    }
}
