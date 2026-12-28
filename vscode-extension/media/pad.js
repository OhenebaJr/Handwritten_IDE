// Writing pad (step 3). Ported from the web app's capture.js and rowmenu.js:
// pen draws, finger scrolls, eraser removes whole strokes, a tap on a row number opens the row menu
// (insert, delete, indent). Changed rows are recognized after a pause. The extension keeps the
// recognized words and writes the text into the editor line with the same number. The pad keeps the
// strokes, the indentation and the places where strokes were added or erased since the last recognition.
(function () {
    const vscode = acquireVsCodeApi();

    // ---- Tunable constants (same values as the web app) ----
    let LINE_HEIGHT = 35;            // px per ruled row (setting handwrittenCsharp.rowHeight, fixed once the pad opens)
    const TOP_MARGIN = 10;           // px above the first row
    const GUTTER_WIDTH = 44;         // px for the row numbers; fixed at the left edge, strokes cannot start on it
    const INITIAL_ROWS = 20;
    const MIN_EMPTY_ROWS = 10;       // keep at least this many empty rows below the last used row
    let RECOGNIZE_DELAY_MS = 800;    // pause after the last pen-up before recognition runs (setting)
    let inkWidth = 2;                // px (setting)
    let fingerWriting = false;       // setting: a finger writes too, two fingers scroll
    const touches = new Set();       // fingers on the pad right now
    function writerTypes() { return fingerWriting ? ['pen', 'touch'] : ['pen']; }
    const RIGHT_PADDING = 200;       // px of empty space kept right of the rightmost stroke
    const TAP_SLOP = 10;             // px a tap on a row number may move
    const TAP_MAX_MS = 500;          // longest press that still counts as a tap
    const INDENT_WIDTH = 40;         // px of one indent step (equals 4 spaces in the code)
    const ERASER_RADIUS = 10;        // px around the pen tip that counts as touching a stroke

    const area = document.getElementById('area');
    const canvas = document.getElementById('ink');
    const ctx = canvas.getContext('2d');
    const eraserBtn = document.getElementById('eraserBtn');
    const penBtn = document.getElementById('penBtn');
    const menu = document.getElementById('rowMenu');
    const backdrop = document.getElementById('menuBackdrop');

    const strokes = [];
    let current = null;
    let nextId = 1;
    let rows = INITIAL_ROWS;
    let contentWidth = 0;
    let touchScroll = null;
    let gutterTap = null;
    let eraserMode = false;
    let erasing = null;

    const dirtyRows = new Set();
    const rowIndent = {};            // row -> indent steps
    let dirtyRegions = [];           // boxes { row, x0, y0, x1, y1 } of strokes added or erased since the last recognition
    let recognizeTimer = null;
    let requestId = 0;
    let layoutVersion = 0;           // bumped on insert/delete row; stale results are recognized again
    const pending = {};              // request id -> { sentAt, rows, bytes, line }

    // ---- Layout ----
    function canvasHeight() { return TOP_MARGIN + rows * LINE_HEIGHT; }
    function canvasWidth() { return Math.max(area.clientWidth, contentWidth); }
    function writeStartX(row) { return GUTTER_WIDTH + (rowIndent[row] || 0) * INDENT_WIDTH; }
    // The gutter stays at the left edge of the pad when it is scrolled sideways, so in canvas
    // coordinates it starts at the horizontal scroll position
    function gutterLeft() { return area.scrollLeft; }
    function onGutter(x) { return x < gutterLeft() + GUTTER_WIDTH; }

    function lastUsedRow() {
        let last = -1;
        for (const s of strokes) if (s.row > last) last = s.row;
        for (const k of Object.keys(rowIndent)) if (+k > last) last = +k;
        return last;
    }

    // Keeps MIN_EMPTY_ROWS empty rows below the last used row
    function fitRows() {
        const need = Math.max(INITIAL_ROWS, lastUsedRow() + 1 + MIN_EMPTY_ROWS);
        if (need !== rows) { rows = need; return true; }
        return false;
    }

    function resize() {
        const dpr = window.devicePixelRatio || 1;
        const w = canvasWidth(), h = canvasHeight();
        canvas.style.width = w + 'px';
        canvas.style.height = h + 'px';
        canvas.width = w * dpr;
        canvas.height = h * dpr;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        redraw();
    }

    function rowOfY(y) {
        const r = Math.floor((y - TOP_MARGIN) / LINE_HEIGHT);
        return Math.max(0, Math.min(rows - 1, r));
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

    // ---- Drawing ----
    function themeColor(name, fallback) {
        const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
        return v || fallback;
    }

    // Rows changed but not recognized yet: waiting for the pause, or sent and not answered yet
    function waitingRows() {
        const set = new Set(dirtyRows);
        for (const p of Object.values(pending)) if (!p.done) p.rows.forEach(r => set.add(r));
        return set;
    }

    function redraw() {
        const w = canvasWidth(), h = canvasHeight();
        ctx.clearRect(0, 0, w, h);
        const ruleColor = themeColor('--vscode-editorLineNumber-foreground', '#999');
        ctx.lineWidth = 1;
        ctx.setLineDash([]);
        ctx.strokeStyle = ruleColor;
        ctx.fillStyle = ruleColor;
        ctx.font = '13px sans-serif';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.globalAlpha = 0.35;
        for (let r = 0; r < rows; r++) {
            const y = TOP_MARGIN + (r + 1) * LINE_HEIGHT;
            ctx.beginPath(); ctx.moveTo(GUTTER_WIDTH, y); ctx.lineTo(w, y); ctx.stroke();
        }
        ctx.globalAlpha = 1;

        // dashed "start writing here" line on indented rows
        ctx.strokeStyle = themeColor('--vscode-focusBorder', '#3794ff');
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 4]);
        for (let r = 0; r < rows; r++) {
            if (!rowIndent[r]) continue;
            const x = writeStartX(r);
            ctx.beginPath();
            ctx.moveTo(x, TOP_MARGIN + r * LINE_HEIGHT);
            ctx.lineTo(x, TOP_MARGIN + (r + 1) * LINE_HEIGHT);
            ctx.stroke();
        }
        ctx.setLineDash([]);

        setInkStyle();
        for (const s of strokes) drawStroke(s);
        if (current) drawStroke(current);
        drawGutter(h);
        setInkStyle();   // the stroke being written is drawn piece by piece with the current style
    }

    function setInkStyle() {
        ctx.strokeStyle = themeColor('--vscode-editor-foreground', '#ddd');
        ctx.lineWidth = inkWidth;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.setLineDash([]);
    }

    // Row numbers on an opaque strip at the left edge (handwriting scrolled sideways goes under it).
    // A row waiting for recognition gets a coloured bar and a coloured row number.
    function drawGutter(h) {
        const gx = gutterLeft();
        const accent = themeColor('--vscode-focusBorder', '#3794ff');
        const ruleColor = themeColor('--vscode-editorLineNumber-foreground', '#999');
        const waiting = waitingRows();
        ctx.fillStyle = themeColor('--vscode-editor-background', '#1e1e1e');
        ctx.fillRect(gx, 0, GUTTER_WIDTH, h);
        ctx.font = '13px sans-serif';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        for (let r = 0; r < rows; r++) {
            const top = TOP_MARGIN + r * LINE_HEIGHT;
            if (waiting.has(r)) {
                ctx.fillStyle = accent;
                ctx.fillRect(gx + 2, top + 4, 4, LINE_HEIGHT - 8);
                ctx.font = 'bold 13px sans-serif';
            } else {
                ctx.fillStyle = ruleColor;
                ctx.font = '13px sans-serif';
            }
            ctx.fillText(String(r + 1), gx + GUTTER_WIDTH - 8, top + LINE_HEIGHT / 2);
        }
        ctx.strokeStyle = ruleColor;
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(gx + GUTTER_WIDTH, 0); ctx.lineTo(gx + GUTTER_WIDTH, h); ctx.stroke();
    }

    // Scrolling sideways moves the gutter along, so the pad is drawn again
    let lastScrollLeft = 0, gutterFrame = 0;
    area.addEventListener('scroll', () => {
        if (area.scrollLeft === lastScrollLeft) return;
        lastScrollLeft = area.scrollLeft;
        if (!gutterFrame) gutterFrame = requestAnimationFrame(() => { gutterFrame = 0; redraw(); });
    });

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

    // ---- Eraser ----
    function distToSegment(px, py, a, b) {
        const dx = b.x - a.x, dy = b.y - a.y;
        const len2 = dx * dx + dy * dy;
        let t = len2 === 0 ? 0 : ((px - a.x) * dx + (py - a.y) * dy) / len2;
        t = Math.max(0, Math.min(1, t));
        return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
    }

    function strokeTouched(stroke, x, y) {
        const pts = stroke.points;
        if (pts.length === 1) return Math.hypot(x - pts[0].x, y - pts[0].y) <= ERASER_RADIUS;
        for (let i = 1; i < pts.length; i++) {
            if (distToSegment(x, y, pts[i - 1], pts[i]) <= ERASER_RADIUS) return true;
        }
        return false;
    }

    // Removes the strokes under the pen tip and returns them
    function eraseAt(x, y) {
        const removed = [];
        for (let i = strokes.length - 1; i >= 0; i--) {
            if (strokeTouched(strokes[i], x, y)) {
                dirtyRows.add(strokes[i].row);
                addDirtyRegion(strokes[i]);
                removed.push(strokes.splice(i, 1)[0]);
            }
        }
        return removed;
    }

    // ---- Undo: the last stroke written or the last eraser swipe ----
    // Row changes (insert, delete, indent, lines added or removed in the editor) and Clear empty
    // the list, because the strokes it holds would no longer be in the right place.
    const MAX_UNDO = 200;
    const undoStack = [];
    const undoBtn = document.getElementById('undoBtn');

    function pushUndo(action) {
        undoStack.push(action);
        if (undoStack.length > MAX_UNDO) undoStack.shift();
        undoBtn.disabled = false;
    }

    function clearUndo() {
        undoStack.length = 0;
        undoBtn.disabled = true;
    }

    function undo() {
        const action = undoStack.pop();
        undoBtn.disabled = undoStack.length === 0;
        if (!action) return;
        if (action.type === 'add') {
            const i = strokes.indexOf(action.stroke);
            if (i < 0) return;
            strokes.splice(i, 1);
            dirtyRows.add(action.stroke.row);
            addDirtyRegion(action.stroke);
        } else {   // 'erase': put the erased strokes back
            for (const st of action.strokes) {
                strokes.push(st);
                dirtyRows.add(st.row);
                addDirtyRegion(st);
            }
        }
        fitRows();
        resize();
        scheduleRecognition();
    }
    undoBtn.addEventListener('click', undo);

    // Pen and Eraser work as a two-button switch: exactly one is active
    function setEraserMode(on) {
        eraserMode = on;
        eraserBtn.classList.toggle('active', on);
        eraserBtn.setAttribute('aria-pressed', String(on));
        penBtn.classList.toggle('active', !on);
        penBtn.setAttribute('aria-pressed', String(!on));
    }
    penBtn.addEventListener('click', () => setEraserMode(false));
    eraserBtn.addEventListener('click', () => setEraserMode(true));

    // ---- Pointer handling ----
    canvas.addEventListener('pointerdown', e => {
        const p = pos(e);
        // pen or finger on a row number: a short tap opens the row menu
        if (e.pointerType === 'touch') touches.add(e.pointerId);
        if (onGutter(p.x) && (e.pointerType === 'touch' || e.pointerType === 'pen')) {
            canvas.setPointerCapture(e.pointerId);
            gutterTap = { id: e.pointerId, row: rowOfY(p.y), x: e.clientX, y: e.clientY, t: e.timeStamp };
            if (e.pointerType === 'touch') touchScroll = { id: e.pointerId, x: e.clientX, y: e.clientY };
            return;
        }
        if (e.pointerType === 'touch' && (!fingerWriting || touches.size > 1)) {
            // a finger scrolls; with finger writing on, a second finger turns the touch into a scroll
            if (fingerWriting) cancelFingerInk();
            canvas.setPointerCapture(e.pointerId);
            touchScroll = { id: e.pointerId, x: e.clientX, y: e.clientY };
            return;
        }
        if (!writerTypes().includes(e.pointerType)) return;
        e.preventDefault();
        canvas.setPointerCapture(e.pointerId);
        if (eraserMode) {
            erasing = { id: e.pointerId, touch: e.pointerType === 'touch', removed: eraseAt(p.x, p.y) };
            if (erasing.removed.length) redraw();
            return;
        }
        if (p.x < writeStartX(rowOfY(p.y)) || onGutter(p.x)) return;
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
        const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
        const list = events.length ? events : [e];
        if (erasing && e.pointerId === erasing.id) {
            let removed = false;
            for (const ev of list) {
                const p = pos(ev);
                const r = eraseAt(p.x, p.y);
                if (r.length) { erasing.removed.push(...r); removed = true; }
            }
            if (removed) redraw();
            return;
        }
        if (!current) return;
        for (const ev of list) {
            const p = pos(ev);
            const prev = current.points[current.points.length - 1];
            current.points.push(p);
            ctx.beginPath(); ctx.moveTo(prev.x, prev.y); ctx.lineTo(p.x, p.y); ctx.stroke();
        }
    });

    // The first finger of a two-finger scroll started a stroke or an eraser swipe: undo that
    function cancelFingerInk() {
        if (current && current.pointerType === 'touch') { current = null; redraw(); }
        if (erasing && erasing.touch) {
            strokes.push(...erasing.removed);
            erasing = null;
            redraw();
        }
    }

    function endPointer(e) {
        touches.delete(e.pointerId);
        if (gutterTap && e.pointerId === gutterTap.id) {
            const g = gutterTap;
            gutterTap = null;
            if (touchScroll && touchScroll.id === e.pointerId) touchScroll = null;
            const isTap = e.type === 'pointerup'
                && Math.hypot(e.clientX - g.x, e.clientY - g.y) <= TAP_SLOP
                && e.timeStamp - g.t <= TAP_MAX_MS;
            if (isTap) openMenu(g.row, e.clientX, e.clientY);
            return;
        }
        if (touchScroll && e.pointerId === touchScroll.id) { touchScroll = null; return; }
        if (erasing && e.pointerId === erasing.id) {
            const removed = erasing.removed;
            erasing = null;
            if (removed.length) {
                pushUndo({ type: 'erase', strokes: removed });
                scheduleRecognition();
            }
            return;
        }
        if (!current) return;
        if (current.points.length >= 2) {
            current.row = majorityRow(current.points);
            strokes.push(current);
            dirtyRows.add(current.row);
            addDirtyRegion(current);
            pushUndo({ type: 'add', stroke: current });
            let maxX = 0;
            for (const p of current.points) if (p.x > maxX) maxX = p.x;
            if (maxX + RIGHT_PADDING > canvasWidth()) contentWidth = maxX + RIGHT_PADDING;
        }
        current = null;
        fitRows();
        resize();
        scheduleRecognition();
    }
    canvas.addEventListener('pointerup', endPointer);
    canvas.addEventListener('pointercancel', endPointer);

    // ---- Recognition ----
    function scheduleRecognition() {
        clearTimeout(recognizeTimer);
        recognizeTimer = setTimeout(recognizeDirty, RECOGNIZE_DELAY_MS);
    }

    // Smaller request: fewer decimals, no repeated points
    function compact(s) {
        const pts = [];
        let prev = null;
        for (const p of s.points) {
            const q = { x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10, t: p.t, pressure: Math.round((p.pressure || 0) * 100) / 100 };
            if (prev && prev.x === q.x && prev.y === q.y) continue;
            pts.push(q);
            prev = q;
        }
        return { id: s.id, pointerType: s.pointerType, row: s.row, points: pts };
    }

    // Remembers where a stroke was added or erased, so corrections there are not carried over
    function addDirtyRegion(stroke) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const p of stroke.points) {
            if (p.x < x0) x0 = p.x;
            if (p.y < y0) y0 = p.y;
            if (p.x > x1) x1 = p.x;
            if (p.y > y1) y1 = p.y;
        }
        const pad = 4;   // strokes right next to a word count as touching it
        dirtyRegions.push({ row: stroke.row, x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad });
    }

    function recognizeDirty() {
        if (dirtyRows.size === 0) return;
        const sendRows = [...dirtyRows];
        dirtyRows.clear();
        const id = ++requestId;
        const sent = strokes.filter(s => sendRows.includes(s.row)).map(compact);
        const regions = dirtyRegions.filter(g => sendRows.includes(g.row));
        dirtyRegions = dirtyRegions.filter(g => !sendRows.includes(g.row));
        const msg = { type: 'recognize', id, strokes: sent, rows: sendRows, regions, layoutVersion };
        const bytes = JSON.stringify(sent).length;
        pending[id] = { sentAt: performance.now(), rows: sendRows, bytes, regions };
        vscode.postMessage(msg);
    }

    // Timings go to the "Handwritten C#" output panel, not the pad
    function logLine(text) {
        vscode.postMessage({ type: 'log', text });
    }

    // ---- Rows: indent, insert, delete ----
    function changeIndent(r, steps) {
        const level = (rowIndent[r] || 0) + steps;
        if (level < 0) return;
        clearUndo();
        const dx = steps * INDENT_WIDTH;
        let maxX = 0;
        for (const s of strokes) {
            if (s.row !== r) continue;
            for (const p of s.points) { p.x += dx; if (p.x > maxX) maxX = p.x; }
        }
        if (level === 0) delete rowIndent[r]; else rowIndent[r] = level;
        if (maxX + RIGHT_PADDING > canvasWidth()) contentWidth = maxX + RIGHT_PADDING;
        fitRows();
        resize();
        for (const rg of dirtyRegions) if (rg.row === r) { rg.x0 += dx; rg.x1 += dx; }
        // the words stay the same, so only the spaces in the editor change
        vscode.postMessage({ type: 'setIndent', row: r, level, dx });
    }

    // Moves every per-row value through fn(oldRow) -> newRow or null (row removed)
    function remapRows(fn) {
        clearUndo();
        for (let i = strokes.length - 1; i >= 0; i--) {
            const s = strokes[i];
            const nr = fn(s.row);
            if (nr === null) { strokes.splice(i, 1); continue; }
            const dy = (nr - s.row) * LINE_HEIGHT;
            for (const p of s.points) p.y += dy;
            s.row = nr;
        }
        const moved = {};
        for (const k of Object.keys(rowIndent)) {
            const nk = fn(+k);
            if (nk !== null) moved[nk] = rowIndent[k];
            delete rowIndent[k];
        }
        Object.assign(rowIndent, moved);
        const moveRegion = rg => {
            const nr = fn(rg.row);
            if (nr === null) return null;
            const dy = (nr - rg.row) * LINE_HEIGHT;
            return { row: nr, x0: rg.x0, x1: rg.x1, y0: rg.y0 + dy, y1: rg.y1 + dy };
        };
        dirtyRegions = dirtyRegions.map(moveRegion).filter(Boolean);
        for (const p of Object.values(pending)) p.regions = (p.regions || []).map(moveRegion).filter(Boolean);
        const d = [...dirtyRows].map(fn).filter(r => r !== null);
        dirtyRows.clear();
        d.forEach(r => dirtyRows.add(r));
        for (const p of Object.values(pending)) p.rows = p.rows.map(fn).filter(r => r !== null);
    }

    function insertRow(at) {
        layoutVersion++;
        remapRows(r => (r >= at ? r + 1 : r));
        rows++;
        fitRows();
        resize();
        vscode.postMessage({ type: 'insertLine', at, layoutVersion });
    }

    function deleteRow(at) {
        layoutVersion++;
        remapRows(r => (r === at ? null : r > at ? r - 1 : r));
        rows = Math.max(INITIAL_ROWS, rows - 1);
        fitRows();
        resize();
        vscode.postMessage({ type: 'deleteLine', row: at, layoutVersion });
    }

    // ---- Row menu ----
    function closeMenu() { menu.hidden = true; backdrop.hidden = true; }
    backdrop.addEventListener('pointerdown', closeMenu);

    function addButton(label, onClick, className, disabled) {
        const b = document.createElement('button');
        b.textContent = label;
        if (className) b.className = className;
        b.disabled = !!disabled;
        b.addEventListener('click', onClick);
        menu.appendChild(b);
    }

    function openMenu(r, x, y) {
        menu.textContent = '';
        const hasStrokes = strokes.some(s => s.row === r);
        addButton('Insert row above', () => { closeMenu(); insertRow(r); });
        addButton('Insert row below', () => { closeMenu(); insertRow(r + 1); });
        addButton('Add indentation', () => { closeMenu(); changeIndent(r, 1); });
        addButton('Remove indentation', () => { closeMenu(); changeIndent(r, -1); }, '', !rowIndent[r]);
        addButton('Delete row', () => {
            if (!hasStrokes) { closeMenu(); deleteRow(r); return; }
            menu.textContent = '';
            const note = document.createElement('div');
            note.className = 'note';
            note.textContent = `Delete row ${r + 1} and its handwriting?`;
            menu.appendChild(note);
            addButton('Delete', () => { closeMenu(); deleteRow(r); }, 'danger');
            addButton('Cancel', closeMenu);
        }, 'danger');
        menu.hidden = false;
        backdrop.hidden = false;
        const mw = menu.offsetWidth, mh = menu.offsetHeight;
        menu.style.left = Math.max(4, Math.min(x + 8, window.innerWidth - mw - 4)) + 'px';
        menu.style.top = Math.max(4, Math.min(y - 10, window.innerHeight - mh - 4)) + 'px';
    }

    // ---- Clear ----
    // Clear asks first, like Delete row, because it removes every row's handwriting and code
    function clearAll() {
        const used = new Set(strokes.map(s => s.row));
        for (const k of Object.keys(rowIndent)) used.add(+k);
        strokes.length = 0;
        clearUndo();
        dirtyRows.clear();
        dirtyRegions = [];
        for (const k of Object.keys(rowIndent)) delete rowIndent[k];
        contentWidth = 0;
        fitRows();
        resize();
        if (used.size) vscode.postMessage({ type: 'clear', rows: [...used] });
    }

    document.getElementById('clearBtn').addEventListener('click', e => {
        if (strokes.length === 0 && Object.keys(rowIndent).length === 0) return;   // nothing to clear
        menu.textContent = '';
        const note = document.createElement('div');
        note.className = 'note';
        note.textContent = 'Clear all handwriting and its code?';
        menu.appendChild(note);
        addButton('Clear all', () => { closeMenu(); clearAll(); }, 'danger');
        addButton('Cancel', closeMenu);
        menu.hidden = false;
        backdrop.hidden = false;
        const b = e.currentTarget.getBoundingClientRect();
        menu.style.left = Math.max(4, b.right - menu.offsetWidth) + 'px';
        menu.style.top = (b.bottom + 4) + 'px';
    });

    // ---- Messages from the extension ----
    window.addEventListener('message', e => {
        const msg = e.data;
        if (msg.type === 'recognized') {
            const p = pending[msg.id];
            if (!p) return;
            const total = performance.now() - p.sentAt;
            if (msg.layoutVersion !== layoutVersion) {
                // rows were inserted or deleted while recognizing: recognize those rows again
                delete pending[msg.id];
                p.rows.forEach(r => dirtyRows.add(r));
                dirtyRegions = dirtyRegions.concat(p.regions || []);
                scheduleRecognition();
                return;
            }
            p.done = true;   // the text is in; the editor write follows
            redraw();
            const text = msg.rows.map(r => `${r.row + 1}: ${r.text || '(empty)'}`).join(' | ');
            p.timing = `total ${total.toFixed(0)} ms (recognizer ${msg.serverMs} ms, tunnel ~${(total - msg.serverMs).toFixed(0)} ms, ${(p.bytes / 1024).toFixed(1)} kB)  ${text}`;
        } else if (msg.type === 'applied') {
            const p = pending[msg.id];
            if (!p) return;
            delete pending[msg.id];
            if (p.timing) logLine(`${p.timing}  [editor +${msg.editMs} ms]`);
        } else if (msg.type === 'error') {
            const p = pending[msg.id];
            delete pending[msg.id];
            if (p) {   // put the rows back so the next pause retries them
                p.rows.forEach(r => dirtyRows.add(r));
                dirtyRegions = dirtyRegions.concat(p.regions || []);
            }
            // the extension shows the error as a notification
        } else if (msg.type === 'settings') {
            applySettings(msg);
        } else if (msg.type === 'load') {
            loadSaved(msg.strokes, msg.indent);
        } else if (msg.type === 'remap') {
            // lines were added or removed in the editor: move the rows and their handwriting the same way
            layoutVersion = msg.layoutVersion;
            remapRows(r => (r < msg.a ? r : r < msg.b ? null : r + msg.delta));
            fitRows();
            resize();
        }
    });

    // ---- iPad: stop selection, the long-press menu and zooming (from the web app's capture.js) ----
    ['selectstart', 'contextmenu', 'dblclick'].forEach(type =>
        area.addEventListener(type, e => e.preventDefault())
    );
    document.addEventListener('selectstart', e => e.preventDefault());
    // pinch-zoom gestures that start in the pad
    ['gesturestart', 'gesturechange'].forEach(type => document.addEventListener(type, e => e.preventDefault()));
    // the second tap of a quick double tap on the writing area (rapid pen taps, such as dots) would zoom the page;
    // buttons are covered by touch-action: manipulation, so their taps are never cancelled
    let lastTouchEnd = 0;
    area.addEventListener('touchend', e => {
        const now = e.timeStamp;
        if (now - lastTouchEnd < 350) e.preventDefault();
        lastTouchEnd = now;
    }, { passive: false });

    // ---- Settings from the extension ----
    function applySettings(st) {
        if (st.recognitionDelay > 0) RECOGNIZE_DELAY_MS = st.recognitionDelay;
        if (st.inkWidth > 0) inkWidth = st.inkWidth;
        fingerWriting = !!st.fingerWriting;
        // the row height only changes while the pad is still empty (when it opens)
        if (st.lineHeight > 0 && st.lineHeight !== LINE_HEIGHT && strokes.length === 0) LINE_HEIGHT = st.lineHeight;
        resize();
    }

    // ---- Saved handwriting (the extension reads it from <file>.ink.json) ----
    function loadSaved(saved, indent) {
        strokes.length = 0;
        clearUndo();
        let maxX = 0, maxId = 0;
        for (const s of saved) {
            strokes.push(s);
            if (s.id > maxId) maxId = s.id;
            for (const p of s.points) if (p.x > maxX) maxX = p.x;
        }
        nextId = maxId + 1;
        for (const k of Object.keys(rowIndent)) delete rowIndent[k];
        Object.assign(rowIndent, indent);
        contentWidth = maxX + RIGHT_PADDING;
        fitRows();
        resize();
    }

    window.addEventListener('resize', resize);
    resize();
    vscode.postMessage({ type: 'ready', layout: { lineHeight: LINE_HEIGHT, topMargin: TOP_MARGIN, gutterWidth: GUTTER_WIDTH, indentWidth: INDENT_WIDTH } });
})();
