// Handwritten C# - step 7
// Opens a writing pad (webview) beside the code editor. The pad sends the strokes of changed rows
// to this extension, which has them recognized and writes the text into the editor line with the
// same number. Recognition runs in a helper program bundled with the extension (bin/recognizer, using
// the web app's InkRecognitionService), or in the Handwritten_IDE server if handwrittenCsharp.serverUrl is set.
//
// This extension owns the recognized words of every row (as capture.js did in the web app):
// - the row text is built from the best candidate of each word with the web app's spacing rules (lib/spacing.js)
// - uncertain words (an error touches them, or they contain an unknown name; lib/wordanalysis.js)
//   are highlighted in the editor; tapping one opens the alternatives list. The errors are the ones
//   VS Code already has for the file (for C#: the C# extension, which runs Roslyn), so this extension
//   does not check or run code itself
// - C# rules (spacing between words, the unknown-name check) are used only for .cs files; other
//   languages get plain spaces between words and the error signal only (untested)
// - corrected or kept words stay corrected when the row is recognized again, unless strokes were
//   added or erased on top of them
// - typing in the editor makes the row's text "typed"; adding or removing lines in the editor moves
//   the pad's rows with them
// - the handwriting is saved next to the code file (Program.cs -> Program.cs.ink.json) shortly after
//   every change and restored when the pad is opened on that file again

const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const spacing = require('./lib/spacing.js');
const wordAnalysis = require('./lib/wordanalysis.js');
const { BundledRecognizer } = require('./lib/recognizer.js');
const codefixes = require('./lib/codefixes.js');

let bundled = null;            // the bundled recognition helper, started on first use
let output = null;             // "Handwritten C#" output channel: the helper's messages and the timings
let lastErrorShown = '';       // the last recognition error shown as a notification
let lastWarningShown = '';     // the last "recognizer not installed" warning shown

// ---- Test log ----
// Every recognition (all readings of every word), correction, typed row and highlight goes to the
// "Handwritten C#" output panel, and with the setting handwrittenCsharp.testLog also to
// <file>.log.txt next to the code file, so test sessions can be analysed afterwards.
let logUri = null;
let logLines = [];             // lines written in this session
let logBefore = null;          // what the log file held before this session (read on first write)
let logTimer = null;
const typedTimers = {};        // row -> timer: a typed row is logged once typing stops
let loggedMarks = new Set();   // highlights already logged, so each is logged once

const INDENT_SPACES = 4;       // spaces per indent step of the pad
const REFRESH_DELAY_MS = 300;
const SAVE_DELAY_MS = 1000;    // the handwriting file is written this long after the last change
const INK_FORMAT = 'handwritten-csharp-ink';
const INK_VERSION = 1;   // wait for a short pause before the highlights are worked out again

let panel = null;              // the writing pad, only one at a time
let targetUri = null;          // the document the pad writes into
let layoutVersion = 0;         // bumped on every row insert/delete; stale recognition results are not written
let ownEdits = 0;              // > 0 while this extension is editing the document

// ---- Row state (row index = 0-based line number) ----
const rowText = {};            // row -> text built from the words (without indentation)
const rowWords = {};           // row -> [{ candidates, x, y, width, height, checked, method, original }]
const rowIndent = {};          // row -> indent steps (mirrors the pad)
const rowOverride = {};        // row -> whole line typed in the editor; replaces the recognized text
const rowStrokes = {};         // row -> the row's strokes, as last sent for recognition (for saving)
let padLayout = { lineHeight: 35, topMargin: 10, gutterWidth: 44, indentWidth: 40 };   // sent by the pad; lineHeight set on open
let inkUri = null;             // where the handwriting is saved; null = not saved (damaged file)
let saveTimer = null;
let pendingLoad = null;        // saved handwriting to send to the pad once it is ready
let inkFileExists = false;     // no empty file is created for a pad that was never written in

let marks = [];                // uncertain words: { row, index, kind, start, end, candidates, errors, unknownNames }
let refreshTimer = null;
let lastMarkKey = '';
let isCSharp = true;           // C# rules (spacing, unknown names) only for .cs files          // the mark the cursor is in, so the list opens once per tap

let decoError, decoVocab, decoBoth, decoFixed;

