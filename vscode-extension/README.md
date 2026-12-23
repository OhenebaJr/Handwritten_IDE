# Handwritten C# (VS Code extension)

Write C# with a stylus in a writing pad beside the code editor. Each ruled row of the pad
is one line of the open `.cs` file. Strokes are recognized by the Windows ink recognizer
through the Handwritten_IDE recognition server.

Step 4: errors come from VS Code (the C# extension) instead of the server's own Roslyn check.

## Use
1. Start the Handwritten_IDE server on the Windows machine (port 5000). It is used only for
   handwriting recognition (`/api/recognize`).
2. Open a `.cs` file, then run **Handwritten C#: Open Writing Pad** from the Command Palette.
3. Write with the stylus. Use a finger to scroll the pad.

Setting `handwrittenCsharp.serverUrl` changes the server address (default `http://localhost:5000`).

## Writing pad
- Pen writes, finger scrolls. **Eraser** removes whole strokes.
- Tap a row number for: insert row above/below, add/remove indentation (1 step = 4 spaces), delete row.
- Scrolling the pad scrolls the editor to the same line, and the other way round.
- The log at the bottom shows, per recognition: total time, server time, tunnel time, request size and the time to write into the editor.


## Requirements
- The Handwritten_IDE server (Windows, for the Windows ink recognizer).
- For C#: the .NET SDK and the **C# Dev Kit** extension (or the C# extension alone), with the file in a
  project (for example `dotnet new console`). Errors and running the program come from these extensions.

## Uncertain words and correction
- A word is highlighted when an error that VS Code reports for the file touches it (orange), when it
  contains a name C# does not know (purple), or both (orange with a purple underline). The rule and the
  name lists are the web app's (`lib/wordanalysis.js`, copied unchanged).
- Tap a highlighted word in the editor to open the list: the recognizer's other readings and **Keep as written**.
  The command **Handwritten C#: Show Alternatives for Word** does the same for the word at the cursor.
- A chosen or kept word stays that way when the row is recognized again, unless strokes were added or erased on top of it.
- Typing in the editor replaces the row's recognized text. Adding or removing lines in the editor moves the pad's rows with them.

## Languages
Built and tested for C#. For `.cs` files the row text uses the web app's spacing rules (`lib/spacing.js`)
and the unknown-name check is on. Other languages are untested and may not work properly: their words are
joined with single spaces and only the language extension's errors mark words as uncertain.
