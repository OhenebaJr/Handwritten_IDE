# Handwritten C# (VS Code extension)

Write C# with a stylus in a writing pad beside the code editor. Each ruled row of the pad
is one line of the open `.cs` file. Strokes are recognized by the Windows ink recognizer
through the Handwritten_IDE recognition server.

Step 3: uncertain words are highlighted and can be corrected from the recognizer's alternatives.

## Use
1. Start the Handwritten_IDE server on the Windows machine (port 5000).
2. Open a `.cs` file, then run **Handwritten C#: Open Writing Pad** from the Command Palette.
3. Write with the stylus. Use a finger to scroll the pad.

Setting `handwrittenCsharp.serverUrl` changes the server address (default `http://localhost:5000`).

## Writing pad
- Pen writes, finger scrolls. **Eraser** removes whole strokes.
- Tap a row number for: insert row above/below, add/remove indentation (1 step = 4 spaces), delete row.
- Scrolling the pad scrolls the editor to the same line, and the other way round.
- The log at the bottom shows, per recognition: total time, server time, tunnel time, request size and the time to write into the editor.

## Uncertain words and correction
- The row text is built from the recognizer's words with the same spacing rules as the web app (`lib/spacing.js`).
- A word is highlighted when a Roslyn error touches it (orange) or it contains a name C# does not know (purple),
  or both (orange with a purple underline). The rules are the web app's (`lib/wordanalysis.js`).
- Tap a highlighted word in the editor to open the list: the recognizer's other readings and **Keep as written**.
  The command **Handwritten C#: Show Alternatives for Word** does the same for the word at the cursor.
- A chosen or kept word stays that way when the row is recognized again, unless strokes were added or erased on top of it.
- Roslyn problems (from the server's `/api/validate`) are shown in the Problems panel only for confirmed rows
  (rows without highlighted words). The status bar shows how many are hidden.
- Typing in the editor replaces the row's recognized text. Adding or removing lines in the editor moves the pad's rows with them.
