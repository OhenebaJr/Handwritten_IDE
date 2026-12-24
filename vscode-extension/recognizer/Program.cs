// Recognition helper for the VS Code extension.
// The extension starts this program and talks to it through standard input and output, one JSON
// object per line, so no web server or network port is needed:
//   request:  {"id":1,"cmd":"recognize","strokes":[...]}   (same strokes as POST /api/recognize)
//             {"id":2,"cmd":"recognizers"}
//   response: {"id":1,"ok":true,"result":[...]}              (same rows as /api/recognize returns)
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
        object result = cmd switch
        {
            "recognize" => await InkRecognitionService.RecognizeAsync(root.Deserialize<RecognizeRequest>(json)!),
            "recognizers" => InkRecognitionService.ListRecognizers(),
            _ => throw new InvalidOperationException($"unknown command '{cmd}'")
        };
        Write(new { id, ok = true, result });
    }
    catch (Exception ex)
    {
        Write(new { id, ok = false, error = ex.Message });
    }
}
