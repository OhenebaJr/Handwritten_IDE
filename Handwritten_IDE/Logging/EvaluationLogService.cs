using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace Handwritten_IDE.Logging;

// Result returned to the browser after a log was saved
public record LogSaved(string FileName, string FullPath);

// Saves the log of one test (written by evallog.js in the browser) as a JSON file in the "logs" folder
// next to the application. The browser only sends the log; the file is written here on the server.
public static class EvaluationLogService
{
    private static readonly JsonSerializerOptions Indented = new() { WriteIndented = true };

    public static LogSaved Save(JsonElement log, string contentRoot)
    {
        var node = JsonNode.Parse(log.GetRawText()) as JsonObject
            ?? throw new InvalidOperationException("The log must be a JSON object.");

        node["server"] = new JsonObject
        {
            ["savedAt"] = DateTime.Now.ToString("o"),
            ["os"] = RuntimeInformation.OSDescription,
            ["dotnet"] = RuntimeInformation.FrameworkDescription
        };

        // File name: test-<name>-<date>_<time>.json (the name is optional and cleaned up)
        var testName = (node["test"] as JsonObject)?["name"]?.ToString() ?? "";
        var safeName = Regex.Replace(testName, "[^A-Za-z0-9_-]+", "-").Trim('-');
        if (safeName.Length > 40) safeName = safeName.Substring(0, 40);
        var stamp = DateTime.Now.ToString("yyyy-MM-dd_HH-mm-ss");
        var baseName = safeName.Length > 0 ? $"test-{safeName}-{stamp}" : $"test-{stamp}";

        var dir = Path.Combine(contentRoot, "logs");
        Directory.CreateDirectory(dir);
        var path = Path.Combine(dir, baseName + ".json");
        for (var n = 2; File.Exists(path); n++)
        {
            path = Path.Combine(dir, $"{baseName}-{n}.json");
        }

        File.WriteAllText(path, node.ToJsonString(Indented));
        return new LogSaved(Path.GetFileName(path), path);
    }
}
