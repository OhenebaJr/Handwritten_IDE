# Handwritten C# (VS Code extension)

Write C# with a stylus in a writing pad beside the code editor. Each ruled row of the pad
is one line of the open `.cs` file. Strokes are recognized by the Windows ink recognizer
through the Handwritten_IDE recognition server.

Step 2: writing pad with eraser, row menu (insert, delete, indent), scroll sync with the editor, and latency measurements.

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
