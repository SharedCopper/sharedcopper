using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Xml.Linq;

namespace SharedCopper.SolidWorks.Ecad
{
    /// <summary>
    /// IEcadLink to a board on a SharedCopper server (docs/deploy.md, "MCAD sync"): the link the board page
    /// shows (https://host/api/boards/&lt;board&gt;/mcad/&lt;peer&gt;) and its link code, sent on each call as
    /// Authorization: Bearer &lt;code&gt;. Messages are IDX files both ways.
    /// </summary>
    internal sealed class SharedCopperLink : IEcadLink
    {
        readonly HttpClient _http;
        readonly string _code;
        public string Address { get; }
        public string Host => HostOf(Address);
        public bool RunByDevelopers => Host == "app.sharedcopper.com";

        public static string HostOf(string address) => new Uri(address).Authority;

        public SharedCopperLink(string link, string code)
        {
            if (!Uri.TryCreate(link?.Trim().TrimEnd('/'), UriKind.Absolute, out var uri) || (uri.Scheme != "https" && uri.Scheme != "http"))
                throw new ArgumentException($"not a link: {link}");
            if (uri.Scheme == "http" && !uri.IsLoopback)
                throw new ArgumentException("the link code would travel unencrypted: use the https link the board page shows");
            Address = uri.ToString().TrimEnd('/');
            _code = code?.Trim();
            _http = new HttpClient();
            _http.Timeout = TimeSpan.FromMinutes(5);
            _http.DefaultRequestHeaders.UserAgent.ParseAdd($"SharedCopper-SolidWorks/{Idx.IdxWriter.Version}");
            if (!string.IsNullOrEmpty(_code)) _http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", _code);
        }

        public void Dispose() => _http.Dispose();

        /// <summary>The link this Windows user linked @address with, or null.</summary>
        public static SharedCopperLink Remembered(string address) => LinkCodes.Load(address) is string code ? new SharedCopperLink(address, code) : null;

        public IEcadEvents Events() => new EventStream(Address, _code);
        public bool Live { get => LinkCodes.Live(Address); set => LinkCodes.SetLive(Address, value); }
        public void Remember() => LinkCodes.Save(Address, _code);
        public void Forget() => LinkCodes.Forget(Address);

        static string Q(string by) => "?by=" + Uri.EscapeDataString(by ?? "SolidWorks");

        public const string Removed = "this link was removed on SharedCopper: link the board again";

        public const string WrongCode = "the link code doesn't match this link (it is shown once, when the tool is linked: link again for a new one)";

        Task<HttpResponseMessage> Send(HttpMethod method, string path, string body = null) =>
            Send(method, path, body == null ? null : new StringContent(body, Encoding.UTF8, "application/xml"));

        async Task<HttpResponseMessage> Send(HttpMethod method, string path, HttpContent content)
        {
            var req = new HttpRequestMessage(method, Address + path) { Content = content };
            HttpResponseMessage res;
            try { res = await _http.SendAsync(req).ConfigureAwait(false); }
            // HttpClient's own messages say only that sending failed: the one inside says why
            catch (HttpRequestException ex) { throw new IOException((ex.InnerException ?? ex).Message, ex); }
            catch (TaskCanceledException ex) { throw new TimeoutException("the server didn't answer in time", ex); }
            if (res.IsSuccessStatusCode) return res;
            var text = await res.Content.ReadAsStringAsync().ConfigureAwait(false);
            string why = null;
            try { why = (new JavaScriptSerializer().DeserializeObject(text) as Dictionary<string, object>)?["error"] as string; } catch (Exception) { }
            var status = (int)res.StatusCode;
            // The link was removed on the board page: its code is no use any more
            if (status == 410) Forget();
            throw new ServerError(status, status == 401 ? "the server wants the link code: paste it from the board page"
                : status == 410 ? why ?? Removed
                : status == 403 ? WrongCode
                : why ?? $"{status} {res.ReasonPhrase}");
        }

