// Handwritten C# - step 2
// Opens a writing pad (webview) beside the code editor. The pad sends the strokes of changed rows
// to this extension, which forwards them to the recognition server (/api/recognize) and writes the
// recognized text into the matching line of the code editor. Row operations in the pad (insert,
// delete, indent) are mirrored in the editor, and the pad and the editor scroll together.

const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

const INDENT_SPACES = 4;       // spaces per indent step of the pad
const SCROLL_ECHO_MS = 400;    // scroll events this soon after our own scroll are ignored

let panel = null;              // the writing pad, only one at a time
let targetUri = null;          // the document the pad writes into
let layoutVersion = 0;         // bumped on every row insert/delete; stale recognition results are not written
let lastRevealAt = 0;          // time of the last scroll this extension made in the editor

function activate(context) {
    context.subscriptions.push(
        vscode.commands.registerCommand('handwrittenCsharp.openPad', () => openPad(context)),
        vscode.window.onDidChangeTextEditorVisibleRanges(e => {
            if (!panel || !targetUri || e.textEditor.document.uri.toString() !== targetUri.toString()) return;
            if (Date.now() - lastRevealAt < SCROLL_ECHO_MS) return;
            const top = e.visibleRanges.length ? e.visibleRanges[0].start.line : 0;
            panel.webview.postMessage({ type: 'editorScroll', topLine: top });
        })
    );
}

function openPad(context) {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
        vscode.window.showWarningMessage('Open a .cs file first, then open the writing pad.');
        return;
    }
    targetUri = editor.document.uri;

    if (panel) {
        panel.reveal(vscode.ViewColumn.Beside);
        return;
    }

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
    panel.onDidDispose(() => { panel = null; }, null, context.subscriptions);
    panel.webview.onDidReceiveMessage(msg => handleMessage(msg), null, context.subscriptions);
}

function post(msg) { panel?.webview.postMessage(msg); }

async function handleMessage(msg) {
    switch (msg.type) {
        case 'ping':
            post({ type: 'pong', id: msg.id });
            return;
        case 'recognize':
            await recognize(msg);
            return;
        case 'setLines':
            await writeLines(msg.lines);
            return;
        case 'insertLine':
            layoutVersion = msg.layoutVersion;
            await insertLine(msg.at);
            return;
        case 'deleteLine':
            layoutVersion = msg.layoutVersion;
            await deleteLine(msg.row);
            return;
        case 'padScroll':
            revealLine(msg.topRow);
            return;
    }
}

async function recognize(msg) {
    const serverUrl = vscode.workspace.getConfiguration('handwrittenCsharp').get('serverUrl');
    const received = Date.now();
    try {
        const res = await fetch(serverUrl.replace(/\/$/, '') + '/api/recognize', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ strokes: msg.strokes })
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const rows = await res.json();
        const serverMs = Date.now() - received;

        // Reply first, so the pad's timing is not held up by the editor edit
        post({ type: 'recognized', id: msg.id, rows, serverMs, layoutVersion: msg.layoutVersion });

        if (msg.layoutVersion !== layoutVersion) return;   // rows moved meanwhile; the pad recognizes again
        const indent = msg.indent || {};
        const lines = rows.map(r => ({ row: r.row, text: withIndent(r.text, indent[r.row] || 0) }));
        // rows that were sent but came back without words (everything erased) become empty lines
        for (const row of msg.rows || []) {
            if (!rows.some(r => r.row === row)) lines.push({ row, text: '' });
        }
        const t0 = Date.now();
        await writeLines(lines);
        post({ type: 'applied', id: msg.id, editMs: Date.now() - t0 });
    } catch (err) {
        post({ type: 'error', id: msg.id, message: String(err && err.message || err) });
    }
}

function withIndent(text, level) {
    return text ? ' '.repeat(level * INDENT_SPACES) + text : '';
}

async function targetDoc() {
    return targetUri ? vscode.workspace.openTextDocument(targetUri) : null;
}

// Makes sure the document has a line for every row up to maxRow
async function ensureLines(doc, maxRow) {
    if (maxRow < doc.lineCount) return;
    const grow = new vscode.WorkspaceEdit();
    const end = doc.lineAt(doc.lineCount - 1).range.end;
    grow.insert(targetUri, end, '\n'.repeat(maxRow - doc.lineCount + 1));
    await vscode.workspace.applyEdit(grow);
}

// Replaces whole lines: [{ row, text }]
async function writeLines(lines) {
    const doc = await targetDoc();
    if (!doc || !lines || lines.length === 0) return;
    await ensureLines(doc, Math.max(...lines.map(l => l.row)));
    const edit = new vscode.WorkspaceEdit();
    for (const l of lines) edit.replace(targetUri, doc.lineAt(l.row).range, l.text);
    await vscode.workspace.applyEdit(edit);
}

async function insertLine(at) {
    const doc = await targetDoc();
    if (!doc) return;
    await ensureLines(doc, at);
    const edit = new vscode.WorkspaceEdit();
    edit.insert(targetUri, new vscode.Position(at, 0), '\n');
    await vscode.workspace.applyEdit(edit);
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
    await vscode.workspace.applyEdit(edit);
}

function revealLine(row) {
    const editor = vscode.window.visibleTextEditors.find(e => targetUri && e.document.uri.toString() === targetUri.toString());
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
