// Writing pad (step 1 spike). Same stroke format and row logic as the web app's capture.js,
// kept small on purpose: pen draws, finger scrolls, changed rows are recognized after a pause.
(function () {
    const vscode = acquireVsCodeApi();

    const LINE_HEIGHT = 35;          // px per ruled row
    const TOP_MARGIN = 10;           // px above the first row
    const GUTTER_WIDTH = 44;         // px for the row numbers; strokes starting here are ignored
    const ROWS = 30;
    const WIDTH = 1600;
    const ALLOWED_TYPES = ['pen'];
    const RECOGNIZE_DELAY_MS = 800;

    const area = document.getElementById('area');
    const canvas = document.getElementById('ink');
    const ctx = canvas.getContext('2d');
    const statusEl = document.getElementById('status');
    const timingsEl = document.getElementById('timings');

    const strokes = [];
    let current = null;
    let nextId = 1;
    let touchScroll = null;
    const dirtyRows = new Set();
    let recognizeTimer = null;
    let requestId = 0;
    const pending = {};              // request id -> { sentAt, rows }

    function themeColor(name, fallback) {
        const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
        return v || fallback;
    }

    function resize() {
        const dpr = window.devicePixelRatio || 1;
        const h = TOP_MARGIN + ROWS * LINE_HEIGHT;
        canvas.style.width = WIDTH + 'px';
        canvas.style.height = h + 'px';
        canvas.width = WIDTH * dpr;
        canvas.height = h * dpr;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        redraw();
    }

    function rowOfY(y) {
        const r = Math.floor((y - TOP_MARGIN) / LINE_HEIGHT);
        return Math.max(0, Math.min(ROWS - 1, r));
    }

    function majorityRow(points) {
        const counts = new Map();
        for (const p of points) {
            const r = rowOfY(p.y);
            counts.set(r, (counts.get(r) || 0) + 1);
        }
        let best = -1, bestCount = -1;
        for (const [r, c] of counts) {
            if (c > bestCount || (c === bestCount && r < best)) { best = r; bestCount = c; }
        }
        return best;
    }

    function redraw() {
        ctx.clearRect(0, 0, WIDTH, canvas.height);
        const fg = themeColor('--vscode-foreground', '#888');
        // rules and row numbers
        ctx.lineWidth = 1;
        ctx.strokeStyle = themeColor('--vscode-editorLineNumber-foreground', '#999');
        ctx.fillStyle = ctx.strokeStyle;
        ctx.font = '12px sans-serif';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        for (let r = 0; r < ROWS; r++) {
            const y = TOP_MARGIN + (r + 1) * LINE_HEIGHT;
            ctx.globalAlpha = 0.35;
            ctx.beginPath(); ctx.moveTo(GUTTER_WIDTH, y); ctx.lineTo(WIDTH, y); ctx.stroke();
            ctx.globalAlpha = 1;
            ctx.fillText(String(r + 1), GUTTER_WIDTH - 8, y - LINE_HEIGHT / 2);
        }
        ctx.beginPath(); ctx.moveTo(GUTTER_WIDTH, 0); ctx.lineTo(GUTTER_WIDTH, canvas.height); ctx.stroke();
        // ink
        ctx.strokeStyle = fg;
        ctx.lineWidth = 2;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (const s of strokes) drawStroke(s);
        if (current) drawStroke(current);
    }

    function drawStroke(s) {
        if (s.points.length === 0) return;
        ctx.beginPath();
        ctx.moveTo(s.points[0].x, s.points[0].y);
        for (const p of s.points) ctx.lineTo(p.x, p.y);
        ctx.stroke();
    }

    function pos(e) {
        const r = canvas.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top, t: Math.round(e.timeStamp), pressure: e.pressure };
    }

    canvas.addEventListener('pointerdown', e => {
        if (e.pointerType === 'touch') {
            touchScroll = { id: e.pointerId, x: e.clientX, y: e.clientY };
            return;
        }
        if (!ALLOWED_TYPES.includes(e.pointerType)) return;
        const p = pos(e);
        if (p.x < GUTTER_WIDTH) return;
        canvas.setPointerCapture(e.pointerId);
        current = { id: nextId++, pointerType: e.pointerType, points: [p] };
        clearTimeout(recognizeTimer);
    });

    canvas.addEventListener('pointermove', e => {
        if (touchScroll && e.pointerId === touchScroll.id) {
            area.scrollLeft -= e.clientX - touchScroll.x;
            area.scrollTop -= e.clientY - touchScroll.y;
            touchScroll.x = e.clientX; touchScroll.y = e.clientY;
            return;
        }
        if (!current) return;
        const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
        for (const ce of events) current.points.push(pos(ce));
        redraw();
    });

    function endStroke(e) {
        if (touchScroll && e.pointerId === touchScroll.id) { touchScroll = null; return; }
        if (!current) return;
        if (current.points.length >= 2) {
            current.row = majorityRow(current.points);
            strokes.push(current);
            dirtyRows.add(current.row);
        }
        current = null;
        redraw();
        clearTimeout(recognizeTimer);
        recognizeTimer = setTimeout(recognizeDirty, RECOGNIZE_DELAY_MS);
    }
    canvas.addEventListener('pointerup', endStroke);
    canvas.addEventListener('pointercancel', endStroke);

    function recognizeDirty() {
        if (dirtyRows.size === 0) return;
        const rows = [...dirtyRows];
        dirtyRows.clear();
        const id = ++requestId;
        const sent = strokes.filter(s => rows.includes(s.row));
        pending[id] = { sentAt: performance.now(), rows };
        statusEl.textContent = 'Recognizing rows ' + rows.map(r => r + 1).join(', ') + ' ...';
        vscode.postMessage({ type: 'recognize', id, strokes: sent });
    }

    // ---- Ping test: 10 round trips pad -> extension -> pad, without the recognizer ----
    let pingStart = {}, pingTimes = [];
    document.getElementById('pingBtn').addEventListener('click', () => {
        pingTimes = [];
        sendPing(1);
    });
    function sendPing(n) {
        pingStart[n] = performance.now();
        vscode.postMessage({ type: 'ping', id: n });
    }

    document.getElementById('clearBtn').addEventListener('click', () => {
        const usedRows = [...new Set(strokes.map(s => s.row))];
        strokes.length = 0;
        dirtyRows.clear();
        redraw();
        // clear the matching lines in the code editor
        if (usedRows.length) vscode.postMessage({ type: 'recognize', id: ++requestId, strokes: [] , emptyRows: usedRows });
    });

    function logLine(text) {
        const div = document.createElement('div');
        div.textContent = new Date().toLocaleTimeString() + '  ' + text;
        timingsEl.prepend(div);
    }

    window.addEventListener('message', e => {
        const msg = e.data;
        if (msg.type === 'pong') {
            pingTimes.push(performance.now() - pingStart[msg.id]);
            if (msg.id < 10) { sendPing(msg.id + 1); return; }
            const mean = pingTimes.reduce((a, b) => a + b, 0) / pingTimes.length;
            const sorted = [...pingTimes].sort((a, b) => a - b);
            const text = `Ping x10: mean ${mean.toFixed(0)} ms, min ${sorted[0].toFixed(0)} ms, max ${sorted[9].toFixed(0)} ms`;
            statusEl.textContent = text;
            logLine(text);
        } else if (msg.type === 'recognized') {
            const p = pending[msg.id];
            if (!p) return;
            delete pending[msg.id];
            const total = performance.now() - p.sentAt;
            const text = msg.rows.map(r => `${r.row + 1}: ${r.text}`).join(' | ');
            statusEl.textContent = text || '(nothing recognized)';
            logLine(`total ${total.toFixed(0)} ms (server ${msg.serverMs} ms, tunnel ~${(total - msg.serverMs).toFixed(0)} ms)  ${text}`);
        } else if (msg.type === 'error') {
            delete pending[msg.id];
            statusEl.textContent = 'Error: ' + msg.message + ' (is the recognition server running?)';
            logLine('Error: ' + msg.message);
        }
    });

    resize();
})();