        static async Task<EcadMessage> MessageOf(HttpResponseMessage res) => new EcadMessage
        {
            N = res.Headers.TryGetValues("X-SharedCopper-Message", out var v) && int.TryParse(v.FirstOrDefault(), out var n) ? n : 0,
            Text = await res.Content.ReadAsStringAsync().ConfigureAwait(false),
        };

        public async Task<EcadMessage> Baseline(string by) => await MessageOf(await Send(HttpMethod.Post, "/baseline" + Q(by)).ConfigureAwait(false)).ConfigureAwait(false);

        public async Task<EcadMessage> Pull(string by, bool again = false)
        {
            var res = await Send(HttpMethod.Post, "/pull" + Q(by) + (again ? "&again=1" : "")).ConfigureAwait(false);
            return res.StatusCode == HttpStatusCode.NoContent ? null : await MessageOf(res).ConfigureAwait(false);
        }

        public async Task<(int accepted, int rejected)> Answer(string idx)
        {
            var res = await Send(HttpMethod.Post, "/answer", idx).ConfigureAwait(false);
            var o = Json(await res.Content.ReadAsStringAsync().ConfigureAwait(false));
            return (Int(o, "accepted"), Int(o, "rejected"));
        }

        public async Task<EcadProposed> Propose(string idx)
        {
            var res = await Send(HttpMethod.Post, "/proposals", idx).ConfigureAwait(false);
            var o = Json(await res.Content.ReadAsStringAsync().ConfigureAwait(false));
            var lines = new List<EcadProposed.Line>();
            if (o.TryGetValue("summary", out var s) && s is Dictionary<string, object> summary)
            {
                foreach (var c in List(summary, "changes"))
                    lines.Add(new EcadProposed.Line { What = Str(c, "what") ?? Str(c, "label"), Ok = c.TryGetValue("ok", out var ok) && ok is bool b && b, Why = Str(c, "error") });
                foreach (var c in List(summary, "refused"))
                    lines.Add(new EcadProposed.Line { What = Str(c, "what"), Ok = false, Why = Str(c, "why") });
            }
            var applied = o.TryGetValue("applied", out var ap) && ap is Dictionary<string, object> ad ? (Int(ad, "accepted"), Int(ad, "rejected")) : ((int, int)?)null;
            return new EcadProposed { N = Int(o, "n"), Lines = lines, Applied = applied };
        }

        public async Task<EcadMessage> AnswerTo(int n)
        {
            var res = await Send(HttpMethod.Get, "/messages").ConfigureAwait(false);
            var rows = new JavaScriptSerializer { MaxJsonLength = int.MaxValue }.DeserializeObject(await res.Content.ReadAsStringAsync().ConfigureAwait(false));
            var list = rows is object[] a ? a : (rows as Dictionary<string, object>)?.Values.OfType<object[]>().FirstOrDefault() ?? new object[0];
            var answer = list.OfType<Dictionary<string, object>>()
                .Where(r => Str(r, "direction") == "out" && r.TryGetValue("answers", out var x) && x != null && Convert.ToInt32(x) == n)
                .Select(r => Int(r, "n")).DefaultIfEmpty(0).Max();
            if (answer == 0) return null;
            return await MessageOf(await Send(HttpMethod.Get, "/messages/" + answer).ConfigureAwait(false)).ConfigureAwait(false);
        }

        public async Task<bool> ReportSettings()
        {
            var res = await Send(HttpMethod.Get, "/report").ConfigureAwait(false);
            return Json(await res.Content.ReadAsStringAsync().ConfigureAwait(false)).TryGetValue("upstream", out var u) && u is bool b && b;
        }

