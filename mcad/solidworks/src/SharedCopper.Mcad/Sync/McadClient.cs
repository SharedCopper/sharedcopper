// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The peer's calls to SharedCopper (docs/deploy.md "MCAD sync"; server/src/mcad/api.ts): the link the board's page
// shows ("<origin>/api/boards/<board>/mcad/<peer>") and its link code, sent as Authorization: Bearer on every call.

using System;
using System.Collections.Generic;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace SharedCopper.Mcad.Sync;

/// <summary>A peer's link: the server, the board and the peer, from the URL the board's page shows.</summary>
public sealed record McadLink(Uri Server, string Board, string Peer)
{
    private static readonly Regex Path = new(@"^/api/boards/([^/]+)/mcad/([^/]+)/?$");

    public static McadLink Parse(string url)
    {
        if (!Uri.TryCreate(url.Trim(), UriKind.Absolute, out var u) || (u.Scheme != Uri.UriSchemeHttps && u.Scheme != Uri.UriSchemeHttp))
            throw new FormatException("the link is a web address: copy it from the board's MCAD panel (Link MCAD tool…)");
        var m = Path.Match(u.AbsolutePath);
        if (!m.Success) throw new FormatException("the link names a board's MCAD tool: …/api/boards/<board>/mcad/<tool>");
        return new McadLink(new Uri(u.GetLeftPart(UriPartial.Authority) + "/"), Uri.UnescapeDataString(m.Groups[1].Value), Uri.UnescapeDataString(m.Groups[2].Value));
    }

    public Uri Url => new(Server, $"api/boards/{Uri.EscapeDataString(Board)}/mcad/{Uri.EscapeDataString(Peer)}");

    public override string ToString() => Url.ToString();
}

/// <summary>A message as the server sent it: its number, the board's version it was made at, and its text.</summary>
public sealed record McadMessage(int N, int? Seq, string Text);

/// <summary>A row of the peer's message log (server/src/db McadMessageRow).</summary>
public sealed record McadMessageRow(int N, string Direction, string Kind, string Status, int? Answers);

public sealed class McadException : Exception
{
    public HttpStatusCode Status { get; }

    public McadException(HttpStatusCode status, string message) : base(message) => Status = status;
}

public sealed class McadClient : IDisposable
{
    private readonly HttpClient http;
    public McadLink Link { get; }

    public McadClient(McadLink link, string linkCode, HttpMessageHandler? handler = null)
    {
        Link = link;
        http = handler == null ? new HttpClient() : new HttpClient(handler, false);
        http.Timeout = TimeSpan.FromMinutes(5);
        http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", linkCode);
        http.DefaultRequestHeaders.UserAgent.Add(new ProductInfoHeaderValue("SharedCopper-SolidWorks", typeof(McadClient).Assembly.GetName().Version?.ToString() ?? "0"));
    }

    private Uri U(string rest, string? by = null) => new(Link.Url + "/" + rest + (by != null ? "?by=" + Uri.EscapeDataString(by) : ""));

    private async Task<HttpResponseMessage> Send(HttpMethod method, Uri uri, string? body, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(method, uri);
        if (body != null) req.Content = new StringContent(body, Encoding.UTF8, "application/xml");
        var res = await http.SendAsync(req, ct).ConfigureAwait(false);
        if (res.IsSuccessStatusCode) return res;
        var text = await res.Content.ReadAsStringAsync().ConfigureAwait(false);
        string error = text;
        try
        {
            using var doc = JsonDocument.Parse(text);
            if (doc.RootElement.TryGetProperty("error", out var e)) error = e.GetString() ?? text;
        }
        catch (JsonException)
        {
        }
        res.Dispose();
        throw new McadException(res.StatusCode, $"{(int)res.StatusCode} {res.ReasonPhrase}: {error}");
    }

    private static async Task<McadMessage> MessageOf(HttpResponseMessage res)
    {
        using (res)
        {
            int n = int.Parse(Header(res, "X-SharedCopper-Message") ?? throw new McadException(res.StatusCode, "the server's message has no number"));
            int? seq = int.TryParse(Header(res, "X-SharedCopper-Seq"), out var s) ? s : null;
            return new McadMessage(n, seq, await res.Content.ReadAsStringAsync().ConfigureAwait(false));
        }
    }

    private static string? Header(HttpResponseMessage res, string name) => res.Headers.TryGetValues(name, out var v) ? string.Join(",", v) : null;

    /// <summary>The whole board: the peer takes it as its model.</summary>
    public async Task<McadMessage> Baseline(string by, CancellationToken ct = default) => await MessageOf(await Send(HttpMethod.Post, U("baseline", by), null, ct).ConfigureAwait(false)).ConfigureAwait(false);

    /// <summary>What changed on the board since the peer's model, as a proposal; null when nothing did.</summary>
    public async Task<McadMessage?> Pull(string by, CancellationToken ct = default)
    {
        var res = await Send(HttpMethod.Post, U("pull", by), null, ct).ConfigureAwait(false);
        if (res.StatusCode == HttpStatusCode.NoContent)
        {
            res.Dispose();
            return null;
        }
        return await MessageOf(res).ConfigureAwait(false);
    }

    /// <summary>The peer's answer to the board's newest proposal.</summary>
    public async Task<string> Answer(string idx, CancellationToken ct = default)
    {
        using var res = await Send(HttpMethod.Post, U("answer"), idx, ct).ConfigureAwait(false);
        return await res.Content.ReadAsStringAsync().ConfigureAwait(false);
    }

    /// <summary>The peer's proposal: its message number, which the board's answer will name.</summary>
    public async Task<int> Propose(string idx, CancellationToken ct = default)
    {
        using var res = await Send(HttpMethod.Post, U("proposals"), idx, ct).ConfigureAwait(false);
        using var doc = JsonDocument.Parse(await res.Content.ReadAsStringAsync().ConfigureAwait(false));
        return doc.RootElement.GetProperty("n").GetInt32();
    }

    /// <summary>Every message both ways.</summary>
    public async Task<IReadOnlyList<McadMessageRow>> Messages(CancellationToken ct = default)
    {
        using var res = await Send(HttpMethod.Get, U("messages"), null, ct).ConfigureAwait(false);
        using var doc = JsonDocument.Parse(await res.Content.ReadAsStringAsync().ConfigureAwait(false));
        var rows = new List<McadMessageRow>();
        foreach (var r in doc.RootElement.EnumerateArray())
            rows.Add(new McadMessageRow(
                r.GetProperty("n").GetInt32(),
                r.GetProperty("direction").GetString() ?? "",
                r.GetProperty("kind").GetString() ?? "",
                r.GetProperty("status").GetString() ?? "",
                r.TryGetProperty("answers", out var a) && a.ValueKind == JsonValueKind.Number ? a.GetInt32() : null));
        return rows;
    }

    public async Task<McadMessage> Message(int n, CancellationToken ct = default) => await MessageOf(await Send(HttpMethod.Get, U($"messages/{n}"), null, ct).ConfigureAwait(false)).ConfigureAwait(false);

    /// <summary>Disposes the HttpClient; a handler passed in stays the caller's.</summary>
    public void Dispose() => http.Dispose();
}
