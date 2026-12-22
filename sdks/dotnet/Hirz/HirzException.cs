using System.Text.Json;

namespace Hirz;

/// <summary>What the server refused, or why it could not be reached.</summary>
public sealed class HirzException : Exception
{
    internal HirzException(int status, string code, string message, JsonElement? details = null, string? requestId = null)
        : base(message) => (Status, Code, Details, RequestId) = (status, code, details, requestId);

    /// <summary>0 when the server could not be reached.</summary>
    public int Status { get; }

    /// <summary>Never changes its meaning.</summary>
    public string Code { get; }

    public JsonElement? Details { get; }

    public string? RequestId { get; }

    internal bool MayPass => Status is 0 or 429 or >= 500;
}