function activate(context) {
    output = vscode.window.createOutputChannel('Handwritten C#');
    bundled = new BundledRecognizer(context.extensionPath, line => output.appendLine(line), warning => {
        logEvent(warning);
        if (warning !== lastWarningShown) { lastWarningShown = warning; vscode.window.showWarningMessage(warning); }
    });
    context.subscriptions.push(output, { dispose: () => bundled.dispose() });
    decoFixed = vscode.window.createTextEditorDecorationType({   // changed by a correction rule: dotted underline
        borderColor: new vscode.ThemeColor('editorInfo.foreground'), borderStyle: 'none none dotted none', borderWidth: '0 0 2px 0'
    });
    decoError = vscode.window.createTextEditorDecorationType({
        backgroundColor: 'rgba(255, 140, 0, 0.30)', borderColor: '#e8590c', borderStyle: 'none none solid none', borderWidth: '0 0 2px 0'
    });
    decoVocab = vscode.window.createTextEditorDecorationType({
        backgroundColor: 'rgba(121, 80, 242, 0.22)', borderColor: '#7950f2', borderStyle: 'none none solid none', borderWidth: '0 0 2px 0'
    });
    decoBoth = vscode.window.createTextEditorDecorationType({
        backgroundColor: 'rgba(255, 140, 0, 0.30)', borderColor: '#7950f2', borderStyle: 'none none solid none', borderWidth: '0 0 2px 0'
    });

    context.subscriptions.push(
        decoError, decoVocab, decoBoth, decoFixed,
        vscode.commands.registerCommand('handwrittenCsharp.openPad', () => openPad(context)),
        vscode.commands.registerCommand('handwrittenCsharp.showAlternatives', () => showAlternativesAtCursor()),
        vscode.commands.registerCommand('handwrittenCsharp.chooseRecognizer', () => chooseRecognizer()),
        vscode.window.onDidChangeTextEditorSelection(e => onSelection(e)),
        vscode.window.onDidChangeVisibleTextEditors(() => applyDecorations()),
        vscode.workspace.onDidChangeTextDocument(e => onDocumentChange(e)),
        vscode.workspace.onDidChangeConfiguration(e => onSettingsChange(e)),
        // the language extension (for C#: the C# extension) finished checking the file
        vscode.languages.onDidChangeDiagnostics(e => {
            if (targetUri && e.uris.some(u => u.toString() === targetUri.toString())) scheduleValidate();
        })
    );
}

function isTarget(doc) { return !!targetUri && doc.uri.toString() === targetUri.toString(); }
function targetEditors() { return vscode.window.visibleTextEditors.filter(e => isTarget(e.document)); }
function post(msg) { panel?.webview.postMessage(msg); }

function openPad(context) {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
        vscode.window.showWarningMessage('Open a code file first, then open the writing pad.');
        return;
    }
    if (panel) {
        // one pad at a time: it keeps writing into the file it was opened for
        if (!isTarget(editor.document)) {
            vscode.window.showInformationMessage(`The writing pad is open for ${path.basename(targetUri.path)}. `
                + `Close it first to write in ${path.basename(editor.document.uri.path)}.`);
        }
        panel.reveal(vscode.ViewColumn.Beside);
        return;
    }
    if (!targetUri || !isTarget(editor.document)) resetState();
    targetUri = editor.document.uri;
    isCSharp = editor.document.languageId === 'csharp' || targetUri.toString().toLowerCase().endsWith('.cs');

    panel = vscode.window.createWebviewPanel(
        'handwrittenCsharp.pad',
        `Writing Pad — ${path.basename(targetUri.path)}`,   // the file the pad writes into
        { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
        {
            enableScripts: true,
            retainContextWhenHidden: true,
            localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')]
        }
    );
    panel.webview.onDidReceiveMessage(msg => handleMessage(msg), null, context.subscriptions);
    panel.onDidDispose(() => {
        panel = null;
        saveNow();       // keep the last changes; the state is copied before it is reset
        resetState();
    }, null, context.subscriptions);
    inkUri = targetUri.with({ path: targetUri.path + '.ink.json' });
    pendingLoad = loadInk(editor.document);   // read while the pad page loads
    startLog();
    warmUpRecognizer();
    panel.webview.html = padHtml(panel.webview, context);
}

// The pad's handwriting is lost when it is closed, so the word state goes too
function resetState() {
    clearTimeout(saveTimer);
    layoutVersion = 0;   // a newly opened pad starts counting from 0 too
    for (const obj of [rowText, rowWords, rowIndent, rowOverride, rowStrokes]) for (const k of Object.keys(obj)) delete obj[k];
    marks = [];
    applyDecorations();
}

async function handleMessage(msg) {
    switch (msg.type) {
        case 'log':   // timings from the pad
            logEvent(msg.text);
            return;
        case 'ready':
            if (msg.layout) padLayout = { ...msg.layout };
            await sendSavedInk();
            return;
        case 'recognize':
            await recognize(msg);
            return;
        case 'setIndent':
            await setIndent(msg.row, msg.level, msg.dx);
            return;
        case 'clear':
            await clearRows(msg.rows);
            return;
        case 'insertLine':
            layoutVersion = msg.layoutVersion;
            remapState(r => (r >= msg.at ? r + 1 : r));
            await insertLine(msg.at);
            scheduleValidate();
            return;
        case 'deleteLine':
            layoutVersion = msg.layoutVersion;
            remapState(r => (r === msg.row ? null : r > msg.row ? r - 1 : r));
            await deleteLine(msg.row);
            scheduleValidate();
            return;
    }
}

// ---- Recognition ----
function serverUrl() {
    return (vscode.workspace.getConfiguration('handwrittenCsharp').get('serverUrl') || '').trim().replace(/\/$/, '');
}

