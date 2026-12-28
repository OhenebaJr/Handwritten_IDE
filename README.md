# Handwritten C# Code Input with a Digital Pen

An alternative way to write C# code: by hand, with a digital pen, for people who prefer writing or
who learn and work better that way. Handwriting is recognized by the Windows handwriting recognizer,
turned into code, and words the system is unsure about are highlighted so they can be corrected
with one tap.

This repository holds the two parts of a bachelor thesis project:

| Folder | What it is |
|---|---|
| [`vscode-extension/`](vscode-extension) | **Handwritten C#**, the Visual Studio Code extension: a writing pad beside the code editor. This is the product. |
| [`Handwritten_IDE/`](Handwritten_IDE) | The web app it grew out of: a light browser IDE with a writing canvas, the Monaco editor and Roslyn. This is the proof of concept. |

## The VS Code extension

A writing pad opens beside the code editor; each ruled row is one line of the open file. The
recognizer is bundled with the extension and runs on the PC, so no server or cloud service is
needed. Highlighted uncertain words, automatic fixes for common misreadings in C#, Undo, a row menu
and saved handwriting are included. On a tablet such as an iPad, VS Code is opened in the browser
through a Remote Tunnel to the Windows PC.

- **Install**: search for **Handwritten C#** in the VS Code Extensions view, or download the `.vsix`
  from [Releases](https://github.com/OhenebaJr/Handwritten_IDE/releases) and use
  *Extensions > ... > Install from VSIX*.
- **Requirements**: Windows 10 (2004 or later) or 11 with a handwriting recognizer, the .NET 10
  runtime or SDK, and for C# the C# Dev Kit extension.
- **Details**: see the [extension README](vscode-extension/README.md).

Built and tested for C#; other languages can be written but are untested.

### Building the extension

```
dotnet publish vscode-extension/recognizer -c Release -o vscode-extension/bin/recognizer
cd vscode-extension
npx @vscode/vsce package
```

The recognizer helper (`vscode-extension/recognizer`) has to be built on Windows. It uses the web
app's `Handwritten_IDE/Ink/InkRecognitionService.cs`, so both parts recognize with the same code.

## The web app (proof of concept)

An ASP.NET Core app that runs on Windows. The browser captures pen strokes on a canvas, the server
recognizes them with the Windows handwriting recognizer, and the code is shown in the Monaco editor,
checked with Roslyn and run on the server.

1. Open `Handwritten_IDE.slnx` in Visual Studio on Windows and run the `http` profile (port 5000).
2. On a tablet on the same network, open `http://<the PC's address>:5000` in the browser.

## License

The whole repository, the web app and the VS Code extension, is under the [MIT license](LICENSE).
The extension also bundles two Microsoft files under their own terms; see
[THIRD-PARTY-NOTICES.md](vscode-extension/THIRD-PARTY-NOTICES.md).
