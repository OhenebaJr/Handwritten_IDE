// Log of one test for the evaluation. Collects what happens while the IDE is used (strokes, recognitions,
// corrections, typing in the editor, runs) and, when "Generate log file" is pressed, sends it with a summary
// to the server (/api/log), which saves it as a file in its "logs" folder.
// Pressing the button does not stop the log: the next press writes a new file with everything so far.
// The Clear button starts a new test (reset).
//
// Row numbers inside the log are 1-based like the gutter. Times in ms are counted from the start of the test.
//
// How the measures are defined:
//   time to correct (chosen candidate or kept as written): from tapping the highlighted word to the choice
//   time to correct (typed): from tapping the highlighted word on that row (if one was tapped and not yet
//       corrected), otherwise from the first key press, to the last key press. Typing is "done" after
//       TYPING_PAUSE_MS without typing or when the editor loses focus (keyboard put away).
//   accuracy of a row: the last text the recognizer gave for the row before the first correction on it,
//       compared with the text of the row when the log is generated (edit distance).
(function () {
    const TYPING_PAUSE_MS = 3000;

    let test, events, rowState, typing, lastTap, currentTap, typingTimer;

    const now = () => Math.round(performance.now() - test.startMs);

    function add(type, data) {
        const e = Object.assign({ t: now(), at: new Date().toISOString(), type }, data);
        events.push(e);
        return e;
    }

    function stateOf(row) {
        let s = rowState.get(row);
        if (!s) {
            s = { raw: null, recognitions: 0, firstCorrectionMs: null, corrections: { candidate: 0, kept: 0, typed: 0 } };
            rowState.set(row, s);
        }
        return s;
    }

    function reset(reason) {
        clearTimeout(typingTimer);
        test = { id: Math.random().toString(36).slice(2, 10), startedAt: new Date().toISOString(), startMs: performance.now() };
        events = [];
        rowState = new Map();    // row (0-based) -> recognition and correction state
        typing = new Map();      // row -> typing session in progress
        lastTap = new Map();     // row -> last tapped word that was not corrected
        currentTap = null;       // the word whose alternatives list is open
        add('test-start', { reason });
    }

    // ---- Events from the rest of the app ----
    function event(type, data) { add(type, data || {}); }

    // A recognition request finished. results are the rows as the recognizer returned them.
    function recognition(rowsSent, durationMs, results, strokeCounts) {
        const byRow = new Map(results.map(rr => [rr.row, rr]));
        for (const r of rowsSent) {
            const s = stateOf(r);
            s.recognitions++;
            if (s.firstCorrectionMs === null) s.raw = byRow.has(r) ? byRow.get(r).text : '';
        }
        add('recognition', {
            rows: rowsSent.map(r => r + 1),
            strokes: strokeCounts,
            durationMs,
            results: results.map(rr => ({
                row: rr.row + 1,
                text: rr.text,
                words: rr.words.map(w => ({
                    candidates: w.candidates,
                    box: { x: Math.round(w.x), y: Math.round(w.y), width: Math.round(w.width), height: Math.round(w.height) }
                }))
            }))
        });
    }

    // The alternatives list was opened for an uncertain word
    function tapOpened(mark) {
        currentTap = { row: mark.row, index: mark.index, ms: now(), mark };
        add('tap', {
            row: mark.row + 1, wordIndex: mark.index + 1, word: mark.best, flag: mark.kind,
            roslyn: mark.roslyn.map(d => d.id), unknownNames: mark.unknownNames
        });
    }

    // The list was closed without a choice
    function tapClosed() {
        if (!currentTap) return;
        add('tap-cancel', { row: currentTap.row + 1, wordIndex: currentTap.index + 1, durationMs: now() - currentTap.ms });
        lastTap.set(currentTap.row, { ms: currentTap.ms });
        currentTap = null;
    }

    // A word was changed with the alternatives list: method is 'candidate' or 'kept'
    function correction(c) {
        const tap = currentTap && currentTap.row === c.row && currentTap.index === c.index ? currentTap : null;
        const endMs = now();
        add('correction', {
            row: c.row + 1, wordIndex: c.index + 1, method: c.method,
            original: c.original, result: c.result, candidateRank: c.candidateRank === undefined ? null : c.candidateRank + 1,
            flag: tap ? tap.mark.kind : null,
            roslyn: tap ? tap.mark.roslyn.map(d => d.id) : [],
            unknownNames: tap ? tap.mark.unknownNames : [],
            candidatesShown: tap ? tap.mark.candidates : null,
            tapMs: tap ? tap.ms : null,
            timeToCorrectMs: tap ? endMs - tap.ms : null
        });
        const s = stateOf(c.row);
        s.corrections[c.method]++;
        if (s.firstCorrectionMs === null) s.firstCorrectionMs = endMs;
        lastTap.delete(c.row);
        currentTap = null;
    }

    // The user typed in the editor line of a row (text without indentation)
    function typedChange(row, before, after) {
        const t = now();
        let s = typing.get(row);
        if (!s) {
            const tap = lastTap.get(row);
            s = {
                before, firstMs: t, tapMs: tap ? tap.ms : null,
                hadFlaggedWords: !!window.editorApi && editorApi.getUnconfirmedRows().includes(row + 1)
            };
            typing.set(row, s);
        }
        s.after = after;
        s.lastMs = t;
        clearTimeout(typingTimer);
        typingTimer = setTimeout(() => closeTyping('pause'), TYPING_PAUSE_MS);
    }

    function closeTyping(endedBy) {
        clearTimeout(typingTimer);
        for (const [row, s] of typing) {
            const changed = s.before !== s.after;
            add('typed-correction', {
                row: row + 1, before: s.before, after: s.after, changed, endedBy,
                hadFlaggedWords: s.hadFlaggedWords,
                firstKeyMs: s.firstMs, lastKeyMs: s.lastMs,
                typingMs: s.lastMs - s.firstMs,
                tapMs: s.tapMs,
                timeToCorrectMs: s.lastMs - (s.tapMs !== null ? s.tapMs : s.firstMs)
            });
            if (changed) {
                const st = stateOf(row);
                st.corrections.typed++;
                if (st.firstCorrectionMs === null) st.firstCorrectionMs = s.lastMs;
                lastTap.delete(row);
            }
        }
        typing.clear();
    }

    // Rows were inserted or deleted: fn(oldRow) gives the new row number, or null if the row is gone
    function remapRows(fn) {
        for (const map of [rowState, typing, lastTap]) {
            const moved = new Map();
            for (const [r, v] of map) {
                const nr = fn(r);
                if (nr !== null) moved.set(nr, v);
            }
            map.clear();
            for (const [r, v] of moved) map.set(r, v);
        }
    }

    // ---- Summary ----
    function editDistance(a, b) {   // works on strings and on arrays
        const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
        for (let i = 1; i <= a.length; i++) {
            let diag = prev[0];
            prev[0] = i;
            for (let j = 1; j <= b.length; j++) {
                const tmp = prev[j];
                prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
                diag = tmp;
            }
        }
        return prev[b.length];
    }

    const words = s => s.split(/\s+/).filter(Boolean);
    const accuracy = (dist, len) => (len === 0 ? 1 : Math.max(0, 1 - dist / len));

    function median(list) {
        if (!list.length) return null;
        const s = list.slice().sort((a, b) => a - b), m = Math.floor(s.length / 2);
        return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
    }

    function rowSummaries() {
        const data = window.recognitionData;
        const strokesPerRow = data.strokesPerRow ? data.strokesPerRow() : {};
        const keys = new Set([...rowState.keys(), ...Object.keys(data.rows).map(Number), ...Object.keys(data.override).map(Number)]);
        const out = [];
        for (const r of [...keys].sort((a, b) => a - b)) {
            const finalText = (data.override[r] !== undefined ? data.override[r] : data.rows[r]) || '';
            const s = rowState.get(r);
            const raw = s && s.raw !== null ? s.raw : (data.rows[r] || '');
            if (!raw && !finalText) continue;
            const charDistance = editDistance(raw, finalText);
            const wordDistance = editDistance(words(raw), words(finalText));
            out.push({
                row: r + 1,
                strokes: strokesPerRow[r] || 0,
                indentSteps: data.indent[r] || 0,
                rawText: raw,
                finalText,
                corrected: raw !== finalText,
                correctionCounts: s ? Object.assign({}, s.corrections) : { candidate: 0, kept: 0, typed: 0 },
                recognitions: s ? s.recognitions : 0,
                charDistance,
                charAccuracy: accuracy(charDistance, Math.max(raw.length, finalText.length)),
                wordDistance,
                wordAccuracy: accuracy(wordDistance, Math.max(words(raw).length, words(finalText).length))
            });
        }
        return out;
    }

    function summarize(rows) {
        const corrections = events.filter(e => e.type === 'correction');
        const typed = events.filter(e => e.type === 'typed-correction' && e.changed);
        const times = [...corrections, ...typed].map(e => e.timeToCorrectMs).filter(v => v !== null);
        const count = m => corrections.filter(e => e.method === m).length;
        const sum = (list, f) => list.reduce((a, x) => a + f(x), 0);
        const charLen = sum(rows, r => Math.max(r.rawText.length, r.finalText.length));
        const wordLen = sum(rows, r => Math.max(words(r.rawText).length, words(r.finalText).length));
        const recognitions = events.filter(e => e.type === 'recognition');
        return {
            rows: rows.length,
            rowsCorrected: rows.filter(r => r.corrected).length,
            charAccuracyOverall: accuracy(sum(rows, r => r.charDistance), charLen),
            wordAccuracyOverall: accuracy(sum(rows, r => r.wordDistance), wordLen),
            charAccuracyMeanOfRows: rows.length ? sum(rows, r => r.charAccuracy) / rows.length : null,
            corrections: {
                total: corrections.length + typed.length,
                candidateChosen: count('candidate'),
                keptAsWritten: count('kept'),
                typed: typed.length
            },
            timeToCorrectMs: {
                measured: times.length,
                mean: times.length ? Math.round(sum(times, x => x) / times.length) : null,
                median: median(times),
                min: times.length ? Math.min(...times) : null,
                max: times.length ? Math.max(...times) : null
            },
            tapsCancelled: events.filter(e => e.type === 'tap-cancel').length,
            strokesDrawn: events.filter(e => e.type === 'stroke').length,
            strokesErased: events.filter(e => e.type === 'erase').length,
            recognitionRequests: recognitions.length,
            recognitionMeanMs: recognitions.length ? Math.round(sum(recognitions, e => e.durationMs) / recognitions.length) : null,
            recognitionFailures: events.filter(e => e.type === 'recognition-failed').length,
            runs: events.filter(e => e.type === 'run').length,
            unconfirmedRowsAtEnd: window.editorApi ? editorApi.getUnconfirmedRows() : []
        };
    }

    function global(name) {
        try { return (0, eval)(name); } catch (err) { return undefined; }
    }

    async function environment() {
        let recognizers = null;
        try { recognizers = await (await fetch('/api/recognizers')).json(); } catch (err) { /* best effort */ }
        const settings = {};
        for (const name of ['LINE_HEIGHT', 'INITIAL_ROWS', 'MIN_EMPTY_ROWS', 'TOP_MARGIN', 'RECOGNIZE_DELAY_MS', 'INDENT_WIDTH', 'INDENT_SPACES', 'ALLOWED_TYPES']) {
            settings[name] = global(name);
        }
        settings.TYPING_PAUSE_MS = TYPING_PAUSE_MS;
        return {
            userAgent: navigator.userAgent,
            language: navigator.language,
            viewport: { width: window.innerWidth, height: window.innerHeight },
            devicePixelRatio: window.devicePixelRatio,
            maxTouchPoints: navigator.maxTouchPoints,
            installedRecognizers: recognizers,
            settings
        };
    }

    async function buildLog() {
        const nameEl = document.getElementById('testName');
        const rows = rowSummaries();
        return {
            generatedAt: new Date().toISOString(),
            test: {
                id: test.id,
                name: nameEl ? nameEl.value.trim() : '',
                startedAt: test.startedAt,
                durationMs: now()
            },
            environment: await environment(),
            summary: summarize(rows),
            rows,
            events
        };
    }

    async function generate() {
        closeTyping('generate');
        add('generate', {});
        const status = document.getElementById('logStatus');
        const btn = document.getElementById('logBtn');
        btn.disabled = true;
        status.textContent = '(saving...)';
        try {
            const log = await buildLog();
            const res = await fetch('/api/log', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(log)
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const saved = await res.json();
            status.textContent = `(saved: logs/${saved.fileName})`;
        } catch (err) {
            status.textContent = `(saving failed: ${err.message})`;
        } finally {
            btn.disabled = false;
        }
    }

    reset('page loaded');
    document.getElementById('logBtn').addEventListener('click', generate);

    window.evalLog = {
        reset, event, recognition, tapOpened, tapClosed, correction, typedChange, remapRows,
        typingBlur() { if (typing.size) closeTyping('blur'); },
        buildLog     // used by the tests
    };
})();