// The bundled helper or the server; both return the rows of /api/recognize
async function recognizeStrokes(strokes) {
    const url = serverUrl();
    if (!url) {
        const recognizer = chosenRecognizer();
        try {
            return await bundled.recognize(strokes, recognizer);
        } catch (err) {
            // the helper stopped or hung: it is started again, so try this row once more
            if (bundled.problem()) throw err;
            logEvent(`Retrying after: ${err.message}`);
            return bundled.recognize(strokes, recognizer);
        }
    }
    const res = await fetch(url + '/api/recognize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ strokes })
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
}

// Starts the helper while the pad opens, so the first row does not wait for it, and says what
// is wrong if it cannot recognize anything
async function warmUpRecognizer() {
    if (serverUrl()) return;
    try {
        const installed = await bundled.start();
        logEvent('Handwriting recognizers: ' + (installed.join(', ') || '(none)'));
        if (installed.length === 0) {
            vscode.window.showWarningMessage('Windows has no handwriting recognizer installed. Add one in Settings > '
                + 'Time & language > Language & region: open the options of a language (for example English) and install Handwriting.');
        }
    } catch (err) {
        vscode.window.showErrorMessage(err.message);
    }
}

async function recognize(msg) {
    const received = Date.now();
    try {
        let results = [];
        if (msg.strokes.length > 0) {   // all strokes of these rows erased: nothing to recognize
            results = await recognizeStrokes(msg.strokes);
        }
        const serverMs = Date.now() - received;
        lastErrorShown = '';   // working again: the next error is shown again
        const stale = msg.layoutVersion !== layoutVersion;
        const doc = !stale && isCSharp ? await targetDoc() : null;
        if (!stale) {
            const regions = msg.regions || [];
            for (const r of msg.rows) {
                const sent = msg.strokes.filter(st => st.row === r);
                if (sent.length) rowStrokes[r] = sent; else delete rowStrokes[r];
                const old = rowWords[r];
                delete rowWords[r];
                rowText[r] = '';
                delete rowOverride[r];   // new strokes on a row replace what was typed for it
                const rr = results.find(x => x.row === r);
                if (!rr || !rr.words.length) continue;
                rowWords[r] = rr.words;
                carryOverCorrections(old, rowWords[r], regions.filter(g => g.row === r));
                if (isCSharp) {
                    rowText[r] = textFromWords(r);
                    const fixes = [...codefixes.fixRow(rowWords[r]), ...vocabularyFixes(r, doc)];
                    for (const f of fixes) logEvent(`row ${r + 1} auto-fixed: "${f.from}" -> "${f.to}" (${codefixes.RULES[f.rule]})`);
                }
                rowText[r] = textFromWords(r);
            }
            for (const r of msg.rows) logEvent(`row ${r + 1} recognized: ${describeRow(r)}`);
        }
        // Reply before the editor edit, so the pad's timing is not held up by it
        post({
            type: 'recognized', id: msg.id, serverMs, layoutVersion: msg.layoutVersion,
            rows: msg.rows.map(r => ({ row: r, text: stale ? '' : rowText[r] || '' }))
        });
        if (stale) return;   // rows moved meanwhile; the pad recognizes them again
        const t0 = Date.now();
        await writeLines(msg.rows.map(r => ({ row: r, text: lineFor(r) })));
        post({ type: 'applied', id: msg.id, editMs: Date.now() - t0 });
        scheduleValidate();
    } catch (err) {
        const message = String(err && err.message || err);
        post({ type: 'error', id: msg.id, message, rows: msg.rows });
        logEvent(`Error: ${message}`);
        // one notification per kind of error, not one for every row that fails the same way
        if (message !== lastErrorShown) {
            lastErrorShown = message;
            vscode.window.showErrorMessage('Handwriting recognition failed: ' + message);
        }
    }
}

function textFromWords(r) {
    const best = (rowWords[r] || []).map(w => w.candidates[0] || '');
    return isCSharp ? spacing.join(best) : best.join(' ');
}

// The line the editor should show for a row
function lineFor(r) {
    if (rowOverride[r] !== undefined) return rowOverride[r];
    const t = rowText[r] || '';
    return t ? ' '.repeat((rowIndent[r] || 0) * INDENT_SPACES) + t : '';
}

// ---- Keeping corrections when a row is recognized again (from capture.js) ----
function boxIntersectsRegion(w, rg) {
    return w.x < rg.x1 && w.x + w.width > rg.x0 && w.y < rg.y1 && w.y + w.height > rg.y0;
}

function boxOverlap(a, b) {
    const ix = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
    const iy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
    const inter = ix * iy;
    const union = a.width * a.height + b.width * b.height - inter;
    return union > 0 ? inter / union : 0;
}

// A word the user chose from the list or kept as written stays that way if the new recognition has a
// word at the same place, unless strokes were added or erased on top of it.
function carryOverCorrections(oldWords, newWords, regions) {
    const used = new Set();
    for (const old of oldWords || []) {
        if (!old.checked) continue;
        if (regions.some(rg => boxIntersectsRegion(old, rg))) continue;
        let best = -1, bestScore = 0;
        newWords.forEach((nw, i) => {
            if (used.has(i)) return;
            const score = boxOverlap(old, nw);
            if (score > bestScore) { bestScore = score; best = i; }
        });
        if (best < 0 || bestScore < 0.5) continue;
        used.add(best);
        const nw = newWords[best];
        const text = old.candidates[0];
        nw.candidates = [text, ...nw.candidates.filter(c => c !== text)];
        nw.checked = true;
        nw.method = old.method;
        nw.original = old.original;
    }
}

// ---- Row operations from the pad ----
async function setIndent(row, level, dx) {
    if (level) rowIndent[row] = level; else delete rowIndent[row];
    for (const w of rowWords[row] || []) w.x += dx;   // the handwriting moved; keep the word boxes on it
    for (const st of rowStrokes[row] || []) for (const p of st.points) p.x += dx;
    scheduleSave();
    if (rowOverride[row] !== undefined) return;       // typed rows keep what was typed
    if (rowText[row]) {
        await writeLines([{ row, text: lineFor(row) }]);
        scheduleValidate();
    }
}

async function clearRows(rows) {
    const lines = [];
    for (const r of rows) {
        const had = rowText[r] || rowOverride[r] !== undefined;
        delete rowText[r]; delete rowWords[r]; delete rowIndent[r]; delete rowOverride[r]; delete rowStrokes[r];
        if (had) lines.push({ row: r, text: '' });
    }
    await writeLines(lines);
    scheduleValidate();
}

// Moves every row value through fn(oldRow) -> newRow or null (row removed)
function remapState(fn) {
    // strokes and word boxes move down or up with their row
    const dy = (from, to) => (to - from) * padLayout.lineHeight;
    for (const k of Object.keys(rowStrokes)) {
        const nk = fn(+k);
        if (nk === null || nk === +k) continue;
        for (const st of rowStrokes[k]) { st.row = nk; for (const p of st.points) p.y += dy(+k, nk); }
    }
    for (const k of Object.keys(rowWords)) {
        const nk = fn(+k);
        if (nk === null || nk === +k) continue;
        for (const w of rowWords[k]) w.y += dy(+k, nk);
    }
    for (const obj of [rowText, rowWords, rowIndent, rowOverride, rowStrokes]) {
        const moved = {};
        for (const k of Object.keys(obj)) {
            const nk = fn(+k);
            if (nk !== null) moved[nk] = obj[k];
            delete obj[k];
        }
        Object.assign(obj, moved);
    }
    marks = [];
    applyDecorations();
}

// ---- Editing the document ----
async function apply(edit) {
    ownEdits++;
    try { await vscode.workspace.applyEdit(edit); } finally { ownEdits--; }
}

async function targetDoc() {
    return targetUri ? vscode.workspace.openTextDocument(targetUri) : null;
}

async function ensureLines(doc, maxRow) {
    if (maxRow < doc.lineCount) return;
    const grow = new vscode.WorkspaceEdit();
    const end = doc.lineAt(doc.lineCount - 1).range.end;
    grow.insert(targetUri, end, '\n'.repeat(maxRow - doc.lineCount + 1));
    await apply(grow);
}

// Replaces whole lines: [{ row, text }]
async function writeLines(lines) {
    const doc = await targetDoc();
    if (!doc || !lines || lines.length === 0) return;
    await ensureLines(doc, Math.max(...lines.map(l => l.row)));
    const edit = new vscode.WorkspaceEdit();
    let changed = false;
    for (const l of lines) {
        if (doc.lineAt(l.row).text === l.text) continue;
        edit.replace(targetUri, doc.lineAt(l.row).range, l.text);
        changed = true;
    }
    if (changed) await apply(edit);
}

async function insertLine(at) {
    const doc = await targetDoc();
    if (!doc) return;
    await ensureLines(doc, at);
    const edit = new vscode.WorkspaceEdit();
    edit.insert(targetUri, new vscode.Position(at, 0), '\n');
    await apply(edit);
}

async function deleteLine(row) {
    const doc = await targetDoc();
    if (!doc || row >= doc.lineCount) return;
    const edit = new vscode.WorkspaceEdit();
    if (row < doc.lineCount - 1) {
        edit.delete(targetUri, new vscode.Range(row, 0, row + 1, 0));
    } else if (row > 0) {
        edit.delete(targetUri, new vscode.Range(row - 1, doc.lineAt(row - 1).range.end.character, row, doc.lineAt(row).range.end.character));
    } else {
        edit.delete(targetUri, doc.lineAt(0).range);
    }
    await apply(edit);
}

// ---- Typing in the editor ----
// A line the user changed becomes "typed": its text replaces the recognized text and the row counts
// as confirmed. Lines added or removed in the editor move the pad's rows (and their handwriting) along.
function onDocumentChange(e) {
    if (!isTarget(e.document) || ownEdits > 0 || e.contentChanges.length === 0) return;
    // Changes are applied from the bottom up so earlier line numbers stay valid
    const changes = [...e.contentChanges].sort((a, b) => b.range.start.line - a.range.start.line);
    const touched = new Set();
    for (const c of changes) {
        const start = c.range.start.line, end = c.range.end.line;
        const added = (c.text.match(/\n/g) || []).length;
        const delta = added - (end - start);
        if (delta !== 0) {
            // Rows below a stay, rows a..b-1 are removed, rows from b move by delta
            let a = start + 1, b = end + 1;   // typing inside a line: the line's row stays where it is
            const startOfLine = c.range.start.character === 0;
            if (startOfLine && start === end && c.text.endsWith('\n')) { a = start; b = start; }            // new line(s) above a line
            else if (startOfLine && c.range.end.character === 0 && c.text === '') { a = start; b = end; }     // whole lines deleted
            layoutVersion++;
            const fn = r => (r < a ? r : r < b ? null : r + delta);
            remapState(fn);
            for (const t of [...touched]) { touched.delete(t); const n = fn(t); if (n !== null) touched.add(n); }
            post({ type: 'remap', a, b, delta, layoutVersion });
        }
        for (let r = start; r <= start + added; r++) touched.add(r);
    }
    for (const r of touched) {
        if (r >= e.document.lineCount) continue;
        const text = e.document.lineAt(r).text;
        if (text === lineFor(r)) continue;
        if (text.trim() === '' && !rowText[r]) { delete rowOverride[r]; continue; }
        rowOverride[r] = text;
        logTypedLater(r);
    }
    scheduleValidate();
}

// ---- Uncertain words ----
// Named scheduleValidate for the callers above; nothing is sent anywhere, the highlights are
// worked out from the words and the errors VS Code already has for the file.
function scheduleValidate() {
    scheduleSave();   // everything that changes the highlights also changes what is saved
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refreshMarks, REFRESH_DELAY_MS);
}

