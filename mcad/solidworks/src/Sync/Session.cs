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
        public static ServerLink LinkOf(SwBoard b)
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
        public static string Pull(SwBoard b, string by, bool again = false)
        {
            using (var server = LinkOf(b))
            {
                var m = server.Pull(by, again).GetAwaiter().GetResult();
                if (m == null) return "In sync: nothing changed on the board.";
                return ApplyAndAnswer(b, server, m.Text, by);
            }
        }

        /// <summary>The board's proposal (a pull's), applied in place and answered. Returns what happened.</summary>
        public static string ApplyAndAnswer(SwBoard b, ServerLink server, string text, string by)
        {
            var answer = b.Apply(IdxReader.Read(text), by);
            var (yes, no) = server.Answer(answer).GetAwaiter().GetResult();
            b.Save();
            foreach (var l in b.InPlace) Log.Info("in place: " + l);
            foreach (var l in b.Log) Log.Info("board: " + l);
            return $"Applied the board's changes: {yes} accepted{(no > 0 ? $", {no} refused ({string.Join("; ", b.Log)})" : "")}.";
        }

        /// <summary>
        /// SolidWorks' changes, sent: the copper and keepouts SolidWorks made as their own proposal (the board takes
        /// those at once), everything else as another, for the board's people to review. Returns what the server
        /// made of each.
        /// </summary>
        public static string Send(SwBoard b, string by, string comment)
        {
            var proposals = b.ProposeSplit(by, string.IsNullOrWhiteSpace(comment) ? null : comment.Trim());
            if (proposals.Count == 0) return "Nothing to send: SolidWorks matches the board.";
            var said = new List<string>();
            using (var server = LinkOf(b))
                foreach (var (text, id, _) in proposals)
                {
                    ServerLink.Proposed r;
                    try { r = server.Propose(text).GetAwaiter().GetResult(); }
                    catch (Exception)
                    {
                        NotSent(b, id);
                        throw;
                    }
                    said.Add(Sent(b, id, r));
                }
            return string.Join(". ", said) + ".";
        }

        /// <summary>Proposal @id reached the server as its message r.N: waiting for the board's answer. Returns what the server made of it.</summary>
        public static string Sent(SwBoard b, string id, ServerLink.Proposed r)
        {
            var p = b.State.Pending.FirstOrDefault(x => x.Id == id);
            if (p != null) p.ServerN = r.N;
            b.Save();
            var refused = r.Lines.Where(l => !l.Ok).ToList();
            return (r.Applied is var (yes, no) ? $"Sent {r.Lines.Count} change(s): applied on the board ({yes} accepted{(no > 0 ? $", {no} refused" : "")})" : $"Sent {r.Lines.Count} change(s) for review") +
                   (refused.Count > 0 ? $"; the board can't take {refused.Count}: {string.Join("; ", refused.Select(l => $"{l.What} ({l.Why})"))}" : "");
        }

        /// <summary>Proposal @id didn't reach the server: not waiting for an answer either (sent again with the next change).</summary>
        public static void NotSent(SwBoard b, string id)
        {
            b.State.Pending.RemoveAll(x => x.Id == id);
            b.Save();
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
