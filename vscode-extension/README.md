# Handwritten C#

Write code with a digital pen in Visual Studio Code. A writing pad opens beside the code editor:
each ruled row of the pad is one line of the open file. Your handwriting is recognized by the
Windows handwriting recognizer, written into the editor, and checked, so words the system is unsure
about are highlighted and can be corrected with one tap.

It is an alternative way to write code, for people who prefer writing by hand or who learn and work
better that way. Built and tested for C#.

## Features

- **Writing pad beside the editor**: pen writes, finger scrolls. Rows are recognized shortly after
  you lift the pen, and the text appears on the matching line of the code file.
- **Recognition on your own PC**: the Windows handwriting recognizer is bundled with the extension.
  No cloud service and no account are needed, and your handwriting does not leave the PC.
- **Uncertain words are highlighted**: a word is highlighted when an error that VS Code reports
  touches it (orange), when it contains a name C# does not know (purple), or both. Tap it to see the
  recognizer's other readings or keep it as written.
- **Common recognition mistakes are fixed automatically** in C# files, for example `= =` → `==`,
  `Console-WriteLine` → `Console.WriteLine`, `1/` → `//` and `Readline` → `ReadLine`. When a word
  is not a known C# name but one of the recognizer's other readings is, that reading is used.
  A fixed word has a dotted underline; tap it to go back to what was recognized.
- **Corrections are kept**: a word you chose stays chosen when the row is recognized again, unless
  you write or erase on top of it.
- **Pad tools**: Pen and Eraser, Undo, Clear (asks first), and a row menu (tap a row number) to
  insert or delete rows and add or remove indentation.
- **Type when it is quicker**: typing in the editor replaces a row's recognized text, and lines you
  add or remove in the editor move the pad's rows with them.
- **Your handwriting is saved** next to the code file (`Program.cs` → `Program.cs.ink.json`) and
  comes back when you open the pad on that file again.
- **Works on a tablet**: open VS Code in the tablet's browser through a Remote Tunnel to the Windows
  PC, and write on the tablet.

## Requirements

- **Windows 10 (version 2004 or later) or Windows 11** with a handwriting recognizer installed.
  English handwriting usually comes with an English Windows; other languages are added under
  Settings > Time & language > Language & region > (language) > Language options > Handwriting.
- **The .NET 10 runtime or SDK** (the recognizer runs on .NET).
- **For C#**: the [C# Dev Kit](https://marketplace.visualstudio.com/items?itemName=ms-dotnettools.csdevkit)
  extension (or the C# extension alone) and the code in a project, for example `dotnet new console`.
  Checking and running the code are done by these extensions as usual.
- **A pen**: a Windows PC with a pen, or a tablet with a stylus connected through a Remote Tunnel.
  With the **Finger Writing** setting you can also write with a finger.

## Getting started

### On a Windows PC with a pen

1. Install this extension and C# Dev Kit.
2. Open a project folder and a code file.
3. Tap the **pen button** in the editor's title bar (or run **Handwritten C#: Open Writing Pad**
   from the Command Palette).

### On a tablet (for example an iPad), with the Windows PC doing the work

1. On the PC, in VS Code: click the account icon (bottom left) > **Turn on Remote Tunnel Access**,
   and sign in with GitHub or a Microsoft account.
2. On the tablet, open [vscode.dev](https://vscode.dev) in the browser, sign in with the same
   account and pick the PC. Open the project folder.
3. In that window, install this extension and C# Dev Kit from the Extensions view. They are
   installed on the PC, where they run.
4. Open a code file and tap the **pen button** in the editor's title bar.

## Using the writing pad

| What | How |
|---|---|
| Write | Pen on the pad; each row becomes the line with the same number |
| Scroll | One finger (two fingers when Finger Writing is on) |
| Erase strokes | **Eraser**, then touch the strokes |
| Undo | **Undo** removes the last stroke or puts back the last eraser swipe |
| Insert, delete or indent a row | Tap the row number |
| Correct a highlighted word | Tap the word in the editor and pick a reading, or **Keep as written** |
| See what is being recognized | A blue bar in the row-number column marks rows waiting for recognition |

## Settings

| Setting | Default | What it does |
|---|---|---|
| Recognizer | (Windows default) | Which installed handwriting recognizer to use. Run **Handwritten C#: Choose Handwriting Recognizer** to pick from a list |
| Recognition Delay | 800 ms | Pause after you lift the pen before rows are recognized |
| Row Height | 35 px | Height of a writing row (files with saved handwriting keep theirs) |
| Ink Width | 2 px | Thickness of the ink |
| Finger Writing | off | Also write with a finger; two fingers scroll |
| Test Log | off | Also write a detailed log (every recognition, highlight and correction, with timings) to `<file>.log.txt` next to the code file |
| Server Url | (empty) | Recognize with a Handwritten_IDE server instead of the bundled recognizer |

## Commands

- **Handwritten C#: Open Writing Pad**
- **Handwritten C#: Choose Handwriting Recognizer**
- **Handwritten C#: Show Alternatives for Word**: the readings of the highlighted word at the cursor

## Languages

Built and tested for C#. The pad can be opened on any file, so other programming languages can be
written too, but they have not been tested and may not work properly: their words are joined with
single spaces, only the language extension's errors highlight words, and the automatic corrections
and the unknown-name check are C# only.

## Known limitations

- Recognition needs Windows, because it uses the Windows handwriting recognizer.
- Through a Remote Tunnel the code appears in the editor about half a second after recognition
  starts (the tunnel goes over the internet); the first row of a session takes about a second.
- Strokes written in the last moment before the pad is closed, before they are recognized, are not
  saved.
- One writing pad at a time, for one file.
- Selection and zoom are turned off inside the pad only; the rest of the vscode.dev page can still
  zoom on a tablet.

## Privacy

Handwriting is recognized on the PC by Windows. With the default settings the extension sends
nothing over the network itself (only when Server Url is set does it send strokes to that server).
With a Remote Tunnel, VS Code carries the pad's strokes from the tablet to the PC.

## Background

This extension is the product of a bachelor thesis on handwritten C# code input with a digital pen.
The web app in the [same repository](https://github.com/OhenebaJr/Handwritten_IDE) is the proof of
concept it is built on.

## License

MIT. The bundled recognizer helper also includes two unmodified Microsoft files that are under
their own terms; see THIRD-PARTY-NOTICES.md in the extension.