// The data wordanalysis.js expects. Lines that did not come from the pad (typed, or already in the
// file) are passed as typed text with no indentation, so the code it builds is the document's text.
async function analysisData() {
    return analysisDataFor(await targetDoc());
}

// forcedRow: a row being recognized right now, whose new text is not in the document yet
function analysisDataFor(doc, forcedRow) {
    const data = { rows: {}, words: {}, indent: {}, override: {} };
    if (!doc) return data;
    const count = Math.max(doc.lineCount, forcedRow === undefined ? 0 : forcedRow + 1);
    for (let r = 0; r < count; r++) {
        const line = r < doc.lineCount ? doc.lineAt(r).text : '';
        const fromPad = rowOverride[r] === undefined && rowText[r] && (r === forcedRow || line === lineFor(r));
        if (fromPad) {
            data.rows[r] = rowText[r];
            data.words[r] = rowWords[r];
            data.indent[r] = rowIndent[r] || 0;
        } else if (line) {
            data.override[r] = line;
        }
    }
    return data;
}

// VS Code's errors for the file in the form wordanalysis.js uses (1-based lines and columns)
function fileErrors() {
    return vscode.languages.getDiagnostics(targetUri)
        .filter(d => d.severity === vscode.DiagnosticSeverity.Error)
        .map(d => ({
            severity: 'Error',
            id: d.code === undefined ? '' : String(typeof d.code === 'object' ? d.code.value : d.code),
            source: d.source || '',
            message: d.message,
            startLine: d.range.start.line + 1, startColumn: d.range.start.character + 1,
            endLine: d.range.end.line + 1, endColumn: d.range.end.character + 1
        }));
}

