// Handwritten C# - step 1 (spike)
// Opens a writing pad (webview) beside the code editor. The pad sends the strokes of changed rows
// to this extension, which forwards them to the existing recognition server (/api/recognize)
// and writes the recognized text into the matching line of the code editor.
// Timings are sent back to the pad so the latency through the tunnel can be measured.

const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

let panel = null;          // the writing pad, only one at a time
let targetUri = null;      // the document the pad writes into

function activate(context) {
    context.subscriptions.push(
        vscode.commands.registerCommand('handwrittenCsharp.openPad', () => openPad(context))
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

async function handleMessage(msg) {
    if (msg.type === 'ping') {
        // Round trip pad -> extension -> pad, without the recognizer
        panel?.webview.postMessage({ type: 'pong', id: msg.id });
        return;
    }
    if (msg.type === 'recognize') {
        const serverUrl = vscode.workspace.getConfiguration('handwrittenCsharp').get('serverUrl');
        const t0 = Date.now();
        if (!msg.strokes || msg.strokes.length === 0) {
            await writeRows([], msg.emptyRows || []);   // Clear: only empty the lines
            return;
        }
        try {
            const res = await fetch(serverUrl.replace(/\/$/, '') + '/api/recognize', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ strokes: msg.strokes })
            });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const rows = await res.json();
            const serverMs = Date.now() - t0;
            await writeRows(rows, msg.emptyRows || []);
            panel?.webview.postMessage({ type: 'recognized', id: msg.id, rows, serverMs });
        } catch (err) {
            panel?.webview.postMessage({ type: 'error', id: msg.id, message: String(err && err.message || err) });
        }
    }
}

// Writes each recognized row into the line with the same number. Rows whose strokes were
// all erased come in emptyRows and are cleared. Adds lines at the end when the document is too short.
async function writeRows(rows, emptyRows) {
    if (!targetUri) return;
    const doc = await vscode.workspace.openTextDocument(targetUri);
    const lines = [
        ...rows.map(r => ({ row: r.row, text: r.text })),
        ...emptyRows.map(row => ({ row, text: '' }))
    ];
    if (lines.length === 0) return;

    // First make sure every row has a line, then replace the lines
    const maxRow = Math.max(...lines.map(l => l.row));
    if (maxRow >= doc.lineCount) {
        const grow = new vscode.WorkspaceEdit();
        const end = doc.lineAt(doc.lineCount - 1).range.end;
        grow.insert(targetUri, end, '\n'.repeat(maxRow - doc.lineCount + 1));
        await vscode.workspace.applyEdit(grow);
    }
    const edit = new vscode.WorkspaceEdit();
    for (const l of lines) {
        edit.replace(targetUri, doc.lineAt(l.row).range, l.text);
    }
    await vscode.workspace.applyEdit(edit);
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
