using System.Diagnostics;
using System.Globalization;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;

namespace Hirz;

/// <summary>
/// Secrets of one Hirz environment, kept in memory and read again when they get old. Safe to share
/// between threads. While the server is down the last values are used. When access is taken away
/// they are forgotten at once.
/// </summary>
public sealed class HirzClient : IDisposable
{
    private static readonly string[] Local = ["localhost", "127.0.0.1", "[::1]"];
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    private readonly string _url;
    private readonly Func<bool, CancellationToken, ValueTask<string>> _token;
    private readonly bool _renews;
    private readonly string _project;
    private readonly string _environment;
    private readonly string _path;
    private readonly TimeSpan _refresh;
    private readonly TimeSpan _stale;
    private readonly HttpClient _http;
    private readonly SemaphoreSlim _reading = new(1);
    private readonly object _gate = new();
    private readonly List<Action<IReadOnlyList<string>>> _listeners = [];
    private CancellationTokenSource? _watching;
    private volatile State _state = new(null, 0);

    public HirzClient(HirzOptions? options = null)
    {
        options ??= new HirzOptions();
        if (!Uri.TryCreate(Need(options.Url, "the address of the server", "HIRZ_URL"), UriKind.Absolute, out var address)
            || address.Scheme is not ("http" or "https"))
        {
            throw new ArgumentException("The address of the server has to start with https://.");
        }

        if (address.Scheme != "https" && !Local.Contains(address.Host) && System.Environment.GetEnvironmentVariable("HIRZ_ALLOW_HTTP") != "1")
        {
            throw new ArgumentException($"{address.Host} is not encrypted. Use https, or set HIRZ_ALLOW_HTTP=1 on a network you trust.");
        }

        _url = address.GetLeftPart(UriPartial.Authority);
        _renews = options.TokenSource is not null;
        if (options.TokenSource is { } source)
        {
            _token = source;
        }
        else
        {
            var token = Need(options.Token, "a token", "HIRZ_TOKEN");
            _token = (_, _) => ValueTask.FromResult(token);
        }

        _project = Need(options.Project, "a project", "HIRZ_PROJECT");
        _environment = Need(options.Environment, "an environment", "HIRZ_ENVIRONMENT");
        _path = options.Path ?? System.Environment.GetEnvironmentVariable("HIRZ_PATH") ?? "/";
        (_refresh, _stale) = (options.Refresh, options.Stale);

        // A redirect could carry the token to another server.
        var handler = new SocketsHttpHandler { AllowAutoRedirect = false, PooledConnectionLifetime = TimeSpan.FromMinutes(5) };
        _http = new HttpClient(handler) { Timeout = options.Timeout };
        _http.DefaultRequestHeaders.UserAgent.ParseAdd("hirz-sdk-dotnet");
        _http.DefaultRequestHeaders.Accept.ParseAdd("application/json");
    }

    public async Task<string> GetAsync(string name, CancellationToken cancellation = default)
    {
        var held = await FreshAsync(cancellation).ConfigureAwait(false);
        if (held.Values.TryGetValue(name, out var value))
        {
            return value;
        }

        throw held.Hidden.Contains(name)
            ? new HirzException(403, "not_allowed", $"You may see that {name} exists, but not its value.")
            : new HirzException(404, "not_found", $"There is no secret {name} in {_environment} {_path}.");
    }

    public async Task<Dictionary<string, string>> AllAsync(CancellationToken cancellation = default) =>
        new((await FreshAsync(cancellation).ConfigureAwait(false)).Values);

    /// <summary>Writes in one commit. The new values are read back on the next use.</summary>
    public Task SetAsync(IReadOnlyDictionary<string, string> values, string message = "", CancellationToken cancellation = default)
    {
        var secrets = values.Select(pair => new { name = pair.Key, value = pair.Value });
        return WriteAsync("secrets", new { environment = _environment, path = _path, secrets, message }, cancellation);
    }

    public Task DeleteAsync(IEnumerable<string> names, string message = "", CancellationToken cancellation = default) =>
        WriteAsync("secrets/delete", new { environment = _environment, path = _path, names, message }, cancellation);

    /// <summary>Calls you with the changed names, never the values. Dispose the answer to stop it.</summary>
    public IDisposable OnChange(Action<IReadOnlyList<string>> listener)
    {
        lock (_gate)
        {
            _listeners.Add(listener);
            if (_watching is null)
            {
                _watching = new CancellationTokenSource();
                _ = WatchAsync(_watching.Token);
            }
        }

        return new Subscription(() =>
        {
            lock (_gate)
            {
                _listeners.Remove(listener);
                if (_listeners.Count == 0)
                {
                    StopWatching();
                }
            }
        });
    }