// For files that are not C#: words joined with one space, and no unknown-name check
function analysePlain(data, errors) {
    const rows = {};
    for (const key of Object.keys(data.words)) {
        const r = Number(key);
        let col = (data.indent[r] || 0) * INDENT_SPACES + 1;
        rows[r] = data.words[r].map((w, i) => {
            if (i > 0) col += 1;
            const range = { start: col, end: col + (w.candidates[0] || '').length };
            col = range.end;
            return { range, roslyn: wordAnalysis.diagnosticsFor(errors, r + 1, range.start, range.end), unknownNames: [] };
        });
    }
    return { rows };
}

async function refreshMarks() {
    if (!targetUri) return;
    const data = await analysisData();
    const errors = fileErrors();
    const analysis = isCSharp ? wordAnalysis.analyse(data, errors, INDENT_SPACES) : analysePlain(data, errors);
    ignoreUnfinishedRowErrors(analysis);
    marks = [];
    for (const key of Object.keys(analysis.rows)) {
        const row = Number(key);
        analysis.rows[row].forEach((info, index) => {
            const word = (data.words[row] || [])[index];
            if (!word || word.checked) return;
            // a word changed by a correction rule is marked too, so it can be tapped and changed back
            const kind = classify(info) || (word.rule ? 'fixed' : null);
            if (!kind) return;
            marks.push({
                row, index, kind,
                start: info.range.start - 1, end: info.range.end - 1,   // 0-based, end exclusive
                candidates: word.candidates.slice(),
                errors: info.roslyn.map(d => ({ id: d.id, source: d.source, message: d.message })),
                rule: word.rule, original: word.original,
                unknownNames: info.unknownNames.slice()
            });
        });
    }
    applyDecorations();
    logNewMarks();
}

// ---- Correction rules that need the declared names (C# only) ----
// The analysis of one word of a row that is being recognized
function wordInfo(r, i, doc) {
    rowText[r] = textFromWords(r);
    const rows = wordAnalysis.analyse(analysisDataFor(doc, r), [], INDENT_SPACES).rows[r] || [];
    return rows[i] || { unknownNames: [] };
}

// Rule "casing": Readline -> ReadLine. Rule "alternative": book -> bool, Cint -> (int, it -> int,
// when the word has an unknown name and another reading of it has none and contains a known C# word.
function vocabularyFixes(r, doc) {
    const fixes = [];
    const words = rowWords[r] || [];
    for (let i = 0; i < words.length; i++) {
        const w = words[i];
        if (w.checked) continue;
        let info = wordInfo(r, i, doc);
        if (!info.unknownNames.length) continue;

        let text = w.candidates[0];
        for (const name of info.unknownNames) {
            const known = codefixes.LOWER.get(name.toLowerCase());
            if (known && known !== name) text = codefixes.replaceName(text, name, known);
        }
        if (text !== w.candidates[0]) {
            fixes.push(codefixes.setTop(w, text, 'casing'));
            info = wordInfo(r, i, doc);
            if (!info.unknownNames.length) continue;
        }

        const before = { candidates: w.candidates.slice(), original: w.original, rule: w.rule };
        for (let k = 1; k < before.candidates.length; k++) {
            const alt = before.candidates[k];
            if (!codefixes.addsKnownWord(before.candidates[0], alt)) continue;
            const f = codefixes.setTop(w, alt, 'alternative');
            if (wordInfo(r, i, doc).unknownNames.length === 0) { fixes.push(f); break; }
            Object.assign(w, before, { candidates: before.candidates.slice() });   // not better: put it back
            if (before.original === undefined) delete w.original;
            if (before.rule === undefined) delete w.rule;
        }
    }
    rowText[r] = textFromWords(r);
    return fixes;
}

