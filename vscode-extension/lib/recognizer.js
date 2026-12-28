// Starts the bundled recognition helper (bin/recognizer/HandwritingRecognizer.dll) and talks to it
// through standard input and output, one JSON object per line (see recognizer/Program.cs).
// The helper is started on first use and again if it stops.

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const REQUEST_TIMEOUT_MS = 20000;   // the first request also waits for the helper to start

class BundledRecognizer {
    constructor(extensionPath, log, warn) {
        this.warn = warn || (() => { });   // the chosen recognizer is not installed (the default was used)
        this.dll = path.join(extensionPath, 'bin', 'recognizer', 'HandwritingRecognizer.dll');
        this.log = log || (() => { });
        this.proc = null;
        this.ready = null;        // promise: resolves with the list of installed recognizers
        this.pending = new Map(); // id -> { resolve, reject, timer }
        this.nextId = 1;
        this.buffer = '';
    }

    // Why the helper cannot run here, or null if it can
    problem() {
        if (process.platform !== 'win32') {
            return 'Handwriting recognition needs Windows (it uses the Windows ink recognizer). '
                + 'Open the folder on a Windows PC, or connect to one with a Remote Tunnel.';
        }
        if (!fs.existsSync(this.dll)) {
            return 'The recognition helper is missing from the extension (bin/recognizer). '
                + 'Build it with dotnet publish, or set handwrittenCsharp.serverUrl to use the Handwritten_IDE server.';
        }
        return null;
    }

    start() {
        if (this.ready) return this.ready;
        const problem = this.problem();
        if (problem) return Promise.reject(new Error(problem));

        this.ready = new Promise((resolve, reject) => {
            const proc = spawn('dotnet', [this.dll], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
            this.proc = proc;
            this.buffer = '';
            proc.stdout.setEncoding('utf8');
            proc.stdout.on('data', chunk => {
                this.buffer += chunk;
                let nl;
                while ((nl = this.buffer.indexOf('\n')) >= 0) {
                    const line = this.buffer.slice(0, nl).trim();
                    this.buffer = this.buffer.slice(nl + 1);
                    if (!line) continue;
                    let msg;
                    try { msg = JSON.parse(line); } catch { this.log('recognizer: ' + line); continue; }
                    if (msg.ready) { resolve(msg.recognizers || []); continue; }
                    const p = this.pending.get(msg.id);
                    if (!p) continue;
                    this.pending.delete(msg.id);
                    clearTimeout(p.timer);
                    if (msg.warning) this.warn(msg.warning);
                    if (msg.ok) p.resolve(msg.result); else p.reject(new Error(msg.error || 'recognition failed'));
                }
            });
            proc.stderr.setEncoding('utf8');
            proc.stderr.on('data', d => this.log('recognizer: ' + d.trim()));
            proc.on('error', err => {
                const message = err.code === 'ENOENT'
                    ? 'The .NET runtime ("dotnet") was not found. Install the .NET SDK or runtime (version 10).'
                    : 'The recognition helper could not start: ' + err.message;
                this.stopped(new Error(message));
                reject(new Error(message));
            });
            proc.on('exit', code => {
                const err = new Error(`The recognition helper stopped (exit code ${code}).`);
                this.stopped(err);
                reject(err);   // no effect if it was ready already
            });
        });
        return this.ready;
    }

    // Fails what was waiting; the next request starts the helper again
    stopped(err) {
        this.proc = null;
        this.ready = null;
        for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(err); }
        this.pending.clear();
    }

    async send(cmd, body) {
        await this.start();
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                // A helper that stops answering is stuck (seen once in testing, before it crashed):
                // stop it, so the next request starts a fresh one instead of waiting on it too
                this.pending.delete(id);
                reject(new Error('The recognition helper did not answer in time.'));
                this.restart('The recognition helper did not answer in time and was restarted.');
            }, REQUEST_TIMEOUT_MS);
            this.pending.set(id, { resolve, reject, timer });
            this.proc.stdin.write(JSON.stringify({ id, cmd, ...body }) + '\n');
        });
    }

    // recognizer: an installed recognizer's name, or empty for the Windows default
    recognize(strokes, recognizer) { return this.send('recognize', { strokes, recognizer: recognizer || '' }); }

    // The recognizers installed on this PC (asked again, so newly installed ones are included)
    listRecognizers() { return this.send('recognizers', {}); }

    // Stops the helper; everything still waiting fails and the next request starts a new one
    restart(reason) {
        const proc = this.proc;
        this.stopped(new Error(reason));
        if (proc) { proc.removeAllListeners('exit'); proc.kill(); }
    }

    dispose() {
        if (this.proc) { this.proc.kill(); }
        this.stopped(new Error('The extension stopped.'));
    }
}

module.exports = { BundledRecognizer };
