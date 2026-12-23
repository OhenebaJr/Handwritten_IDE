// Handwritten C# - step 3
// Opens a writing pad (webview) beside the code editor. The pad sends the strokes of changed rows
// to this extension, which forwards them to the recognition server (/api/recognize) and writes the
// text into the editor line with the same number.
//
// This extension owns the recognized words of every row (as capture.js did in the web app):
// - the row text is built from the best candidate of each word with the web app's spacing rules (lib/spacing.js)
// - uncertain words (a Roslyn error touches them, or they contain an unknown name; lib/wordanalysis.js)
//   are highlighted in the editor; tapping one opens the alternatives list
// - corrected or kept words stay corrected when the row is recognized again, unless strokes were
//   added or erased on top of them
// - Roslyn problems are shown only on confirmed rows (no highlighted words, or typed in the editor)
// - typing in the editor makes the row's text "typed"; adding or removing lines in the editor moves
//   the pad's rows with them

const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const spacing = require('./lib/spacing.js');
const wordAnalysis = require('./lib/wordanalysis.js');

const INDENT_SPACES = 4;       // spaces per indent step of the pad
const SCROLL_ECHO_MS = 400;    // scroll events this soon after our own scroll are ignored
const VALIDATE_DELAY_MS = 300;

let panel = null;              // the writing pad, only one at a time
let targetUri = null;          // the document the pad writes into
let layoutVersion = 0;         // bumped on every row insert/delete; stale recognition results are not written
let lastRevealAt = 0;
let ownEdits = 0;              // > 0 while this extension is editing the document

// ---- Row state (row index = 0-based line number) ----
const rowText = {};            // row -> text built from the words (without indentation)
const rowWords = {};           // row -> [{ candidates, x, y, width, height, checked, method, original }]
const rowIndent = {};          // row -> indent steps (mirrors the pad)
const rowOverride = {};        // row -> whole line typed in the editor; replaces the recognized text

let marks = [];                // uncertain words: { row, index, kind, start, end, candidates, roslyn, unknownNames }
let validateTimer = null;
let validateId = 0;
let lastValidated = { code: null, list: [] };
let lastMarkKey = '';          // the mark the cursor is in, so the list opens once per tap

let decoRoslyn, decoVocab, decoBoth, diagnostics, statusItem;

function activate(context) {
    decoRoslyn = vscode.window.createTextEditorDecorationType({
        backgroundColor: 'rgba(255, 140, 0, 0.30)', borderColor: '#e8590c', borderStyle: 'none none solid none', borderWidth: '0 0 2px 0'
    });
    decoVocab = vscode.window.createTextEditorDecorationType({
        backgroundColor: 'rgba(121, 80, 242, 0.22)', borderColor: '#7950f2', borderStyle: 'none none solid none', borderWidth: '0 0 2px 0'
    });
    decoBoth = vscode.window.createTextEditorDecorationType({
        backgroundColor: 'rgba(255, 140, 0, 0.30)', borderColor: '#7950f2', borderStyle: 'none none solid none', borderWidth: '0 0 2px 0'
    });
    diagnostics = vscode.languages.createDiagnosticCollection('handwrittenCsharp');
    statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);

    context.subscriptions.push(
        decoRoslyn, decoVocab, decoBoth, diagnostics, statusItem,
        vscode.commands.registerCommand('handwrittenCsharp.openPad', () => openPad(context)),
        vscode.commands.registerCommand('handwrittenCsharp.showAlternatives', () => showAlternativesAtCursor()),
        vscode.window.onDidChangeTextEditorVisibleRanges(e => {
            if (!panel || !isTarget(e.textEditor.document)) return;
            if (Date.now() - lastRevealAt < SCROLL_ECHO_MS) return;
            const top = e.visibleRanges.length ? e.visibleRanges[0].start.line : 0;
            post({ type: 'editorScroll', topLine: top });
        }),
        vscode.window.onDidChangeTextEditorSelection(e => onSelection(e)),
        vscode.window.onDidChangeVisibleTextEditors(() => applyDecorations()),
        vscode.workspace.onDidChangeTextDocument(e => onDocumentChange(e))
    );
}

function isTarget(doc) { return !!targetUri && doc.uri.toString() === targetUri.toString(); }
function targetEditors() { return vscode.window.visibleTextEditors.filter(e => isTarget(e.document)); }
function post(msg) { panel?.webview.postMessage(msg); }

