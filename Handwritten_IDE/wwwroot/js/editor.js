// Monaco editor showing the recognized code (read-only for now).
// capture.js talks to it only through window.editorApi.
// Every time the code changes it is sent to /api/validate and the
// returned Roslyn errors and warnings are shown as markers in the editor.
(function () {
    let editor = null;
    let pendingText = '';
    let validationId = 0;   // bumped on every change so late responses are ignored
    let marks = [];         // uncertain words to highlight: { row, index, kind, startColumn, endColumn, ... }
    let marksCollection = null;

    window.editorApi = {
        setLines(lines) {
            pendingText = lines.join('\n');
            if (editor) editor.setValue(pendingText);
            validate(pendingText);
        },
        getCode() {
            return pendingText;
        },
        layout() {
            if (editor) editor.layout();   // needed after the editor was hidden
        },
        // Highlights uncertain words. kind is 'roslyn', 'vocab' or 'both' (see uncertain.js).
        // Monaco moves the highlights along if the text is edited.
        setMarks(newMarks) {
            marks = newMarks;
            applyMarks();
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

    async function validate(code) {
        const myId = ++validationId;
        if (!editor) return;

        // Remove old markers straight away, they may point to outdated positions
        monaco.editor.setModelMarkers(editor.getModel(), 'roslyn', []);
        if (!code.trim()) {
            showProblems([]);
            return;
        }

        try {
            const res = await fetch('/api/validate', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code })
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const diagnostics = await res.json();

            if (myId !== validationId) return;   // the code changed while waiting
            showMarkers(diagnostics);
            showProblems(diagnostics);
        } catch (err) {
            console.error('Validation failed:', err);
        }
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

    function showProblems(diagnostics) {
        const list = document.getElementById('problems');
        const count = document.getElementById('problemCount');
        list.innerHTML = '';

        if (diagnostics.length === 0) {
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
        editor = monaco.editor.create(document.getElementById('editor'), {
            value: pendingText,
            language: 'csharp',
            readOnly: false,
            automaticLayout: true,
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            fontSize: 14
        });
        applyMarks();
        editor.onMouseDown(handleMouseDown);
        validate(pendingText);
    });
})();