    /// <summary>Any other route of the API, like <c>CallAsync("GET", "/v1/projects")</c>.</summary>
    public async Task<JsonElement> CallAsync(string method, string path, object? body = null, CancellationToken cancellation = default)
    {
        var key = method == "GET" ? null : NewKey();
        var (_, text) = await AuthorizedAsync(method, path, request => Add(request, "idempotency-key", key), body, 3, cancellation).ConfigureAwait(false);
        return JsonSerializer.Deserialize<JsonElement>(text);
    }

    /// <summary>Forgets the values and stops looking for changes.</summary>
    public void Dispose()
    {
        lock (_gate)
        {
            _listeners.Clear();
            StopWatching();
        }

        _state = new State(null, 0);
        _http.Dispose();
    }

    /// <summary>What a log shows: where, and never a token or a value.</summary>
    public override string ToString() => $"Hirz({_url}, {_project}, {_environment}, {_path})";

    private static string NewKey() => Guid.NewGuid().ToString();

    private static void Add(HttpRequestMessage request, string name, string? value)
    {
        if (value is not null)
        {
            request.Headers.TryAddWithoutValidation(name, value);
        }
    }

    private static string Need(string? value, string what, string name)
    {
        value = string.IsNullOrEmpty(value) ? System.Environment.GetEnvironmentVariable(name) : value;
        return string.IsNullOrEmpty(value) ? throw new ArgumentException($"Hirz needs {what}: pass it, or set {name}.") : value;
    }

    private static long After(TimeSpan time) => Stopwatch.GetTimestamp() + (long)(time.TotalSeconds * Stopwatch.Frequency);

    private void StopWatching()
    {
        _watching?.Cancel();
        _watching?.Dispose();
        _watching = null;
    }

    private async Task WatchAsync(CancellationToken stopped)
    {
        var pause = _refresh < TimeSpan.FromMilliseconds(250) ? TimeSpan.FromMilliseconds(250) : _refresh;
        while (!stopped.IsCancellationRequested)
        {
            try
            {
                await FreshAsync(stopped).ConfigureAwait(false);
            }
            catch (Exception)
            {
                // The next look may work, and whoever asks for a value sees the problem.
            }

            await Task.Delay(pause, stopped).ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
        }
    }

    private Held? Current() => _state is { Held: { } held, Next: var next } && Stopwatch.GetTimestamp() < next ? held : null;

    private async Task<Held> FreshAsync(CancellationToken cancellation)
    {
        if (Current() is { } ready)
        {
            return ready;
        }

        Held? old;
        Held held;

        // Many callers at once cause one request: the others wait here and find it done.
        await _reading.WaitAsync(cancellation).ConfigureAwait(false);
        try
        {
            if (Current() is { } found)
            {
                return found;
            }

            old = _state.Held;
            held = await ReadAsync(old, cancellation).ConfigureAwait(false);
        }
        finally
        {
            _reading.Release();
        }

        if (old is not null && !ReferenceEquals(old.Values, held.Values))
        {
            var changed = old.Values.Keys.Union(held.Values.Keys)
                .Where(name => old.Values.GetValueOrDefault(name) != held.Values.GetValueOrDefault(name))
                .Order(StringComparer.Ordinal).ToList();
            if (changed.Count > 0)
            {
                Action<IReadOnlyList<string>>[] listeners;
                lock (_gate)
                {
                    listeners = [.. _listeners];
                }

                foreach (var listener in listeners)
                {
                    listener(changed);
                }
            }
        }

        return held;
    }

    private async Task<Held> ReadAsync(Held? old, CancellationToken cancellation)
    {
        var query = $"?environment={Uri.EscapeDataString(_environment)}&path={Uri.EscapeDataString(_path)}&reveal=true&resolve=true&personal=true";
        var etag = old is null ? null : $"\"{old.Etag}\"";
        int status;
        string text;
        try
        {
            // With old values at hand there is no reason to keep the caller waiting.
            (status, text) = await AuthorizedAsync("GET", $"{Base}/secrets{query}", request => Add(request, "if-none-match", etag), null, old is null ? 3 : 1, cancellation).ConfigureAwait(false);
        }
        catch (HirzException error)
        {
            if (!error.MayPass)
            {
                _state = new State(null, 0);
            }

            if (old is null || !error.MayPass || Stopwatch.GetElapsedTime(old.ReadAt) > _stale)
            {
                throw;
            }

            var soon = TimeSpan.FromSeconds(5);
            _state = new State(old, After(_refresh < soon ? _refresh : soon));
            return old;
        }

        var now = Stopwatch.GetTimestamp();
        Held held;
        if (old is not null && status == 304)
        {
            held = old with { ReadAt = now };
        }
        else
        {
            var listed = JsonSerializer.Deserialize<Listed>(text, Json)!;
            held = new Held(
                listed.Items.Where(item => item.Value is not null).ToDictionary(item => item.Name, item => item.Value!),
                listed.Items.Where(item => item.Value is null).Select(item => item.Name).ToHashSet(),
                listed.Etag,
                now);
        }

        _state = new State(held, After(_refresh));
        return held;
    }