function openPad(context) {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
        vscode.window.showWarningMessage('Open a .cs file first, then open the writing pad.');
        return;
    }
    if (panel) {
        panel.reveal(vscode.ViewColumn.Beside);
        return;
    }
    if (!targetUri || !isTarget(editor.document)) resetState();
    targetUri = editor.document.uri;

    panel = vscode.window.createWebviewPanel(
        'handwrittenCsharp.pad',
        'Writing Pad',
        { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
        {
            enableScripts: true,
            retainContextWhenHidden: true,
            localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')]
        }
    );
    panel.webview.html = padHtml(panel.webview, context);
    panel.onDidDispose(() => { panel = null; resetState(); }, null, context.subscriptions);
    panel.webview.onDidReceiveMessage(msg => handleMessage(msg), null, context.subscriptions);
    scheduleValidate();
}

// The pad's handwriting is lost when it is closed, so the word state goes too
function resetState() {
    for (const obj of [rowText, rowWords, rowIndent, rowOverride]) for (const k of Object.keys(obj)) delete obj[k];
    marks = [];
    lastValidated = { code: null, list: [] };
    applyDecorations();
    diagnostics?.clear();
    statusItem?.hide();
}

async function handleMessage(msg) {
    switch (msg.type) {
        case 'ping':
            post({ type: 'pong', id: msg.id });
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
        case 'padScroll':
            revealLine(msg.topRow);
            return;
    }
}

// ---- Recognition ----
async function recognize(msg) {
    const serverUrl = vscode.workspace.getConfiguration('handwrittenCsharp').get('serverUrl');
    const received = Date.now();
    try {
        let results = [];
        if (msg.strokes.length > 0) {   // all strokes of these rows erased: nothing to recognize
            const res = await fetch(serverUrl.replace(/\/$/, '') + '/api/recognize', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ strokes: msg.strokes })
            });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            results = await res.json();
        }
        const serverMs = Date.now() - received;
        const stale = msg.layoutVersion !== layoutVersion;
        if (!stale) {
            const regions = msg.regions || [];
            for (const r of msg.rows) {
                const old = rowWords[r];
                delete rowWords[r];
                rowText[r] = '';
                delete rowOverride[r];   // new strokes on a row replace what was typed for it
                const rr = results.find(x => x.row === r);
                if (!rr || !rr.words.length) continue;
                rowWords[r] = rr.words;
                carryOverCorrections(old, rowWords[r], regions.filter(g => g.row === r));
                rowText[r] = textFromWords(r);
            }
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
        post({ type: 'error', id: msg.id, message: String(err && err.message || err), rows: msg.rows });
    }
}

function textFromWords(r) {
    return spacing.join((rowWords[r] || []).map(w => w.candidates[0] || ''));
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
        delete rowText[r]; delete rowWords[r]; delete rowIndent[r]; delete rowOverride[r];
        if (had) lines.push({ row: r, text: '' });
    }
    await writeLines(lines);
    scheduleValidate();
}

// Moves every row value through fn(oldRow) -> newRow or null (row removed)
function remapState(fn) {
    for (const obj of [rowText, rowWords, rowIndent, rowOverride]) {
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
    }
    scheduleValidate();
}

// ---- Uncertain words and Roslyn problems ----
function scheduleValidate() {
    clearTimeout(validateTimer);
    validateTimer = setTimeout(validate, VALIDATE_DELAY_MS);
}

// The data wordanalysis.js expects. Lines that did not come from the pad (typed, or already in the
// file) are passed as typed text with no indentation, so the code it builds is the document's text.
async function analysisData() {
    const doc = await targetDoc();
    const data = { rows: {}, words: {}, indent: {}, override: {} };
    if (!doc) return data;
    for (let r = 0; r < doc.lineCount; r++) {
        const line = doc.lineAt(r).text;
        const fromPad = rowOverride[r] === undefined && rowText[r] && line === lineFor(r);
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

async function validate() {
    if (!targetUri) return;
    const data = await analysisData();
    const code = wordAnalysis.analyse(data, [], INDENT_SPACES).code;
    let list = [];
    if (code && code === lastValidated.code) {
        list = lastValidated.list;
    } else if (code) {
        showMarks(data, [], false);   // unknown names are known at once; Roslyn errors follow
        const id = ++validateId;
        try {
            const serverUrl = vscode.workspace.getConfiguration('handwrittenCsharp').get('serverUrl');
            const res = await fetch(serverUrl.replace(/\/$/, '') + '/api/validate', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code })
            });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            list = await res.json();
        } catch (err) {
            statusItem.text = '$(warning) Roslyn check failed: ' + (err.message || err);
            statusItem.show();
            return;
        }
        if (id !== validateId) return;   // the code changed while waiting
        lastValidated = { code, list };
    }
    showMarks(data, list, true);
}

