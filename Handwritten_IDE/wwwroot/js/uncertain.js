// Decides which recognized words are "uncertain" and tells the editor to highlight them.
//
// The rule (chosen from the recognition test, see the thesis notes):
//   a word is uncertain if a Roslyn ERROR touches it (warnings are ignored)
//   or if it contains a name that C# does not know (wordanalysis.js).
// Words the user already checked (chose a candidate or "keep as written") are not flagged again.
//
// Highlight kinds: 'roslyn' (only a Roslyn error), 'vocab' (only an unknown name), 'both'.
// It is also the only place that asks Roslyn about the code. The answer goes to the editor, which shows
// the problems only on confirmed rows (rows without highlighted words, or rows the user typed in).
// Reads window.recognitionData (capture.js), sends the code to /api/validate, writes to window.editorApi.
(function () {
    const indentSpaces = () => (typeof INDENT_SPACES !== 'undefined' ? INDENT_SPACES : 4);

    let cache = { code: null, list: [] };   // Roslyn answer for the code it was asked about
    let requestId = 0;                      // bumped per request so late answers are ignored

    function classify(info) {
        const roslynErrors = info.roslyn.filter(d => d.severity === 'Error');
        const unknown = info.unknownNames.length > 0;
        if (roslynErrors.length && unknown) return 'both';
        if (roslynErrors.length) return 'roslyn';
        if (unknown) return 'vocab';
        return null;
    }

    // known: the diagnostics are Roslyn's answer for this code (false while the answer is still on its way)
    function apply(diagnostics, known) {
        const data = window.recognitionData;
        const analysis = wordAnalysis.analyse(data, diagnostics, indentSpaces());
        const marks = [];
        for (const key of Object.keys(analysis.rows)) {
            const row = Number(key);
            analysis.rows[row].forEach((info, index) => {
                const word = (data.words[row] || [])[index];
                if (!word || word.checked) return;
                const kind = classify(info);
                if (!kind) return;
                marks.push({
                    row, index, kind,
                    startColumn: info.range.start,
                    endColumn: info.range.end,
                    best: word.candidates[0] || '',
                    candidates: word.candidates.slice(),
                    roslyn: info.roslyn.filter(d => d.severity === 'Error').map(d => ({ id: d.id, message: d.message })),
                    unknownNames: info.unknownNames.slice()
                });
            });
        }
        editorApi.setMarks(marks);
        if (known) editorApi.setDiagnostics(diagnostics);
    }

    function refresh() {
        const code = wordAnalysis.analyse(window.recognitionData, [], indentSpaces()).code;
        if (!code) { cache = { code, list: [] }; editorApi.setMarks([]); editorApi.setDiagnostics([]); return; }
        if (code === cache.code) { apply(cache.list, true); return; }

        apply([], false);                    // unknown names are known at once; Roslyn errors follow
        const id = ++requestId;
        fetch('/api/validate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code })
        })
            .then(res => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json(); })
            .then(list => {
                if (id !== requestId) return;   // the code changed while waiting
                cache = { code, list };
                apply(list, true);
            })
            .catch(err => console.error('Uncertain-word check failed:', err));
    }

    window.uncertainApi = { refresh, classify };
})();