    private string Base => $"/v1/projects/{Uri.EscapeDataString(_project)}";

    private async Task WriteAsync(string route, object body, CancellationToken cancellation)
    {
        // The same key on every try: a write that arrived twice happens once.
        var key = NewKey();
        await AuthorizedAsync("POST", $"{Base}/{route}", request => Add(request, "idempotency-key", key), body, 3, cancellation).ConfigureAwait(false);
        _state = _state with { Next = 0 };
    }

    private async Task<(int Status, string Text)> AuthorizedAsync(string method, string path, Action<HttpRequestMessage> prepare, object? body, int tries, CancellationToken cancellation)
    {
        for (var fresh = false; ; fresh = true)
        {
            var token = await _token(fresh, cancellation).ConfigureAwait(false);
            try
            {
                return await SendAsync(method, path, token, prepare, body, tries, cancellation).ConfigureAwait(false);
            }
            catch (HirzException error) when (error.Status == 401 && !fresh && _renews)
            {
            }
        }
    }

    /// <summary>Tries again after what may pass by itself, and waits as long as the server asks, up to five seconds.</summary>
    private async Task<(int Status, string Text)> SendAsync(string method, string path, string token, Action<HttpRequestMessage> prepare, object? body, int tries, CancellationToken cancellation)
    {
        for (var attempt = 1; ; attempt++)
        {
            HirzException failure;
            var wait = TimeSpan.FromSeconds(0.2 * Math.Pow(2, attempt - 1) * (0.5 + Random.Shared.NextDouble()));
            try
            {
                using var request = new HttpRequestMessage(new HttpMethod(method), _url + path);
                request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
                request.Content = body is null ? null : JsonContent.Create(body, options: Json);
                prepare(request);
                using var response = await _http.SendAsync(request, cancellation).ConfigureAwait(false);
                var text = await response.Content.ReadAsStringAsync(cancellation).ConfigureAwait(false);
                var status = (int)response.StatusCode;
                if (response.IsSuccessStatusCode || response.StatusCode == HttpStatusCode.NotModified)
                {
                    return (status, text);
                }

                failure = Failure(status, text);
                if (status is not (429 or 502 or 503 or 504))
                {
                    throw failure;
                }

                if (response.Headers.RetryAfter?.Delta is { } asked && asked > TimeSpan.Zero)
                {
                    wait = asked < TimeSpan.FromSeconds(5) ? asked : TimeSpan.FromSeconds(5);
                }
            }
            catch (Exception error) when (error is HttpRequestException or IOException || (error is OperationCanceledException && !cancellation.IsCancellationRequested))
            {
                failure = new HirzException(0, "unreachable", "The server cannot be reached.");
            }

            if (attempt >= tries)
            {
                throw failure;
            }

            await Task.Delay(wait, cancellation).ConfigureAwait(false);
        }
    }

    private static HirzException Failure(int status, string text)
    {
        try
        {
            if (JsonSerializer.Deserialize<FailureBody>(text, Json)?.Error is { Code: not null } it)
            {
                return new HirzException(status, it.Code, it.Message ?? it.Code, it.Details, it.RequestId);
            }
        }
        catch (JsonException)
        {
            // Not from Hirz, but from something in front of it.
        }

        return new HirzException(status, "failed", string.Create(CultureInfo.InvariantCulture, $"The server answered {status}."));
    }

    private sealed record State(Held? Held, long Next);

    private sealed record Held(Dictionary<string, string> Values, HashSet<string> Hidden, string Etag, long ReadAt);

    private sealed record Item(string Name, string? Value);

    private sealed record Listed(List<Item> Items, string Etag);

    private sealed record FailureBody(FailureInfo? Error);

    private sealed record FailureInfo(string? Code, string? Message, JsonElement? Details, string? RequestId);

    private sealed class Subscription(Action stop) : IDisposable
    {
        public void Dispose() => stop();
    }
}