// Errors that mean "this row (or block) is not finished yet": ; ) } expected, expression expected,
// identifier expected. On the last word of a row they come from writing, not from a misread word,
// so they do not make that word uncertain. VS Code still shows them as usual.
const UNFINISHED_ROW_ERRORS = new Set(['CS1002', 'CS1026', 'CS1513', 'CS1733', 'CS1001']);

function ignoreUnfinishedRowErrors(analysis) {
    for (const key of Object.keys(analysis.rows)) {
        const infos = analysis.rows[key];
        const last = infos[infos.length - 1];
        if (last) last.roslyn = last.roslyn.filter(d => !UNFINISHED_ROW_ERRORS.has(d.id));
    }
}

function classify(info) {
    const error = info.roslyn.length > 0;
    const unknown = info.unknownNames.length > 0;
    if (error && unknown) return 'both';
    if (error) return 'error';
    if (unknown) return 'vocab';
    return null;
}

function applyDecorations() {
    const ranges = kind => marks.filter(m => m.kind === kind).map(m => new vscode.Range(m.row, m.start, m.row, m.end));
    for (const ed of targetEditors()) {
        ed.setDecorations(decoError, ranges('error'));
        ed.setDecorations(decoVocab, ranges('vocab'));
        ed.setDecorations(decoBoth, ranges('both'));
        ed.setDecorations(decoFixed, ranges('fixed'));
    }
}

// ---- Saving the handwriting ----
// Same structure and field names as the web app's .hwide.json project files, except that typedRows
// hold whole lines (with their spaces), because typing happens in the editor here.
function scheduleSave() {
    if (!inkUri) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, SAVE_DELAY_MS);
}

function inkState() {
    const strokes = [];
    for (const k of Object.keys(rowStrokes)) strokes.push(...rowStrokes[k]);
    return {
        format: INK_FORMAT, version: INK_VERSION,
        file: path.basename(targetUri.path), savedAt: new Date().toISOString(),
        layout: padLayout,
        strokes,
        indent: { ...rowIndent },
        recognizedRows: { ...rowText },
        recognizedWords: rowWords,
        typedRows: { ...rowOverride }
    };
}

function saveNow() {
    clearTimeout(saveTimer);
    if (!inkUri || !targetUri) return;
    const empty = Object.keys(rowStrokes).length === 0 && Object.keys(rowOverride).length === 0;
    if (empty && !inkFileExists) return;
    inkFileExists = true;
    const uri = inkUri;
    const json = JSON.stringify(inkState());   // copied now, so a reset right after does not matter
    vscode.workspace.fs.writeFile(uri, Buffer.from(json, 'utf8')).then(undefined, err =>
        vscode.window.showWarningMessage('Saving the handwriting failed: ' + (err.message || err)));
}

// Reads the saved handwriting for the file and restores the row state; returns what the pad needs
async function loadInk(doc) {
    let raw;
    inkFileExists = false;
    try { raw = await vscode.workspace.fs.readFile(inkUri); } catch { return null; }   // nothing saved yet
    inkFileExists = true;
    let saved;
    try { saved = JSON.parse(Buffer.from(raw).toString('utf8')); } catch { saved = null; }
    const problem = inkProblem(saved);
    if (problem) {
        vscode.window.showWarningMessage(`${path.basename(inkUri.path)}: ${problem}. The handwriting was not opened and will not be saved over this file.`);
        inkUri = null;
        return null;
    }
    const byRow = {};
    for (const st of saved.strokes) (byRow[st.row] = byRow[st.row] || []).push(st);
    Object.assign(rowStrokes, byRow);
    Object.assign(rowIndent, saved.indent || {});
    Object.assign(rowText, saved.recognizedRows || {});
    Object.assign(rowWords, saved.recognizedWords || {});
    Object.assign(rowOverride, saved.typedRows || {});
    // The code file wins: lines changed since the handwriting was saved count as typed
    for (const k of Object.keys(rowText)) {
        const r = +k;
        const line = r < doc.lineCount ? doc.lineAt(r).text : '';
        if (rowOverride[r] === undefined && line !== lineFor(r)) rowOverride[r] = line;
    }
    return { strokes: saved.strokes, indent: saved.indent || {}, layout: saved.layout || null };
}

function inkProblem(p) {
    if (!p || p.format !== INK_FORMAT) return 'this is not a handwriting file';
    if (p.version !== INK_VERSION) return `unsupported file version ${p.version}`;
    const isObject = v => !!v && typeof v === 'object';
    const strokesOk = Array.isArray(p.strokes) && p.strokes.every(st =>
        st && Number.isInteger(st.row) && st.row >= 0 && Array.isArray(st.points) && st.points.length > 0
        && st.points.every(pt => pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)));
    const wordsOk = isObject(p.recognizedWords) && Object.values(p.recognizedWords).every(Array.isArray);
    return strokesOk && wordsOk && isObject(p.recognizedRows) && isObject(p.typedRows) ? null : 'the file is damaged';
}

