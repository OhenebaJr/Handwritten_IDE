// Debug view for the recognizer output (phase 1 of the correction work).
// Shows every recognized word with all of its candidate readings and its bounding box, plus the two
// signals that may decide "uncertain word": Roslyn diagnostics touching the word and names in the word
// that C# does not know (see wordanalysis.js). Exports the same data as a JSON file.
// It only reads window.recognitionData (set up in capture.js) and changes nothing in the app.
(function () {
    const btn = document.getElementById('debugBtn');
    const panel = document.getElementById('debugPanel');
    const body = document.getElementById('debugBody');
    const dumpBtn = document.getElementById('dumpBtn');
    const statusEl = document.getElementById('debugStatus');

    let visible = false;
    let lastDiag = { code: null, list: [] };   // Roslyn result for the code it was asked about
    let requestId = 0;                         // bumped per request so late answers are ignored

    const indentSpaces = () => (typeof INDENT_SPACES !== 'undefined' ? INDENT_SPACES : 4);

    async function fetchDiagnostics(code) {
        const res = await fetch('/api/validate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code })
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
    }

    // Analysis of the current recognition result. Roslyn is asked in the background when the code changed.
    function currentAnalysis() {
        const data = window.recognitionData;
        let a = wordAnalysis.analyse(data, [], indentSpaces());
        if (a.code === lastDiag.code) {
            statusEl.textContent = `(Roslyn: ${lastDiag.list.length} diagnostic(s))`;
            return wordAnalysis.analyse(data, lastDiag.list, indentSpaces());
        }
        if (!a.code) { lastDiag = { code: a.code, list: [] }; statusEl.textContent = ''; return a; }
        statusEl.textContent = '(Roslyn: checking...)';
        const code = a.code, id = ++requestId;
        fetchDiagnostics(code).then(list => {
            if (id !== requestId) return;
            lastDiag = { code, list };
            if (visible) render();
        }).catch(err => {
            if (id === requestId) statusEl.textContent = `(Roslyn failed: ${err.message})`;
        });
        return a;
    }

    function sortedRows() {
        const data = window.recognitionData;
        return data ? Object.keys(data.words).map(Number).sort((a, b) => a - b) : [];
    }

    function cell(tr, text, className) {
        const td = document.createElement('td');
        td.textContent = text;
        if (className) td.className = className;
        tr.appendChild(td);
        return td;
    }

    function render() {
        body.textContent = '';
        const data = window.recognitionData;
        const analysis = currentAnalysis();
        for (const r of sortedRows()) {
            const words = data.words[r] || [];
            words.forEach((w, i) => {
                const tr = document.createElement('tr');
                const cands = w.candidates || [];
                const info = (analysis.rows[r] || [])[i] || { roslyn: [], unknownNames: [] };
                cell(tr, i === 0 ? String(r + 1) : '');      // row numbers are shown 1-based like the gutter
                cell(tr, String(i + 1));
                cell(tr, cands[0] || '', 'best');
                const td = cell(tr, '', 'cands');
                cands.forEach((c, k) => {
                    const span = document.createElement('span');
                    span.textContent = c;
                    if (k === 0) span.className = 'first';
                    td.appendChild(span);
                    if (k < cands.length - 1) td.appendChild(document.createTextNode('  |  '));
                });
                cell(tr, String(cands.length));
                cell(tr, info.roslyn.map(d => d.id).join(', '), info.roslyn.length ? 'flag' : '');
                cell(tr, info.unknownNames.join(', '), info.unknownNames.length ? 'flag' : '');
                cell(tr, [w.x, w.y, w.width, w.height].map(v => Math.round(v)).join(', '));
                body.appendChild(tr);
            });
        }
        if (!body.children.length) {
            const tr = document.createElement('tr');
            const td = cell(tr, '(nothing recognized yet)');
            td.colSpan = 8;
            body.appendChild(tr);
        }
    }

    async function buildDump() {
        const data = window.recognitionData;
        let a = wordAnalysis.analyse(data, [], indentSpaces());
        let diagnostics = [], roslynError = null;
        if (a.code) {
            try {
                diagnostics = a.code === lastDiag.code ? lastDiag.list : await fetchDiagnostics(a.code);
                lastDiag = { code: a.code, list: diagnostics };
            } catch (err) { roslynError = err.message; }
        }
        a = wordAnalysis.analyse(data, diagnostics, indentSpaces());
        return {
            exportedAt: new Date().toISOString(),
            note: 'Row numbers are 1-based like the gutter. Candidates are in the recognizer order, first = best. ' +
                'roslyn = diagnostics touching the word; unknownNames = names in the word that are not C# keywords, ' +
                'known .NET names or declared in the code.',
            roslynError,
            codeSent: a.code,
            diagnostics,
            rows: sortedRows().map(r => ({
                row: r + 1,
                indentSteps: data.indent[r] || 0,
                text: data.rows[r] || '',
                typedText: data.override && data.override[r] !== undefined ? data.override[r] : null,
                words: (data.words[r] || []).map((w, i) => {
                    const info = (a.rows[r] || [])[i] || { roslyn: [], unknownNames: [] };
                    return {
                        index: i + 1,
                        best: (w.candidates || [])[0] || '',
                        candidates: w.candidates || [],
                        candidateCount: (w.candidates || []).length,
                        roslyn: info.roslyn.map(d => ({ severity: d.severity, id: d.id, message: d.message })),
                        unknownNames: info.unknownNames,
                        checked: !!w.checked,
                        method: w.method || null,
                        original: w.original === undefined ? null : w.original,
                        box: { x: w.x, y: w.y, width: w.width, height: w.height }
                    };
                })
            }))
        };
    }

    btn.addEventListener('click', () => {
        visible = !visible;
        panel.hidden = !visible;
        btn.textContent = visible ? 'Debug words: on' : 'Debug words: off';
        btn.setAttribute('aria-pressed', String(visible));
        btn.classList.toggle('active', visible);
        if (visible) render();
    });

    dumpBtn.addEventListener('click', async () => {
        const blob = new Blob([JSON.stringify(await buildDump(), null, 1)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'recognition-dump.json';
        a.click();
        URL.revokeObjectURL(a.href);
    });

    window.debugApi = {
        // Called by capture.js whenever the recognized rows changed
        refresh() { if (visible) render(); }
    };
})();