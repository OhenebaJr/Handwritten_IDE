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
//   time to correct (typed): from tapping the highlighted word on that row (also while its list is still
//       open) to the last key press. Typed fixes without such a tap have no time to correct (null), because
//       there is nothing to measure from; their typing duration is still logged and they still count.
//       Typing is "done" after TYPING_PAUSE_MS without typing or when the editor loses focus. Typing on the
//       same row counts as ONE typed correction as long as the next typing starts within EPISODE_GAP_MS of
//       the previous one (the single pauses are kept as 'typing-session' events).
//   rewrite: erasing strokes on a row that was already recognized counts as one correction of the type
//       'rewritten'. Erases (and the strokes written after them) on the same row within EPISODE_GAP_MS belong
//       to the same rewrite.
//   accuracy of a row: the last text the recognizer gave for the row before the first correction on it
//       (a tap choice, typing, or a rewrite), compared with the text of the row when the log is generated
//       (edit distance).
(function () {
    const TYPING_PAUSE_MS = 3000;
    const EPISODE_GAP_MS = 10000;

    let test, events, rowState, typing, episodes, rewrites, lastTap, currentTap, typingTimer;

    const now = () => Math.round(performance.now() - test.startMs);

    // atMs: the time the event belongs to, when it is written later than it happened
    function add(type, data, atMs) {
        const e = Object.assign({ t: atMs === undefined ? now() : atMs, at: new Date().toISOString(), type }, data);
        events.push(e);
        return e;
    }

    function stateOf(row) {
        let s = rowState.get(row);
        if (!s) {
            s = { raw: null, recognitions: 0, firstCorrectionMs: null, corrections: { candidate: 0, kept: 0, typed: 0, rewritten: 0 } };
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
        episodes = new Map();    // row -> typed correction in progress (one or more typing sessions)
        rewrites = new Map();    // row -> rewrite (erase and write again) in progress
        lastTap = new Map();     // row -> last tapped word that was not corrected
        currentTap = null;       // the word whose alternatives list is open
        add('test-start', { reason });
    }

    // Rows that came from an opened project file. They appear in the summary only if something happens to
    // them in this test, so text written in an earlier session does not count towards this one.
    function loadedRows(texts) {
        for (const [row, text] of Object.entries(texts)) {
            const s = stateOf(Number(row));
            s.raw = text;
            s.loaded = true;
        }
    }

    // ---- Events from the rest of the app ----
    function event(type, data) {
        data = data || {};
        if (type === 'erase') noteErase(data.row - 1);
        else if (type === 'stroke') noteStroke(data.row - 1);
        add(type, data);
    }

    // The raw text of a row stays fixed from its first correction on
    function freezeBaseline(row, ms) {
        const s = stateOf(row);
        if (s.firstCorrectionMs === null) s.firstCorrectionMs = ms;
    }

    function noteErase(row) {
        const t = now();
        let rw = rewrites.get(row);
        if (rw && t - rw.lastMs > EPISODE_GAP_MS) { finishRewrite(row, rw); rw = null; }
        if (!rw) {
            const afterRecognition = stateOf(row).recognitions > 0;   // only a bad reading can be rewritten
            rw = { firstMs: t, lastMs: t, doneMs: null, erases: 0, strokesAfter: 0, afterRecognition };
            rewrites.set(row, rw);
            if (afterRecognition) freezeBaseline(row, t);
        }
        rw.erases++;
        rw.lastMs = t;
        rw.doneMs = null;       // set again by the first stroke after the last erase
    }

    function noteStroke(row) {
        const rw = rewrites.get(row);
        const t = now();
        if (!rw || t - rw.lastMs > EPISODE_GAP_MS) return;
        rw.strokesAfter++;
        rw.lastMs = t;
        if (rw.doneMs === null) rw.doneMs = t;
    }

    function finishRewrite(row, rw) {
        add('rewrite', {
            row: row + 1, erases: rw.erases, strokesAfter: rw.strokesAfter,
            afterRecognition: rw.afterRecognition, counted: rw.afterRecognition,
            firstEraseMs: rw.firstMs, durationMs: (rw.doneMs !== null ? rw.doneMs : rw.lastMs) - rw.firstMs
        }, rw.firstMs);
        if (rw.afterRecognition) stateOf(row).corrections.rewritten++;
        rewrites.delete(row);
    }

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
                recognizerText: rr.recognizerText,   // before spacing.js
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

    // The tap that belongs to a fix on this row: the list that is open now, or the last one that was closed
    // without a correction (the user may start typing while the list is still open)
    function tapMsFor(row) {
        if (currentTap && currentTap.row === row) return currentTap.ms;
        const tap = lastTap.get(row);
        return tap ? tap.ms : null;
    }

    // The user typed in the editor line of a row (text without indentation)
    function typedChange(row, before, after) {
        const t = now();
        let s = typing.get(row);
        if (!s) {
            const ep = episodes.get(row);
            if (ep && t - ep.lastMs > EPISODE_GAP_MS) finishEpisode(row);   // that fix is complete
            s = {
                before, firstMs: t, tapMs: tapMsFor(row),
                hadFlaggedWords: !!window.editorApi && editorApi.getUnconfirmedRows().includes(row + 1)
            };
            typing.set(row, s);
        }
        s.after = after;
        s.lastMs = t;
        clearTimeout(typingTimer);
        typingTimer = setTimeout(() => closeTyping('pause'), TYPING_PAUSE_MS);
    }

    // Typing stopped: every open typing session is logged and added to the typed correction of its row
    function closeTyping(endedBy) {
        clearTimeout(typingTimer);
        for (const [row, s] of typing) {
            const changed = s.before !== s.after;
            add('typing-session', {
                row: row + 1, before: s.before, after: s.after, changed, endedBy,
                firstKeyMs: s.firstMs, lastKeyMs: s.lastMs, typingMs: s.lastMs - s.firstMs
            }, s.lastMs);
            let ep = episodes.get(row);
            if (!ep) {
                ep = { before: s.before, firstMs: s.firstMs, tapMs: s.tapMs, hadFlaggedWords: s.hadFlaggedWords, sessions: 0 };
                episodes.set(row, ep);
            }
            ep.after = s.after;
            ep.lastMs = s.lastMs;
            ep.sessions++;
            ep.endedBy = endedBy;
            if (changed) freezeBaseline(row, s.lastMs);
        }
        typing.clear();
    }

    // A typed correction is complete: log it once
    function finishEpisode(row) {
        const ep = episodes.get(row);
        if (!ep) return;
        const changed = ep.before !== ep.after;
        add('typed-correction', {
            row: row + 1, before: ep.before, after: ep.after, changed, sessions: ep.sessions, endedBy: ep.endedBy,
            hadFlaggedWords: ep.hadFlaggedWords,
            firstKeyMs: ep.firstMs, lastKeyMs: ep.lastMs,
            typingMs: ep.lastMs - ep.firstMs,
            tapMs: ep.tapMs,
            timeToCorrectMs: ep.tapMs !== null ? ep.lastMs - ep.tapMs : null
        }, ep.lastMs);
        if (changed) {
            stateOf(row).corrections.typed++;
            lastTap.delete(row);
        }
        episodes.delete(row);
    }

    // Closes everything that is still in progress (before the log is written)
    function finishAll() {
        closeTyping('generate');
        for (const row of [...episodes.keys()]) finishEpisode(row);
        for (const [row, rw] of [...rewrites]) finishRewrite(row, rw);
    }

    // Rows were inserted or deleted: fn(oldRow) gives the new row number, or null if the row is gone
    function remapRows(fn) {
        for (const map of [rowState, typing, episodes, rewrites, lastTap]) {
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
            if (s && s.loaded && !s.recognitions && s.firstCorrectionMs === null) continue;   // untouched since opening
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
                correctionCounts: s ? Object.assign({}, s.corrections) : { candidate: 0, kept: 0, typed: 0, rewritten: 0 },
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
        const rewritten = events.filter(e => e.type === 'rewrite' && e.counted);
        const times = [...corrections, ...typed].map(e => e.timeToCorrectMs).filter(v => v !== null);
        const rewriteTimes = rewritten.map(e => e.durationMs);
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
                total: corrections.length + typed.length + rewritten.length,
                candidateChosen: count('candidate'),
                keptAsWritten: count('kept'),
                typed: typed.length,
                rewritten: rewritten.length
            },
            typedWithoutTime: typed.filter(e => e.timeToCorrectMs === null).length,   // typed fixes without a tap before them
            rewriteDurationMs: {
                measured: rewriteTimes.length,
                mean: rewriteTimes.length ? Math.round(sum(rewriteTimes, x => x) / rewriteTimes.length) : null,
                median: median(rewriteTimes)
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
        finishAll();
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
            events: events.slice().sort((a, b) => a.t - b.t)   // some events are written after they happened
        };
    }

    async function generate() {
        finishAll();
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
        reset, loadedRows, event, recognition, tapOpened, tapClosed, correction, typedChange, remapRows,
        typingBlur() { if (typing.size) closeTyping('blur'); },
        buildLog     // used by the tests
    };
})();