async function sendSavedInk() {
    const loaded = pendingLoad ? await pendingLoad : null;
    pendingLoad = null;
    // saved handwriting keeps the row height it was written with; new handwriting uses the setting
    const savedHeight = loaded && loaded.layout && Number(loaded.layout.lineHeight);
    padLayout.lineHeight = savedHeight > 0 ? savedHeight : numberSetting('rowHeight', 35, 25, 70);
    post({ type: 'settings', ...padSettings(), lineHeight: padLayout.lineHeight });
    if (loaded && loaded.strokes.length) post({ type: 'load', strokes: loaded.strokes, indent: loaded.indent });
    refreshMarks();
}

// ---- Test log ----
function startLog() {
    clearTimeout(logTimer);
    logUri = targetUri.with({ path: targetUri.path + '.log.txt' });
    logLines = [];
    logBefore = null;
    loggedMarks = new Set();
    const source = serverUrl() ? `server ${serverUrl()}` : `bundled recognizer: ${chosenRecognizer() || 'Windows default'}`;
    logEvent(`=== ${new Date().toISOString()}  ${path.basename(targetUri.path)}  (${source}) ===`);
}

function logEvent(text) {
    const line = `${new Date().toLocaleTimeString()}  ${text}`;
    output.appendLine(line);
    if (!setting('testLog', false) || !logUri) return;
    logLines.push(line);
    clearTimeout(logTimer);
    logTimer = setTimeout(writeLog, 1000);
}

async function writeLog() {
    const uri = logUri;
    if (!uri || logLines.length === 0) return;
    if (logBefore === null) {
        try { logBefore = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString('utf8'); } catch { logBefore = ''; }
    }
    const text = logBefore + logLines.join('\n') + '\n';
    await vscode.workspace.fs.writeFile(uri, Buffer.from(text, 'utf8')).then(undefined, err =>
        output.appendLine('Writing the test log failed: ' + (err.message || err)));
}

// "int x = 1;"  words: int | x | = [- | ≡] | 1 [l | I] | ;
function describeRow(r) {
    const words = rowWords[r] || [];
    if (!words.length) return '(empty)';
    const parts = words.map(w => {
        const others = w.candidates.slice(1);
        const kept = w.checked ? ' (earlier correction kept)' : '';
        return others.length ? `${w.candidates[0]} [${others.join(' | ')}]${kept}` : w.candidates[0] + kept;
    });
    return `"${rowText[r]}"  words: ${parts.join('  |  ')}`;
}

// A typed row is logged 2 s after the last change to it, with its final text
function logTypedLater(r) {
    clearTimeout(typedTimers[r]);
    typedTimers[r] = setTimeout(() => {
        delete typedTimers[r];
        if (rowOverride[r] !== undefined) logEvent(`row ${r + 1} typed: "${rowOverride[r]}"`);
    }, 2000);
}

// Logs each highlight once, with why the word is uncertain
function logNewMarks() {
    for (const m of marks) {
        if (m.kind === 'fixed') continue;   // logged as "auto-fixed" when it happened
        const why = [
            ...m.errors.map(d => `error ${[d.source, d.id].filter(Boolean).join(' ')}`),
            ...(m.unknownNames.length ? [`unknown name ${m.unknownNames.join(', ')}`] : [])
        ].join(', ');
        const key = `${m.row}:${m.index}:${m.candidates[0]}:${why}`;
        if (loggedMarks.has(key)) continue;
        loggedMarks.add(key);
        logEvent(`row ${m.row + 1} highlighted: "${m.candidates[0]}" (${why})`);
    }
}

// ---- Choosing the recognizer ----
function chosenRecognizer() {
    return String(setting('recognizer', '') || '').trim();
}

// Lists the recognizers installed on this PC and stores the choice in the setting
async function chooseRecognizer() {
    if (serverUrl()) {
        vscode.window.showInformationMessage('Recognizers can be chosen for the recognizer bundled with the extension. '
            + 'handwrittenCsharp.serverUrl is set, so the Handwritten_IDE server recognizes with the Windows default.');
        return;
    }
    let installed;
    try { installed = await bundled.listRecognizers(); }
    catch (err) { vscode.window.showErrorMessage(err.message); return; }
    const current = chosenRecognizer();
    const items = [
        { label: 'Windows default', description: current ? '' : 'in use', detail: 'The recognizer set in Windows (language settings)', value: '' },
        ...installed.map(name => ({ label: name, description: name === current ? 'in use' : '', value: name }))
    ];
    if (current && !installed.includes(current)) {
        items.push({ label: current, description: 'in use, but not installed on this PC', value: current });
    }
    const pick = await vscode.window.showQuickPick(items, { title: 'Handwriting recognizer', placeHolder: 'Used for the next rows you write' });
    if (!pick || pick.value === current) return;
    await vscode.workspace.getConfiguration('handwrittenCsharp').update('recognizer', pick.value, vscode.ConfigurationTarget.Global);
    vscode.window.showInformationMessage(`Handwriting recognizer: ${pick.label}`);
}

