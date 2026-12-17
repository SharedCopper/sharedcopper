using System;
using System.Collections.Generic;
using System.Threading.Tasks;

namespace SharedCopper.SolidWorks.Ecad
{
    /// <summary>
    /// A board's link to the ECAD side (plans/mcad-sync.md step 7): everything the add-in asks of it. SharedCopperLink is
    /// the one implementation; another ECAD (KiCad on this computer) would be a second one, chosen in EcadLinks. Nothing
    /// outside an implementation knows about URLs, link codes or HTTP: the rest of the add-in keeps only Address, as the
    /// board's name for its link. Messages are IDX files both ways.
    /// </summary>
    public interface IEcadLink : IDisposable
    {
        /// <summary>What the board's sync state keeps to find this link again (EcadLinks.Open). Not a secret: the state
        /// sits beside the assembly, which people share.</summary>
        string Address { get; }
        /// <summary>Where the board is, as a person would name it ("app.sharedcopper.com").</summary>
        string Host { get; }

        /// <summary>The whole board: the add-in takes it as its model.</summary>
        Task<EcadMessage> Baseline(string by);
        /// <summary>
        /// The board's changes since our model, as its proposal (null: none). What we refused is left out while it stays
        /// as refused; @again offers it again (a person pulling by hand, after freeing a part).
        /// </summary>
        Task<EcadMessage> Pull(string by, bool again = false);
        /// <summary>Our answer to the board's newest proposal. Returns how many changes the board noted each way.</summary>
        Task<(int accepted, int rejected)> Answer(string idx);
        /// <summary>Our proposal, for the board's review (or applied at once, when it is only our own copper and keepouts).</summary>
        Task<EcadProposed> Propose(string idx);
        /// <summary>The board's answer to our proposal @n, once there is one (null: not yet).</summary>
        Task<EcadMessage> AnswerTo(int n);
        /// <summary>The board's events, not started yet.</summary>
        IEcadEvents Events();

        /// <summary>Whether problem reports can go through this link (throws: they can't), and whether a copy can go on to
        /// the SharedCopper developers.</summary>
        Task<bool> ReportSettings();
        /// <summary>A problem report its user chose to send. Returns the reference for it.</summary>
        Task<string> Report(string submit, byte[] zip);
        /// <summary>Whether the SharedCopper developers run the other end themselves.</summary>
        bool RunByDevelopers { get; }

        /// <summary>Whether this board syncs live on this computer (the task pane's switch).</summary>
        bool Live { get; set; }
        /// <summary>Keeps what opening this link again needs, for this Windows user.</summary>
        void Remember();
        /// <summary>Forgets it: the link is no use any more.</summary>
        void Forget();
    }

    /// <summary>
    /// A board's events: hello {seq, model, waiting} on each connection (no replay: pull once on it), board {seq}, answer
    /// {n, accepted, rejected}, and unlinked {}, after which it stops. It reconnects on its own. Callbacks come on any thread.
    /// </summary>
    public interface IEcadEvents : IDisposable
    {
        Action<EcadEvent> OnEvent { get; set; }
        /// <summary>connected, reconnecting (with why and the wait), stopped (with why).</summary>
        Action<string, string> OnState { get; set; }
        /// <summary>The wait before reconnect attempt n (1, 2, ...).</summary>
        Func<int, TimeSpan> Backoff { get; set; }
        void Start();
    }

    public sealed class EcadEvent
    {
        public string Name;
        public Dictionary<string, object> Data;
        public int Int(string k) => Data != null && Data.TryGetValue(k, out var v) && v != null ? Convert.ToInt32(v) : 0;
    }

    /// <summary>An IDX message and the board's number for it.</summary>
    public sealed class EcadMessage
    {
        public int N;
        public string Text;
    }

    /// <summary>What the board made of our proposal.</summary>
    public sealed class EcadProposed
    {
        /// <summary>One change of it, as the board read it.</summary>
        public sealed class Line
        {
            public string What;
            public bool Ok;
            public string Why;
        }

        /// <summary>The board's number for it (what AnswerTo takes).</summary>
        public int N;
        public List<Line> Lines;
        /// <summary>Applied at once: how many went in.</summary>
        public (int accepted, int rejected)? Applied;
    }

    /// <summary>Links to boards, whatever is at the other end.</summary>
    public static class EcadLinks
    {
        /// <summary>A link as a person gives it: from the board page, with its code. Remember it once it works.</summary>
        public static IEcadLink New(string link, string code) => new SharedCopperLink(link, code);

        /// <summary>The link a board's sync state names, as this Windows user linked it.</summary>
        public static IEcadLink Open(string address) =>
            TryOpen(address) ?? throw new InvalidOperationException(address == null ? "this board isn't linked to a SharedCopper server" : "no link code saved for this board on this computer: link it again");

        /// <summary>As Open; null when this user hasn't linked it here (or the link was removed).</summary>
        public static IEcadLink TryOpen(string address) => address == null ? null : SharedCopperLink.Remembered(address);

        /// <summary>IEcadLink.Host of a link that may not be openable here.</summary>
        public static string HostOf(string address) => SharedCopperLink.HostOf(address);
    }
}
