// Decides which recognized words are "uncertain" and tells the editor to highlight them.
//
// The rule (chosen from the recognition test, see the thesis notes):
//   a word is uncertain if a Roslyn ERROR touches it (warnings are ignored)
//   or if it contains a name that C# does not know (wordanalysis.js).
// Words the user already checked (chose a candidate or "keep as written") are not flagged again.
//
// Highlight kinds: 'roslyn' (only a Roslyn error), 'vocab' (only an unknown name), 'both'.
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

    function apply(diagnostics) {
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
    }

    function refresh() {
        const code = wordAnalysis.analyse(window.recognitionData, [], indentSpaces()).code;
        if (!code) { cache = { code, list: [] }; editorApi.setMarks([]); return; }
        if (code === cache.code) { apply(cache.list); return; }

        apply([]);                           // unknown names are known at once; Roslyn errors follow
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
                apply(list);
            })
            .catch(err => console.error('Uncertain-word check failed:', err));
    }

    window.uncertainApi = { refresh, classify };
})();