function classify(info) {
    const roslynErrors = info.roslyn.filter(d => d.severity === 'Error');
    const unknown = info.unknownNames.length > 0;
    if (roslynErrors.length && unknown) return 'both';
    if (roslynErrors.length) return 'roslyn';
    if (unknown) return 'vocab';
    return null;
}

function showMarks(data, list, known) {
    const analysis = wordAnalysis.analyse(data, list, INDENT_SPACES);
    marks = [];
    for (const key of Object.keys(analysis.rows)) {
        const row = Number(key);
        analysis.rows[row].forEach((info, index) => {
            const word = (data.words[row] || [])[index];
            if (!word || word.checked) return;
            const kind = classify(info);
            if (!kind) return;
            marks.push({
                row, index, kind,
                start: info.range.start - 1, end: info.range.end - 1,   // 0-based, end exclusive
                candidates: word.candidates.slice(),
                roslyn: info.roslyn.filter(d => d.severity === 'Error').map(d => ({ id: d.id, message: d.message })),
                unknownNames: info.unknownNames.slice()
            });
        });
    }
    applyDecorations();
    if (known) showProblems(list);
}

function applyDecorations() {
    const ranges = kind => marks.filter(m => m.kind === kind).map(m => new vscode.Range(m.row, m.start, m.row, m.end));
    for (const ed of targetEditors()) {
        ed.setDecorations(decoRoslyn, ranges('roslyn'));
        ed.setDecorations(decoVocab, ranges('vocab'));
        ed.setDecorations(decoBoth, ranges('both'));
    }
}

// Roslyn problems are shown only on confirmed rows: rows without highlighted words.
// On the other rows they may be recognition errors, not mistakes in the program.
function showProblems(list) {
    const unconfirmed = new Set(marks.map(m => m.row));
    const shown = list.filter(d => !unconfirmed.has(d.startLine - 1));
    const hidden = list.filter(d => unconfirmed.has(d.startLine - 1));
    diagnostics.set(targetUri, shown.map(d => {
        const diag = new vscode.Diagnostic(
            new vscode.Range(d.startLine - 1, d.startColumn - 1, d.endLine - 1, d.endColumn - 1),
            d.message,
            d.severity === 'Error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning);
        diag.code = d.id;
        diag.source = 'Roslyn (handwriting)';
        return diag;
    }));
    if (hidden.length) {
        const rows = [...new Set(hidden.map(d => d.startLine))].sort((a, b) => a - b);
        statusItem.text = `$(eye-closed) ${hidden.length} problem(s) hidden`;
        statusItem.tooltip = `Row(s) ${rows.join(', ')} still have uncertain words`;
        statusItem.show();
    } else {
        statusItem.hide();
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
        ...mark.roslyn.map(d => `Roslyn ${d.id}: ${d.message}`),
        ...(mark.unknownNames.length ? [`Unknown name: ${mark.unknownNames.join(', ')}`] : [])
    ];
    const items = [];
    const others = mark.candidates.slice(1);
    if (others.length) items.push({ label: 'Other readings', kind: vscode.QuickPickItemKind.Separator });
    others.forEach((c, i) => items.push({ label: c, k: i + 1 }));
    items.push({ label: '', kind: vscode.QuickPickItemKind.Separator });
    items.push({ label: '$(check) Keep as written', keep: true });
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
    scheduleValidate();
}

// ---- Scrolling ----
function revealLine(row) {
    const editor = targetEditors()[0];
    if (!editor) return;
    const line = Math.max(0, Math.min(row, editor.document.lineCount - 1));
    lastRevealAt = Date.now();
    editor.revealRange(new vscode.Range(line, 0, line, 0), vscode.TextEditorRevealType.AtTop);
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
