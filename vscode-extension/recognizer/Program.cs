// Recognition helper for the VS Code extension.
// The extension starts this program and talks to it through standard input and output, one JSON
// object per line, so no web server or network port is needed:
//   request:  {"id":1,"cmd":"recognize","strokes":[...],"recognizer":"..."}   (same strokes as
//             POST /api/recognize; "recognizer" is optional: an installed recognizer's name)
//             {"id":2,"cmd":"recognizers"}
//   response: {"id":1,"ok":true,"result":[...]}              (same rows as /api/recognize returns)
//             {"id":1,"ok":true,"result":[...],"warning":"..."}   (the chosen recognizer is not
//                                                               installed: the Windows default was used)
//             {"id":1,"ok":false,"error":"..."}
// When it starts, it writes {"ready":true,"recognizers":[...]} so the extension can tell the user
// if Windows has no handwriting recognizer installed.
using System.Text;
using System.Text.Json;
using Handwritten_IDE.Ink;

var json = new JsonSerializerOptions(JsonSerializerDefaults.Web);   // camelCase, as ASP.NET Core uses
Console.InputEncoding = Encoding.UTF8;
var stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };

void Write(object message) => stdout.WriteLine(JsonSerializer.Serialize(message, json));

List<string> recognizers;
try { recognizers = InkRecognitionService.ListRecognizers(); }
catch (Exception ex) { recognizers = new List<string>(); Console.Error.WriteLine(ex); }
Write(new { ready = true, recognizers });

string? line;
while ((line = Console.ReadLine()) != null)
{
    if (string.IsNullOrWhiteSpace(line)) continue;
    int id = 0;
    try
    {
        using var doc = JsonDocument.Parse(line);
        var root = doc.RootElement;
        id = root.GetProperty("id").GetInt32();
        var cmd = root.GetProperty("cmd").GetString();
        string? warning = null;
        object result;
        if (cmd == "recognize")
        {
            var name = root.TryGetProperty("recognizer", out var r) && r.ValueKind == JsonValueKind.String ? r.GetString() : null;
            if (!string.IsNullOrEmpty(name) && !recognizers.Contains(name))
            {
                warning = $"The handwriting recognizer '{name}' is not installed on this PC. The Windows default was used.";
                name = null;
            }
            result = await InkRecognitionService.RecognizeAsync(root.Deserialize<RecognizeRequest>(json)!, name);
        }
        else if (cmd == "recognizers")
        {
            result = recognizers = InkRecognitionService.ListRecognizers();   // also picks up newly installed ones
        }
        else throw new InvalidOperationException($"unknown command '{cmd}'");
        Write(new { id, ok = true, result, warning });
    }
    catch (Exception ex)
    {
        Write(new { id, ok = false, error = ex.Message });
    }
}