// ---- Settings ----
function setting(name, fallback) {
    const v = vscode.workspace.getConfiguration('handwrittenCsharp').get(name);
    return v === undefined || v === null ? fallback : v;
}

// The settings the pad uses while writing (row height is sent only when the pad opens)
// A number setting within its limits; a wrong value in settings.json falls back to the default
function numberSetting(name, fallback, min, max) {
    const v = Number(setting(name, fallback));
    return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
}

function padSettings() {
    return {
        recognitionDelay: numberSetting('recognitionDelay', 800, 200, 3000),
        inkWidth: numberSetting('inkWidth', 2, 1, 6),
        fingerWriting: setting('fingerWriting', false) === true
    };
}

function onSettingsChange(e) {
    if (!panel || !e.affectsConfiguration('handwrittenCsharp')) return;
    if (e.affectsConfiguration('handwrittenCsharp.recognizer')) {
        lastWarningShown = '';
        logEvent(`Recognizer changed to: ${chosenRecognizer() || 'Windows default'}`);
    }
    post({ type: 'settings', ...padSettings() });
    if (e.affectsConfiguration('handwrittenCsharp.rowHeight')) {
        vscode.window.showInformationMessage('The new row height applies when the writing pad is opened again. '
            + 'Files with saved handwriting keep the row height they were written with.');
    }
}

// ---- Alternatives list ----
// Opens when the cursor is put inside an uncertain word with a tap or click
function onSelection(e) {
    if (!isTarget(e.textEditor.document)) return;
    if (e.kind !== vscode.TextEditorSelectionChangeKind.Mouse) { lastMarkKey = ''; return; }
    if (e.selections.length !== 1 || !e.selections[0].isEmpty) return;
    const mark = markAt(e.selections[0].active);
    const key = mark ? `${mark.row}:${mark.index}:${mark.candidates[0]}` : '';
    if (!mark || key === lastMarkKey) { lastMarkKey = key; return; }
    lastMarkKey = key;
    showAlternatives(mark);
}

function markAt(pos) {
    return marks.find(m => m.row === pos.line && pos.character >= m.start && pos.character <= m.end);
}

function showAlternativesAtCursor() {
    const ed = vscode.window.activeTextEditor;
    const mark = ed && isTarget(ed.document) ? markAt(ed.selection.active) : null;
    if (!mark) { vscode.window.showInformationMessage('The cursor is not on a highlighted word.'); return; }
    showAlternatives(mark);
}

async function showAlternatives(mark) {
    const reasons = [
        ...(mark.rule ? [`Changed automatically (${codefixes.RULES[mark.rule]}); recognized as "${mark.original}"`] : []),
        ...mark.errors.map(d => `${[d.source, d.id].filter(Boolean).join(' ')}: ${d.message}`),
        ...(mark.unknownNames.length ? [`Unknown name: ${mark.unknownNames.join(', ')}`] : [])
    ];
    const items = [];
    const others = mark.candidates.slice(1);
    if (others.length) items.push({ label: 'Other readings', kind: vscode.QuickPickItemKind.Separator });
    others.forEach((c, i) => items.push({ label: c, k: i + 1 }));
    items.push({ label: '', kind: vscode.QuickPickItemKind.Separator });
    items.push({ label: mark.kind === 'fixed' ? `$(check) Keep "${mark.candidates[0]}"` : '$(check) Keep as written', keep: true });
    const pick = await vscode.window.showQuickPick(items, {
        title: `"${mark.candidates[0]}"  (row ${mark.row + 1})`,
        placeHolder: reasons.join('  |  ') || 'Choose the right reading'
    });
    if (!pick) return;
    if (pick.keep) await keepWord(mark.row, mark.index);
    else await chooseCandidate(mark.row, mark.index, pick.k);
}

// Use the k-th candidate of the word instead of the best one
async function chooseCandidate(row, index, k) {
    const w = (rowWords[row] || [])[index];
    if (!w || !w.candidates[k]) return;
    if (w.original === undefined) w.original = w.candidates[0];
    const [chosen] = w.candidates.splice(k, 1);
    w.candidates.unshift(chosen);
    w.checked = true;
    w.method = 'candidate';
    logEvent(`row ${row + 1} corrected: "${w.original}" -> "${chosen}" (alternative ${k + 1} of ${w.candidates.length})`);
    rowText[row] = textFromWords(row);
    await writeLines([{ row, text: lineFor(row) }]);
    scheduleValidate();
}

// The recognizer's reading is what was written; stop flagging it
async function keepWord(row, index) {
    const w = (rowWords[row] || [])[index];
    if (!w) return;
    if (w.original === undefined) w.original = w.candidates[0];
    w.checked = true;
    w.method = 'kept';
    logEvent(`row ${row + 1} kept as written: "${w.candidates[0]}"`);
    scheduleValidate();
}

function padHtml(webview, context) {
    const media = vscode.Uri.joinPath(context.extensionUri, 'media');
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(media, 'pad.js'));
    const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(media, 'pad.css'));
    const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const html = fs.readFileSync(path.join(context.extensionPath, 'media', 'pad.html'), 'utf8');
    return html
        .replace(/\{\{csp\}\}/g, webview.cspSource)
        .replace(/\{\{nonce\}\}/g, nonce)
        .replace('{{script}}', scriptUri.toString())
        .replace('{{style}}', styleUri.toString());
}

function deactivate() { }

module.exports = { activate, deactivate };
