// Monaco editor showing the recognized code and the user's typed corrections.
// capture.js talks to it only through window.editorApi.
// uncertain.js sends the code to /api/validate and passes the result here (setDiagnostics); the
// returned Roslyn errors and warnings are shown as markers in the editor.
(function () {
    let editor = null;
    let pendingText = '';
    let marks = [];         // uncertain words to highlight: { row, index, kind, startColumn, endColumn, ... }
    let marksCollection = null;
    let programmatic = false;   // true while the app itself changes the text, so those changes are not treated as typing
    let syncedLines = [];       // the editor lines capture.js knows about
    let editHandler = null;     // called with [{ row, text }] when the user typed in some lines
    let hintTimer = null;

    window.editorApi = {
        // opts.keepLines: 0-based lines that must not be rewritten (the user is typing in them)
        setLines(lines, opts) {
            if (!editor) {
                pendingText = lines.join('\n');
                syncedLines = lines.slice();
                return;
            }
            const keep = new Set((opts && opts.keepLines) || []);
            const model = editor.getModel();
            const current = model.getLinesContent();
            programmatic = true;
            try {
                if (current.length !== lines.length) {
                    editor.setValue(lines.join('\n'));
                } else {
                    // Only the lines that differ are changed, so the cursor and the scroll position stay where they are
                    const edits = [];
                    for (let i = 0; i < lines.length; i++) {
                        if (current[i] !== lines[i] && !keep.has(i)) {
                            edits.push({ range: new monaco.Range(i + 1, 1, i + 1, current[i].length + 1), text: lines[i] });
                        }
                    }
                    if (edits.length) model.applyEdits(edits);
                }
            } finally {
                programmatic = false;
            }
            syncedLines = model.getLinesContent();
            pendingText = syncedLines.join('\n');
            // Old markers may point to outdated positions; uncertain.js sends the new problems shortly
            monaco.editor.setModelMarkers(model, 'roslyn', []);
        },
        // What is in the editor now, including anything the user typed
        getCode() {
            return editor ? editor.getValue() : pendingText;
        },
        setEditHandler(fn) {
            editHandler = fn;
        },
        layout() {
            if (editor) editor.layout();   // needed after the editor was hidden
        },
        // Highlights uncertain words. kind is 'roslyn', 'vocab' or 'both' (see uncertain.js).
        // Monaco moves the highlights along if the text is edited.
        setMarks(newMarks) {
            marks = newMarks;
            applyMarks();
            renderDiagnostics();   // the set of unconfirmed rows may have changed
        },
        setDiagnostics(list) {
            diagnostics = list;
            renderDiagnostics();
        },
        // Rows (1-based) that still have highlighted uncertain words
        getUnconfirmedRows() {
            return [...new Set(marks.map(m => m.row + 1))].sort((a, b) => a - b);
        }
    };

    function applyMarks() {
        if (!editor) return;                 // applied again once the editor exists
        const model = editor.getModel();
        const decorations = marks.map(m => ({
            range: model.validateRange(new monaco.Range(m.row + 1, m.startColumn, m.row + 1, m.endColumn)),
            options: { inlineClassName: 'word-' + m.kind }
        }));
        if (!marksCollection) marksCollection = editor.createDecorationsCollection();
        marksCollection.set(decorations);   // ranges come back in the same order as marks
    }

    function showHint(text) {
        const el = document.getElementById('recognizeStatus');
        if (!el) return;
        el.textContent = `(${text})`;
        clearTimeout(hintTimer);
        hintTimer = setTimeout(() => { if (el.textContent === `(${text})`) el.textContent = ''; }, 3500);
    }

    // The user typed in the editor. One editor line is one handwriting row, so line breaks are not allowed:
    // such a change is undone. Changed lines are passed on to capture.js.
    function handleUserEdit() {
        const model = editor.getModel();
        if (model.getLinesContent().length !== syncedLines.length) {
            programmatic = true;
            try { editor.trigger('guard', 'undo', null); } finally { programmatic = false; }
            showHint('Line breaks are not allowed here. Use the row menu to add or remove rows.');
            if (model.getLinesContent().length !== syncedLines.length) {   // the undo did not restore it: put the old text back
                programmatic = true;
                try { editor.setValue(syncedLines.join('\n')); } finally { programmatic = false; }
            }
        }
        const after = model.getLinesContent();
        const changed = [];
        for (let i = 0; i < after.length; i++) {
            if (after[i] !== syncedLines[i]) changed.push({ row: i, text: after[i] });
        }
        syncedLines = after;
        if (changed.length && editHandler) editHandler(changed);
    }

    // Tapping a highlighted word opens the alternatives list (correction.js)
    function handleMouseDown(e) {
        if (!marksCollection || !e.target.position || !window.correctionUi) return;
        const ranges = marksCollection.getRanges();
        const i = ranges.findIndex(r => r.containsPosition(e.target.position));
        if (i < 0) return;

        const pos = editor.getScrolledVisiblePosition(ranges[i].getStartPosition());
        const box = editor.getDomNode().getBoundingClientRect();
        correctionUi.open(marks[i], { x: box.left + pos.left, top: box.top + pos.top, bottom: box.top + pos.top + pos.height });

        // The tap should not bring up the on-screen keyboard
        setTimeout(() => { const t = editor.getDomNode().querySelector('textarea'); if (t) t.blur(); }, 0);
    }

    // Roslyn problems of the current code, as passed on by uncertain.js. Problems on rows that still have
    // uncertain words are hidden: they may be recognition errors and not mistakes in the program.
    let diagnostics = [];

    function renderDiagnostics() {
        const unconfirmed = new Set(marks.map(m => m.row));
        const shown = diagnostics.filter(d => !unconfirmed.has(d.startLine - 1));   // a problem belongs to its first line
        const hidden = diagnostics.filter(d => unconfirmed.has(d.startLine - 1));
        if (editor) showMarkers(shown);
        showProblems(shown, hidden);
    }

    function showMarkers(diagnostics) {
        const model = editor.getModel();
        const markers = diagnostics.map(d => {
            let startColumn = d.startColumn;
            let endColumn = d.endColumn;

            // Errors such as "; expected" have an empty range, which would be
            // invisible, so widen them to one character.
            if (d.startLine === d.endLine && startColumn === endColumn) {
                const max = model.getLineMaxColumn(d.startLine);
                if (endColumn < max) endColumn++;
                else startColumn = Math.max(1, startColumn - 1);
            }

            return {
                severity: d.severity === 'Error'
                    ? monaco.MarkerSeverity.Error
                    : monaco.MarkerSeverity.Warning,
                message: `${d.id}: ${d.message}`,
                startLineNumber: d.startLine,
                startColumn: startColumn,
                endLineNumber: d.endLine,
                endColumn: endColumn
            };
        });
        monaco.editor.setModelMarkers(model, 'roslyn', markers);
    }

    function showProblems(diagnostics, hidden) {
        const list = document.getElementById('problems');
        const count = document.getElementById('problemCount');
        list.innerHTML = '';

        if (hidden && hidden.length) {
            const rows = [...new Set(hidden.map(d => d.startLine))].sort((a, b) => a - b);
            const li = document.createElement('li');
            li.className = 'hidden-note';
            li.textContent = `${hidden.length} problem(s) hidden: row(s) ${rows.join(', ')} still have uncertain words`;
            list.appendChild(li);
        }

        if (diagnostics.length === 0) {
            if (hidden && hidden.length) { count.textContent = ''; return; }
            const li = document.createElement('li');
            li.className = 'none';
            li.textContent = 'No problems';
            list.appendChild(li);
            count.textContent = '';
            return;
        }

        const errors = diagnostics.filter(d => d.severity === 'Error').length;
        const warnings = diagnostics.length - errors;
        count.textContent = `(${errors} error(s), ${warnings} warning(s))`;

        for (const d of diagnostics) {
            const li = document.createElement('li');
            li.className = d.severity === 'Error' ? 'error' : 'warning';
            li.textContent = `Line ${d.startLine}: ${d.id}: ${d.message}`;
            list.appendChild(li);
        }
    }

    require.config({
        paths: { vs: 'https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/vs' }
    });

    require(['vs/editor/editor.main'], function () {
        window.addEventListener('themechange', () => monaco.editor.setTheme(themeApi.monacoTheme()));
        editor = monaco.editor.create(document.getElementById('editor'), {
            theme: themeApi.monacoTheme(),
            value: pendingText,
            language: 'csharp',
            readOnly: false,
            automaticLayout: true,
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            fontSize: 14,
            tabSize: 4,                 // equals INDENT_SPACES in capture.js
            insertSpaces: true,
            detectIndentation: false
        });
        syncedLines = editor.getModel().getLinesContent();
        editor.onDidChangeModelContent(() => { if (!programmatic) handleUserEdit(); });
        editor.onDidBlurEditorText(() => { if (window.evalLog) evalLog.typingBlur(); });   // keyboard put away
        applyMarks();
        editor.onMouseDown(handleMouseDown);
        renderDiagnostics();
    });
})();