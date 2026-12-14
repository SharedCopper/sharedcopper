using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace SharedCopper.SolidWorks.Net
{
    /// <summary>
    /// The board's events for this peer (plans/mcad-sync.md step 6): GET &lt;link&gt;/events with the link code as
    /// Bearer, a server-sent event stream. Events: hello {seq, model, waiting}, board {seq}, answer {n, accepted,
    /// rejected}, unlinked {}; ": ping" comments every 20 s. The stream reconnects with backoff (no replay: the add-in
    /// pulls once on each hello), and reconnects too when it hears nothing for a minute (a proxy that kept the
    /// connection but dropped the stream). It stops for good on unlinked (or 410: the link was removed while
    /// we weren't listening, heard as unlinked), when the server refuses the code, or when it doesn't know the link (404). Callbacks come on a thread-pool thread.
    /// </summary>
    public sealed class EventStream : IDisposable
    {
        public sealed class Event
        {
            public string Name;
            public Dictionary<string, object> Data;
            public int Int(string k) => Data != null && Data.TryGetValue(k, out var v) && v != null ? Convert.ToInt32(v) : 0;
        }

        readonly string _url;
        readonly HttpClient _http;
        CancellationTokenSource _cts;
        Task _run;

        public Action<Event> OnEvent = _ => { };
        /// <summary>connected, reconnecting (with why and the wait), stopped (with why): for the task pane.</summary>
        public Action<string, string> OnState = (_, __) => { };
        /// <summary>No bytes for this long (pings come every 20 s): the connection is taken as dead.</summary>
        public TimeSpan Silence = TimeSpan.FromSeconds(60);
        /// <summary>The wait before reconnect attempt @n (1, 2, ...): 1 s doubling to a minute, ±20%.</summary>
        public Func<int, TimeSpan> Backoff = n => TimeSpan.FromMilliseconds(Math.Min(60000, 1000 * Math.Pow(2, Math.Min(n - 1, 6))) * (0.8 + 0.4 * Jitter.NextDouble()));
        static readonly Random Jitter = new Random();

        public EventStream(string link, string code, HttpMessageHandler handler = null)
        {
            _url = link.TrimEnd('/') + "/events";
            _http = handler == null ? new HttpClient() : new HttpClient(handler);
            _http.Timeout = Timeout.InfiniteTimeSpan;
            _http.DefaultRequestHeaders.UserAgent.ParseAdd($"SharedCopper-SolidWorks/{Idx.IdxWriter.Version}");
            if (!string.IsNullOrWhiteSpace(code)) _http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", code.Trim());
        }

        public bool Running => _run != null && !_run.IsCompleted;

        public void Start()
        {
            if (Running) return;
            _cts = new CancellationTokenSource();
            var ct = _cts.Token;
            _run = Task.Run(() => Loop(ct));
        }

        public void Stop()
        {
            _cts?.Cancel();
            try { _run?.Wait(5000); } catch (AggregateException) { }
        }

        public void Dispose()
        {
            Stop();
            _http.Dispose();
        }

        async Task Loop(CancellationToken ct)
        {
            var attempt = 0;
            while (!ct.IsCancellationRequested)
            {
                string why;
                try
                {
                    var end = await Connect(ct, () => attempt = 0).ConfigureAwait(false);
                    if (end != null)
                    {
                        OnState("stopped", end);
                        return;
                    }
                    why = "the stream ended";
                }
                catch (Exception) when (ct.IsCancellationRequested)
                {
                    return;
                }
                catch (Exception ex)
                {
                    why = ex is HttpRequestException h ? h.InnerException?.Message ?? h.Message : ex.Message;
                }
                attempt++;
                var wait = Backoff(attempt);
                OnState("reconnecting", $"{why}; again in {Math.Max(1, (int)Math.Round(wait.TotalSeconds))} s");
                try { await Task.Delay(wait, ct).ConfigureAwait(false); }
                catch (TaskCanceledException) { return; }
            }
        }

        /// <summary>One connection, read to its end. Returns why to stop for good, or null to reconnect.</summary>
        async Task<string> Connect(CancellationToken ct, Action connected)
        {
            var req = new HttpRequestMessage(HttpMethod.Get, _url);
            req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("text/event-stream"));
            req.Headers.CacheControl = new CacheControlHeaderValue { NoCache = true };
            using (var idle = new CancellationTokenSource())
            using (var both = CancellationTokenSource.CreateLinkedTokenSource(ct, idle.Token))
            {
                idle.CancelAfter(Silence);
                using (var res = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, both.Token).ConfigureAwait(false))
                {
                    var status = (int)res.StatusCode;
                    // A link removed while we weren't listening: as if we had heard `unlinked`
                    if (status == 410)
                    {
                        string why = null;
                        try { why = Parse(await res.Content.ReadAsStringAsync().ConfigureAwait(false)).TryGetValue("error", out var w) ? w as string : null; } catch (Exception) { }
                        OnEvent(new Event { Name = "unlinked", Data = new Dictionary<string, object> { ["why"] = why ?? ServerLink.Removed } });
                        return "unlinked";
                    }
                    if (status == 401) return "the server no longer takes this link code: link again";
                    if (status == 403) return ServerLink.WrongCode;
                    // An older server has no stream
                    if (status == 404) return "the server doesn't know this link (or has no live sync)";
                    if (!res.IsSuccessStatusCode) throw new HttpRequestException($"{status} {res.ReasonPhrase}");
                    using (var stream = await res.Content.ReadAsStreamAsync().ConfigureAwait(false))
                    using (both.Token.Register(() => stream.Dispose()))
                    using (var reader = new StreamReader(stream, Encoding.UTF8))
                    {
                        string name = null;
                        var data = new StringBuilder();
                        for (;;)
                        {
                            string line;
                            try { line = await reader.ReadLineAsync().ConfigureAwait(false); }
                            catch (Exception) when (idle.IsCancellationRequested && !ct.IsCancellationRequested)
                            {
                                throw new IOException($"nothing from the server for {Silence.TotalSeconds:0} s");
                            }
                            if (line == null) return null;
                            idle.CancelAfter(Silence);
                            if (line.Length == 0)
                            {
                                if (name == null && data.Length == 0) continue;
                                var ev = new Event { Name = name ?? "message", Data = Parse(data.ToString()) };
                                name = null;
                                data.Clear();
                                if (ev.Name == "hello") connected();
                                OnEvent(ev);
                                if (ev.Name == "unlinked") return "unlinked";
                                continue;
                            }
                            if (line[0] == ':') continue; // a comment: the server's ping
                            var colon = line.IndexOf(':');
                            var field = colon < 0 ? line : line.Substring(0, colon);
                            var value = colon < 0 ? "" : line.Substring(colon + 1);
                            if (value.StartsWith(" ")) value = value.Substring(1);
                            if (field == "event") name = value;
                            else if (field == "data") data.Append(data.Length > 0 ? "\n" : "").Append(value);
                        }
                    }
                }
            }
        }

        static Dictionary<string, object> Parse(string json)
        {
            if (string.IsNullOrWhiteSpace(json)) return new Dictionary<string, object>();
            try { return new JavaScriptSerializer().DeserializeObject(json) as Dictionary<string, object> ?? new Dictionary<string, object>(); }
            catch (ArgumentException) { return new Dictionary<string, object>(); }
        }
    }
}
