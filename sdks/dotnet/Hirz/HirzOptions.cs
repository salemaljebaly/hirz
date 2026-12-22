namespace Hirz;

/// <summary>What is left empty comes from HIRZ_URL, HIRZ_TOKEN, HIRZ_PROJECT, HIRZ_ENVIRONMENT and HIRZ_PATH.</summary>
public sealed class HirzOptions
{
    public string? Url { get; set; }

    public string? Token { get; set; }

    /// <summary>Used instead of <see cref="Token"/>. It gets true when the last token was refused.</summary>
    public Func<bool, CancellationToken, ValueTask<string>>? TokenSource { get; set; }

    public string? Project { get; set; }

    public string? Environment { get; set; }

    public string? Path { get; set; }

    /// <summary>How old a value may get before it is read again.</summary>
    public TimeSpan Refresh { get; set; } = TimeSpan.FromMinutes(1);

    /// <summary>How long the last values are used while the server cannot be reached.</summary>
    public TimeSpan Stale { get; set; } = TimeSpan.FromDays(1);

    public TimeSpan Timeout { get; set; } = TimeSpan.FromSeconds(10);
}
