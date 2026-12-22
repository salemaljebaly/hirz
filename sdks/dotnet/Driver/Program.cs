// Lets the shared behaviour tests use this SDK: one JSON command per line, one answer per line.
using System.Collections.Concurrent;
using System.Text;
using System.Text.Json;
using Hirz;

Console.InputEncoding = Console.OutputEncoding = new UTF8Encoding(false);
HirzClient client = null!;
var changes = new ConcurrentQueue<IReadOnlyList<string>>();
while (Console.ReadLine() is { } line)
{
    var it = JsonDocument.Parse(line).RootElement;
    string Text(string name) => it.GetProperty(name).GetString()!;
    TimeSpan Seconds(string name) => TimeSpan.FromSeconds(it.GetProperty(name).GetDouble());
    object answer = new { };
    try
    {
        switch (Text("do"))
        {
            case "open":
                client = new HirzClient(new HirzOptions
                {
                    Url = Text("url"), Token = Text("token"), Project = Text("project"), Environment = Text("environment"),
                    Refresh = Seconds("refreshSeconds"), Stale = Seconds("staleSeconds"),
                });
                break;
            case "get":
                answer = new { value = await client.GetAsync(Text("name")) };
                break;
            case "many":
                answer = new { values = await Task.WhenAll(Enumerable.Range(0, it.GetProperty("times").GetInt32()).Select(_ => client.GetAsync(Text("name")))) };
                break;
            case "all":
                answer = new { values = await client.AllAsync() };
                break;
            case "set":
                await client.SetAsync(it.GetProperty("values").Deserialize<Dictionary<string, string>>()!, Text("message"));
                break;
            case "delete":
                await client.DeleteAsync(it.GetProperty("names").Deserialize<string[]>()!);
                break;
            case "listen":
                client.OnChange(changes.Enqueue);
                break;
            case "changes":
                answer = new { changes };
                break;
            case "show":
                answer = new { text = client.ToString() };
                break;
            case "call":
                answer = new { answer = await client.CallAsync(Text("method"), Text("path"), it.TryGetProperty("body", out var body) ? body : null) };
                break;
            case "close":
                client.Dispose();
                break;
        }
    }
    catch (HirzException error)
    {
        answer = new { error = new { status = error.Status, code = error.Code, message = error.Message } };
    }
    catch (ArgumentException error)
    {
        answer = new { error = new { status = 0, code = "wrong_use", message = error.Message } };
    }

    Console.WriteLine(JsonSerializer.Serialize(answer));
}