        public async Task<string> Report(string submit, byte[] zip)
        {
            var form = new MultipartFormDataContent();
            form.Add(new StringContent(submit, Encoding.UTF8), "\"feedback\"");
            // (Its own Content-Disposition: Add would also write a filename*, which some servers read with its quotes)
            var file = new ByteArrayContent(zip);
            file.Headers.ContentDisposition = new ContentDispositionHeaderValue("form-data") { Name = "\"file\"", FileName = "\"sharedcopper-report.zip\"" };
            form.Add(file);
            var res = await Send(HttpMethod.Post, "/report", form).ConfigureAwait(false);
            return Str(Json(await res.Content.ReadAsStringAsync().ConfigureAwait(false)), "id");
        }

        static Dictionary<string, object> Json(string text) =>
            new JavaScriptSerializer { MaxJsonLength = int.MaxValue }.DeserializeObject(text) as Dictionary<string, object> ?? new Dictionary<string, object>();
        static int Int(Dictionary<string, object> o, string k) => o.TryGetValue(k, out var v) && v != null ? Convert.ToInt32(v) : 0;
        static string Str(Dictionary<string, object> o, string k) => o.TryGetValue(k, out var v) ? v as string : null;
        static IEnumerable<Dictionary<string, object>> List(Dictionary<string, object> o, string k) =>
            o.TryGetValue(k, out var v) && v is IEnumerable e && !(v is string) ? e.OfType<Dictionary<string, object>>() : Enumerable.Empty<Dictionary<string, object>>();
    }

    internal sealed class ServerError : Exception
    {
        public int Status { get; }
        public ServerError(int status, string message) : base(message) { Status = status; }
    }

    /// <summary>
    /// Link codes, per Windows user (%APPDATA%\SharedCopper\SolidWorks\links.xml), encrypted with DPAPI for the user:
    /// never beside the assembly, which people share.
    /// </summary>
    internal static class LinkCodes
    {
        static string File_ => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "SharedCopper", "SolidWorks", "links.xml");
        static readonly byte[] Entropy = Encoding.UTF8.GetBytes("SharedCopper SolidWorks link code");

        public static void Save(string link, string code)
        {
            var doc = File.Exists(File_) ? XDocument.Load(File_) : new XDocument(new XElement("links"));
            doc.Root.Elements("link").Where(e => (string)e.Attribute("href") == link).Remove();
            var data = ProtectedData.Protect(Encoding.UTF8.GetBytes(code), Entropy, DataProtectionScope.CurrentUser);
            doc.Root.Add(new XElement("link", new XAttribute("href", link), Convert.ToBase64String(data)));
            Directory.CreateDirectory(Path.GetDirectoryName(File_));
            doc.Save(File_);
        }

        public static string Load(string link)
        {
            if (!File.Exists(File_)) return null;
            var e = XDocument.Load(File_).Root.Elements("link").FirstOrDefault(x => (string)x.Attribute("href") == link);
            if (e == null) return null;
            return Encoding.UTF8.GetString(ProtectedData.Unprotect(Convert.FromBase64String(e.Value), Entropy, DataProtectionScope.CurrentUser));
        }

        /// <summary>Whether this board syncs live on this computer (the task pane's switch): on unless switched off.</summary>
        public static bool Live(string link) => (string)Element(link)?.Attribute("live") != "false";

        public static void SetLive(string link, bool on)
        {
            var doc = XDocument.Load(File_);
            var e = doc.Root.Elements("link").FirstOrDefault(x => (string)x.Attribute("href") == link) ?? throw new InvalidOperationException("no link code saved for this board on this computer: link it again");
            e.SetAttributeValue("live", on ? null : "false");
            doc.Save(File_);
        }

        static XElement Element(string link) => File.Exists(File_) ? XDocument.Load(File_).Root.Elements("link").FirstOrDefault(x => (string)x.Attribute("href") == link) : null;

        public static void Forget(string link)
        {
            if (!File.Exists(File_)) return;
            var doc = XDocument.Load(File_);
            doc.Root.Elements("link").Where(e => (string)e.Attribute("href") == link).Remove();
            doc.Save(File_);
        }
    }
}
