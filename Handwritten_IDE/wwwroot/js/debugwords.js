// Debug view for the recognizer output (phase 1 of the correction work).
// Shows every recognized word with all of its candidate readings and its bounding box, and exports
// the same data as a JSON file, so the rule for "uncertain word" can be chosen from real data.
// It only reads window.recognitionData (set up in capture.js) and changes nothing in the app.
(function () {
    const btn = document.getElementById('debugBtn');
    const panel = document.getElementById('debugPanel');
    const body = document.getElementById('debugBody');
    const dumpBtn = document.getElementById('dumpBtn');

    let visible = false;

    function sortedRows() {
        const data = window.recognitionData;
        if (!data) return [];
        return Object.keys(data.words).map(Number).sort((a, b) => a - b);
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
        for (const r of sortedRows()) {
            const words = data.words[r] || [];
            words.forEach((w, i) => {
                const tr = document.createElement('tr');
                const cands = w.candidates || [];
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
                cell(tr, [w.x, w.y, w.width, w.height].map(v => Math.round(v)).join(', '));
                body.appendChild(tr);
            });
        }
        if (!body.children.length) {
            const tr = document.createElement('tr');
            const td = cell(tr, '(nothing recognized yet)');
            td.colSpan = 6;
            body.appendChild(tr);
        }
    }

    function buildDump() {
        const data = window.recognitionData;
        return {
            exportedAt: new Date().toISOString(),
            note: 'Row numbers are 1-based like the gutter. Candidates are in the recognizer order, first = best.',
            rows: sortedRows().map(r => ({
                row: r + 1,
                indentSteps: data.indent[r] || 0,
                text: data.rows[r] || '',
                words: (data.words[r] || []).map((w, i) => ({
                    index: i + 1,
                    best: (w.candidates || [])[0] || '',
                    candidates: w.candidates || [],
                    candidateCount: (w.candidates || []).length,
                    box: { x: w.x, y: w.y, width: w.width, height: w.height }
                }))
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

    dumpBtn.addEventListener('click', () => {
        const blob = new Blob([JSON.stringify(buildDump(), null, 1)], { type: 'application/json' });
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