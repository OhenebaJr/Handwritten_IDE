// ---- Tunable constants (to be set during testing on the iPad) ----
const LINE_HEIGHT = 35;          // px per ruled row
const TOP_MARGIN = 10;           // px above the first row
const INITIAL_ROWS = 20;
const MIN_EMPTY_ROWS = 10;       // keep at least this many empty rows below the last used row
const ALLOWED_TYPES = ['pen'];   // stylus only for drawing
const ALLOW_FINGER_SCROLL = true;
const RECOGNIZE_DELAY_MS = 800;  // pause after the last pen-up before recognition runs
const GUTTER_WIDTH = 44;         // px reserved at the left for the row numbers; strokes starting here are ignored
const RIGHT_PADDING = 200;       // px of empty space kept to the right of the rightmost stroke
const TAP_SLOP = 10;             // px a pen/finger may move and still count as a tap on a row number
const TAP_MAX_MS = 500;          // longest press that still counts as a tap
const INDENT_WIDTH = 40;         // px of one indent step on the canvas (equals INDENT_SPACES spaces in the code)
const INDENT_SPACES = 4;         // spaces added to the recognized text per indent step
const ERASER_RADIUS = 10;        // px around the pen tip that counts as touching a stroke in eraser mode

const area = document.getElementById('area');
const canvas = document.getElementById('ink');
const gutter = document.getElementById('gutter');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');
const lastEl = document.getElementById('lastStroke');
const rowSummaryEl = document.getElementById('rowSummary');
const recognizeStatusEl = document.getElementById('recognizeStatus');
const eraserBtn = document.getElementById('eraserBtn');

const strokes = [];
let current = null;
let nextId = 1;
let rows = INITIAL_ROWS;
let touchScroll = null;
let contentWidth = 0;            // canvas width needed by the strokes (grows to the right, never shrinks)
let eraserMode = false;          // false = pen writes, true = pen erases whole strokes
let erasing = null;              // { id, changed } while the pen is down in eraser mode

// ---- Recognition state ----
const dirtyRows = new Set();     // rows with strokes not yet recognized
const recognizedRows = {};       // row index -> recognized text
const recognizedWords = {};      // row index -> words from the recognizer: [{ candidates, x, y, width, height }]
const rowOverride = {};          // row index -> text typed in the editor (without indentation); replaces the recognized text
let dirtyRegions = [];           // boxes { row, x0, y0, x1, y1 } of strokes added or erased since the last recognition
let inflightRegions = [];        // the same boxes for the recognition request that is running now
const rowIndent = {};            // row index -> indent steps (missing = 0)
let recognizeTimer = null;
let recognizeInFlight = false;
let generation = 0;              // bumped on Clear so late responses are ignored
let layoutVersion = 0;           // bumped when rows are inserted or deleted, so late responses are ignored
let gutterTap = null;            // { id, row, x, y, t } while a pointer is down on a row number

// ---- Layout ----
function canvasHeight() { return TOP_MARGIN + rows * LINE_HEIGHT; }
function canvasWidth() { return Math.max(area.clientWidth, contentWidth); }

// Makes sure there is RIGHT_PADDING of empty space right of x. Returns true if the canvas has to grow.
function growWidthFor(x) {
    if (x + RIGHT_PADDING <= canvasWidth()) return false;
    contentWidth = x + RIGHT_PADDING;
    return true;
}

function resizeCanvas() {
    const dpr = window.devicePixelRatio || 1;
    const w = canvasWidth();
    const h = canvasHeight();
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    buildGutter();
    redraw();
}

// Left edge of the writing zone of a row. Strokes starting left of it are ignored.
// Indented rows start further right.
function writeStartX(row) { return GUTTER_WIDTH + (rowIndent[row] || 0) * INDENT_WIDTH; }

// Row number squares: one cell per row, the gutter's right border is the vertical line.
function buildGutter() {
    gutter.style.height = canvasHeight() + 'px';
    gutter.style.paddingTop = TOP_MARGIN + 'px';
    gutter.style.width = GUTTER_WIDTH + 'px';
    gutter.style.marginRight = -GUTTER_WIDTH + 'px';
    gutter.textContent = '';
    for (let r = 0; r < rows; r++) {
        const cell = document.createElement('div');
        cell.className = 'gutter-cell';
        cell.dataset.row = r;
        cell.style.height = LINE_HEIGHT + 'px';
        cell.textContent = String(r + 1);
        gutter.appendChild(cell);
    }
}

function rowOfY(y) {
    const r = Math.floor((y - TOP_MARGIN) / LINE_HEIGHT);
    return Math.max(0, Math.min(rows - 1, r));
}

// Row where most of the stroke's points fall (ties go to the upper row)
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
// Canvas colours come from the CSS theme variables
function themeColor(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }

function drawRules() {
    const w = canvasWidth();
    ctx.lineWidth = 1;
    ctx.strokeStyle = themeColor('--line');
    for (let r = 0; r < rows; r++) {
        const y = TOP_MARGIN + (r + 1) * LINE_HEIGHT;
        ctx.beginPath();
        ctx.moveTo(GUTTER_WIDTH, y);
        ctx.lineTo(w, y);
        ctx.stroke();
    }

    // Dashed "start writing here" line on indented rows (the gutter line is solid)
    ctx.strokeStyle = themeColor('--guide');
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
}

function drawStroke(points) {
    if (points.length === 0) return;
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
    if (points.length === 1) ctx.lineTo(points[0].x + 0.01, points[0].y);
    ctx.stroke();
}

function setInkStyle() {
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = themeColor('--ink');
}

function redraw() {
    ctx.clearRect(0, 0, canvasWidth(), canvasHeight());
    drawRules();
    setInkStyle();
    for (const s of strokes) drawStroke(s.points);
}

// ---- Data ----
function toPoint(e) {
    const rect = canvas.getBoundingClientRect(); // accounts for scrolling
    return {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        t: Math.round(e.timeStamp),
        pressure: e.pressure
    };
}

function updateSummary() {
    const counts = {};
    for (const s of strokes) counts[s.row] = (counts[s.row] || 0) + 1;
    const lines = Object.keys(counts)
        .map(Number).sort((a, b) => a - b)
        .map(r => `Row ${r + 1}: ${counts[r]} stroke(s)`);
    rowSummaryEl.textContent = lines.length ? lines.join('\n') : '(none yet)';
    statusEl.textContent = `Strokes: ${strokes.length} | Rows: ${rows}`;
}

// ---- Recognition ----
function scheduleRecognition() {
    clearTimeout(recognizeTimer);
    recognizeTimer = setTimeout(runRecognition, RECOGNIZE_DELAY_MS);
}

// Text shown for a row: what was typed in the editor if anything, otherwise what was recognized
function effectiveText(r) {
    return (rowOverride[r] !== undefined ? rowOverride[r] : recognizedRows[r]) || '';
}

// opts.keepLines: rows (0-based) the editor must not rewrite because the user is typing in them
function renderRecognized(opts) {
    const keys = new Set([...Object.keys(recognizedRows), ...Object.keys(rowOverride)].map(Number));
    const withText = [...keys].filter(r => effectiveText(r));
    const last = withText.length ? Math.max(...withText) : -1;
    const lines = [];
    for (let r = 0; r <= last; r++) {
        const text = effectiveText(r);
        // The recognizer only returns the words; the row's indentation is added as spaces
        lines.push(text ? ' '.repeat((rowIndent[r] || 0) * INDENT_SPACES) + text : '');
    }
    const before = editorApi.getCode();
    editorApi.setLines(lines, opts);
    if (lines.join('\n') !== before && window.viewApi) viewApi.markCodeUpdated();
    if (window.debugApi) debugApi.refresh();
    if (window.uncertainApi) uncertainApi.refresh();
}

async function runRecognition() {
    if (recognizeInFlight) { scheduleRecognition(); return; }
    if (dirtyRows.size === 0) return;

    const rowsToSend = [...dirtyRows];
    dirtyRows.clear();
    inflightRegions = dirtyRegions;        // strokes changed since the last request
    dirtyRegions = [];
    const myGeneration = generation;
    const myLayout = layoutVersion;
    recognizeInFlight = true;
    recognizeStatusEl.textContent = '(recognizing...)';
    const requestStarted = performance.now();

    try {
        const payload = { strokes: strokes.filter(s => rowsToSend.includes(s.row)) };
        let results = [];
        if (payload.strokes.length > 0) {   // all strokes of these rows erased: nothing to recognize
            const res = await fetch('/api/recognize', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            results = await res.json();
        }

        if (myGeneration !== generation) return;   // Clear was pressed meanwhile
        if (myLayout !== layoutVersion) {          // rows were inserted/deleted meanwhile: row numbers are outdated
            dirtyRegions = inflightRegions.concat(dirtyRegions);   // they were shifted together with the rows
            inflightRegions = [];
            markAllRowsDirty();
            return;
        }
        const strokeCounts = {};
        for (const r of rowsToSend) strokeCounts[r + 1] = payload.strokes.filter(s => s.row === r).length;
        // Rebuild each row's text without the spaces C# does not use (spacing.js)
        for (const rr of results) {
            rr.recognizerText = rr.text;
            rr.text = spacing.join(rr.words.map(w => w.candidates[0] || ''));
        }
        evalLog.recognition(rowsToSend, Math.round(performance.now() - requestStarted), results, strokeCounts);
        const oldWords = {};
        for (const r of rowsToSend) { oldWords[r] = recognizedWords[r]; recognizedRows[r] = ''; delete recognizedWords[r]; }
        for (const rr of results) { recognizedRows[rr.row] = rr.text; recognizedWords[rr.row] = rr.words; }
        // Words the user already checked stay checked, unless strokes were added or erased on top of them
        for (const r of rowsToSend) {
            if (!recognizedWords[r]) continue;
            carryOverCorrections(oldWords[r], recognizedWords[r], inflightRegions);
            recognizedRows[r] = rowTextFromWords(r);
        }
        // New strokes on a row replace what was typed in the editor for that row
        for (const rg of inflightRegions) delete rowOverride[rg.row];
        inflightRegions = [];
        renderRecognized();
        recognizeStatusEl.textContent = '';
    } catch (err) {
        // Put the rows back so the next pause retries them
        if (myGeneration === generation) {
            evalLog.event('recognition-failed', { rows: rowsToSend.map(r => r + 1), error: err.message });
            dirtyRegions = inflightRegions.concat(dirtyRegions);
            inflightRegions = [];
            if (myLayout !== layoutVersion) markAllRowsDirty();
            else rowsToSend.forEach(r => dirtyRows.add(r));
            recognizeStatusEl.textContent = `(recognition failed: ${err.message})`;
        }
    } finally {
        recognizeInFlight = false;
        if (dirtyRows.size > 0 && myGeneration === generation) scheduleRecognition();
    }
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

// Removes every stored stroke touched by the eraser at (x, y).
// The row of each removed stroke is marked as changed so it is recognized again.
function eraseAt(x, y) {
    let removed = false;
    for (let i = strokes.length - 1; i >= 0; i--) {
        if (strokeTouched(strokes[i], x, y)) {
            dirtyRows.add(strokes[i].row);
            addDirtyRegion(strokes[i]);
            evalLog.event('erase', { row: strokes[i].row + 1 });
            strokes.splice(i, 1);
            removed = true;
        }
    }
    return removed;
}

function setEraserMode(on) {
    eraserMode = on;
    eraserBtn.textContent = on ? 'Eraser: on' : 'Eraser: off';
    eraserBtn.classList.toggle('active', on);
    eraserBtn.setAttribute('aria-pressed', String(on));
}

// ---- Pointer handling ----
canvas.addEventListener('pointerdown', e => {
    // Pen or finger down on a row number: remember it, a short tap opens the row menu.
    // A finger drag on the numbers still scrolls the area.
    const g = toPoint(e);
    if (g.x - area.scrollLeft < GUTTER_WIDTH && (e.pointerType === 'touch' || ALLOWED_TYPES.includes(e.pointerType))) {
        e.preventDefault();
        canvas.setPointerCapture(e.pointerId);
        gutterTap = { id: e.pointerId, row: rowOfY(g.y), x: e.clientX, y: e.clientY, t: e.timeStamp };
        if (e.pointerType === 'touch' && ALLOW_FINGER_SCROLL) {
            touchScroll = { id: e.pointerId, lastX: e.clientX, lastY: e.clientY };
        }
        return;
    }
    if (e.pointerType === 'touch' && ALLOW_FINGER_SCROLL) {
        canvas.setPointerCapture(e.pointerId);
        touchScroll = { id: e.pointerId, lastX: e.clientX, lastY: e.clientY };
        return;
    }
    if (!ALLOWED_TYPES.includes(e.pointerType)) return;
    e.preventDefault();
    const start = toPoint(e);
    // Ignore strokes that start in the gutter. The gutter stays fixed on screen when the area is
    // scrolled sideways, so it is checked in screen position as well as in canvas position.
    // The eraser may start anywhere right of the gutter; pen strokes must start right of the row's start line.
    if (start.x - area.scrollLeft < GUTTER_WIDTH) return;
    if (!eraserMode && start.x < writeStartX(rowOfY(start.y))) return;
    canvas.setPointerCapture(e.pointerId);
    if (eraserMode) {
        const p = start;
        erasing = { id: e.pointerId, changed: false };
        if (eraseAt(p.x, p.y)) { erasing.changed = true; redraw(); }
        return;
    }
    setInkStyle();
    current = { id: nextId++, pointerType: e.pointerType, row: null, points: [start] };
});

canvas.addEventListener('pointermove', e => {
    if (touchScroll && e.pointerId === touchScroll.id) {
        area.scrollLeft -= (e.clientX - touchScroll.lastX);
        area.scrollTop -= (e.clientY - touchScroll.lastY);
        touchScroll.lastX = e.clientX;
        touchScroll.lastY = e.clientY;
        return;
    }
    if (erasing && e.pointerId === erasing.id) {
        const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
        let removed = false;
        for (const ev of (evs.length ? evs : [e])) {
            const p = toPoint(ev);
            if (eraseAt(p.x, p.y)) removed = true;
        }
        if (removed) { erasing.changed = true; redraw(); }
        return;
    }
    if (!current) return;
    const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    const list = events.length ? events : [e];
    for (const ev of list) {
        const p = toPoint(ev);
        const prev = current.points[current.points.length - 1];
        current.points.push(p);
        ctx.beginPath();
        ctx.moveTo(prev.x, prev.y);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
    }
});

function endPointer(e) {
    if (gutterTap && e.pointerId === gutterTap.id) {
        const g = gutterTap;
        gutterTap = null;
        if (touchScroll && touchScroll.id === e.pointerId) touchScroll = null;
        const isTap = e.type === 'pointerup'
            && Math.hypot(e.clientX - g.x, e.clientY - g.y) <= TAP_SLOP
            && e.timeStamp - g.t <= TAP_MAX_MS;
        if (isTap && window.rowMenu) rowMenu.open(g.row);
        return;
    }
    if (touchScroll && e.pointerId === touchScroll.id) { touchScroll = null; return; }
    if (erasing && e.pointerId === erasing.id) {
        const changed = erasing.changed;
        erasing = null;
        if (changed) {
            updateSummary();
            scheduleRecognition();
        }
        return;
    }
    if (!current) return;
    current.row = majorityRow(current.points);
    strokes.push(current);
    evalLog.event('stroke', {
        row: current.row + 1,
        points: current.points.length,
        durationMs: Math.round(current.points[current.points.length - 1].t - current.points[0].t)
    });
    lastEl.textContent = JSON.stringify(current, null, 1);

    // Grow the writing area so there are always empty rows below the last used one
    // and empty space to the right of the rightmost stroke
    let needResize = false;
    if (current.row + 1 + MIN_EMPTY_ROWS > rows) {
        rows = current.row + 1 + MIN_EMPTY_ROWS;
        needResize = true;
    }
    let maxX = 0;
    for (const p of current.points) if (p.x > maxX) maxX = p.x;
    if (growWidthFor(maxX)) needResize = true;
    if (needResize) resizeCanvas();
    dirtyRows.add(current.row);
    addDirtyRegion(current);
    scheduleRecognition();
    current = null;
    updateSummary();
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);

// ---- Prevent selection and context menu ----
['selectstart', 'contextmenu', 'dblclick'].forEach(type =>
    area.addEventListener(type, e => e.preventDefault())
);

document.addEventListener('selectstart', e => {
    const el = e.target.nodeType === 1 ? e.target : e.target.parentElement;
    if (!el || !el.closest('pre, #editor, input')) e.preventDefault();
});

// Block iOS zoom gestures on the writing area
document.addEventListener('gesturestart', e => e.preventDefault());

let lastTouchEnd = 0;
area.addEventListener('touchend', e => {
    const now = e.timeStamp;
    if (now - lastTouchEnd < 350) e.preventDefault();  // second tap of a double-tap
    lastTouchEnd = now;
}, { passive: false });

// ---- Buttons ----
// ---- Row operations (used by the row menu in rowmenu.js) ----
function markAllRowsDirty() {
    for (const s of strokes) dirtyRows.add(s.row);
    if (dirtyRows.size > 0) scheduleRecognition();
}

// Moves the strokes' row numbers in the recognized text and in the pending list.
// fn(oldRow) returns the new row number, or null if the row is gone.
function remapRows(fn) {
    const moved = {};
    for (const k of Object.keys(recognizedRows)) {
        const nk = fn(Number(k));
        if (nk !== null) moved[nk] = recognizedRows[k];
        delete recognizedRows[k];
    }
    Object.assign(recognizedRows, moved);
    const movedWords = {};
    for (const k of Object.keys(recognizedWords)) {
        const nk = fn(Number(k));
        if (nk !== null) {
            const dy = (nk - Number(k)) * LINE_HEIGHT;   // the strokes of the row moved by the same amount
            for (const w of recognizedWords[k]) w.y += dy;
            movedWords[nk] = recognizedWords[k];
        }
        delete recognizedWords[k];
    }
    Object.assign(recognizedWords, movedWords);
    evalLog.remapRows(fn);
    const movedOverride = {};
    for (const k of Object.keys(rowOverride)) {
        const nk = fn(Number(k));
        if (nk !== null) movedOverride[nk] = rowOverride[k];
        delete rowOverride[k];
    }
    Object.assign(rowOverride, movedOverride);
    const movedIndent = {};
    for (const k of Object.keys(rowIndent)) {
        const nk = fn(Number(k));
        if (nk !== null) movedIndent[nk] = rowIndent[k];
        delete rowIndent[k];
    }
    Object.assign(rowIndent, movedIndent);
    const pending = [...dirtyRows];
    dirtyRows.clear();
    for (const r of pending) {
        const nr = fn(r);
        if (nr !== null) dirtyRows.add(nr);
    }
}

// Keeps the empty rows below the last used row and rebuilds everything that shows rows.
function rowsChanged() {
    layoutVersion++;
    let last = -1;
    for (const s of strokes) if (s.row > last) last = s.row;
    rows = Math.max(rows, INITIAL_ROWS, last + 1 + MIN_EMPTY_ROWS);
    resizeCanvas();
    renderRecognized();
    updateSummary();
}

// New empty row at index `at`. Rows from `at` downwards move one row down; their strokes
// and recognized text move with them, so they do not need to be recognized again.
function insertRow(at) {
    evalLog.event('row-op', { op: 'insert', row: at + 1 });
    for (const rg of allRegions()) {
        if (rg.row >= at) { rg.row += 1; rg.y0 += LINE_HEIGHT; rg.y1 += LINE_HEIGHT; }
    }
    for (const s of strokes) {
        if (s.row >= at) {
            s.row += 1;
            for (const p of s.points) p.y += LINE_HEIGHT;
        }
    }
    remapRows(r => (r >= at ? r + 1 : r));
    rows += 1;
    rowsChanged();
}

// Removes row r with its strokes. Rows below move one row up.
function deleteRow(r) {
    evalLog.event('row-op', { op: 'delete', row: r + 1 });
    dirtyRegions = dirtyRegions.filter(rg => rg.row !== r);
    inflightRegions = inflightRegions.filter(rg => rg.row !== r);
    for (const rg of allRegions()) {
        if (rg.row > r) { rg.row -= 1; rg.y0 -= LINE_HEIGHT; rg.y1 -= LINE_HEIGHT; }
    }
    for (let i = strokes.length - 1; i >= 0; i--) {
        if (strokes[i].row === r) strokes.splice(i, 1);
    }
    for (const s of strokes) {
        if (s.row > r) {
            s.row -= 1;
            for (const p of s.points) p.y -= LINE_HEIGHT;
        }
    }
    remapRows(k => (k === r ? null : (k > r ? k - 1 : k)));
    rows = Math.max(INITIAL_ROWS, rows - 1);
    rowsChanged();
}

// Moves the handwriting of row r by `steps` indent steps (negative = left) and updates the row's indent.
// Only this row is changed. The recognized words stay the same, so nothing is recognized again;
// the spaces are added when the code is shown in the editor.
function changeIndent(r, steps) {
    if (shiftRowIndent(r, steps)) renderRecognized();
}

// The part of changeIndent that moves the row; the caller shows the result.
function shiftRowIndent(r, steps) {
    if (!steps) return false;
    const level = (rowIndent[r] || 0) + steps;
    if (level < 0) return false;
    const dx = steps * INDENT_WIDTH;
    evalLog.event('row-op', { op: 'indent', row: r + 1, steps, level });
    for (const rg of allRegions()) {
        if (rg.row === r) { rg.x0 += dx; rg.x1 += dx; }
    }
    let maxX = 0;
    for (const s of strokes) {
        if (s.row !== r) continue;
        for (const p of s.points) {
            p.x += dx;
            if (p.x > maxX) maxX = p.x;
        }
    }
    for (const w of recognizedWords[r] || []) w.x += dx;
    if (level === 0) delete rowIndent[r]; else rowIndent[r] = level;
    growWidthFor(maxX);
    resizeCanvas();
    return true;
}

// ---- Keeping corrections when a row is recognized again ----
function allRegions() { return dirtyRegions.concat(inflightRegions); }

// Remembers where a stroke was added or erased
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

function boxIntersectsRegion(w, rg) {
    return w.x < rg.x1 && w.x + w.width > rg.x0 && w.y < rg.y1 && w.y + w.height > rg.y0;
}

// Intersection over union of two word boxes
function boxOverlap(a, b) {
    const ix = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
    const iy = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
    const inter = ix * iy;
    const union = a.width * a.height + b.width * b.height - inter;
    return union > 0 ? inter / union : 0;
}

// A word the user chose from the list or kept as written stays that way if the new recognition has a
// word at the same place, unless strokes were added or erased on top of it (then it was probably rewritten).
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

// ---- Typing in the editor ----
// The editor tells us which lines the user changed (editor.js). Line n is row n - 1.
// The typed text replaces the recognized text of the row and the row counts as confirmed.
// Spaces at the start of the line become the row's indentation (4 spaces = 1 step) and move the handwriting too.
const typedRows = new Set();
let typedTimer = null;

function typedEdit(row, lineText) {
    const spaces = /^ */.exec(lineText)[0].length;
    evalLog.typedChange(row, effectiveText(row), lineText.slice(spaces));
    rowOverride[row] = lineText.slice(spaces);
    shiftRowIndent(row, Math.floor(spaces / INDENT_SPACES) - (rowIndent[row] || 0));
    typedRows.add(row);
    clearTimeout(typedTimer);
    // Wait for a short pause, so the code is not checked after every key press
    typedTimer = setTimeout(() => {
        const keep = [...typedRows];
        typedRows.clear();
        renderRecognized({ keepLines: keep });
    }, 300);
}

editorApi.setEditHandler(edits => edits.forEach(e => typedEdit(e.row, e.text)));

// Corrections made from the alternatives list (correction.js). A corrected or kept word is marked
// "checked": it is no longer highlighted as uncertain. original keeps the recognizer's first reading.
function rowTextFromWords(row) {
    return spacing.join((recognizedWords[row] || []).map(w => w.candidates[0] || ''));
}

window.correctionApi = {
    // Use the k-th candidate of the word instead of the best one
    choose(row, index, k) {
        const w = (recognizedWords[row] || [])[index];
        if (!w || !w.candidates[k]) return;
        if (w.original === undefined) w.original = w.candidates[0];
        const previous = w.candidates[0];
        const [chosen] = w.candidates.splice(k, 1);
        w.candidates.unshift(chosen);
        w.checked = true;
        w.method = 'candidate';
        evalLog.correction({ row, index, method: 'candidate', original: previous, result: chosen, candidateRank: k });
        recognizedRows[row] = rowTextFromWords(row);
        renderRecognized();
    },
    // The recognizer's reading is what was written; stop flagging it
    keep(row, index) {
        const w = (recognizedWords[row] || [])[index];
        if (!w) return;
        if (w.original === undefined) w.original = w.candidates[0];
        w.checked = true;
        w.method = 'kept';
        evalLog.correction({ row, index, method: 'kept', original: w.candidates[0], result: w.candidates[0] });
        renderRecognized();
    }
};

// Read access for debugwords.js. The objects are changed in place and never replaced,
// so these references stay valid.
window.recognitionData = {
    rows: recognizedRows, words: recognizedWords, indent: rowIndent, override: rowOverride,
    strokesPerRow() {
        const counts = {};
        for (const s of strokes) counts[s.row] = (counts[s.row] || 0) + 1;
        return counts;
    }
};

window.rowApi = {
    insertRow,
    deleteRow,
    indentRow: r => changeIndent(r, 1),
    unindentRow: r => changeIndent(r, -1),
    getIndent: r => rowIndent[r] || 0,
    rowHasStrokes: r => strokes.some(s => s.row === r)
};

// ---- Project state (used by storage.js to save and open project files) ----
// Waits for recognition that is still pending, so the saved text matches the saved strokes.
// Gives up after a few seconds; rows still pending are listed in the file and recognized after opening.
async function finishRecognition() {
    const deadline = performance.now() + 5000;
    while ((recognizeInFlight || dirtyRows.size > 0) && performance.now() < deadline) {
        if (recognizeInFlight) { await new Promise(done => setTimeout(done, 100)); continue; }
        clearTimeout(recognizeTimer);
        await runRecognition();
        if (dirtyRows.size > 0) break;     // recognition failed or new strokes arrived
    }
}

function getProjectState() {
    return {
        layout: { lineHeight: LINE_HEIGHT, topMargin: TOP_MARGIN, gutterWidth: GUTTER_WIDTH, indentWidth: INDENT_WIDTH },
        rows,
        strokes,
        indent: rowIndent,
        recognizedRows,
        recognizedWords,
        typedRows: rowOverride,
        pendingRows: [...dirtyRows]
    };
}

// Replaces the whole workspace with a saved state (already checked by storage.js)
function setProjectState(state) {
    clearAll();                                         // empties everything and starts a new test log

    const saved = state.layout;
    const indent = state.indent || {};
    // If the layout constants were tuned after saving, move everything so it stays on its row
    const dx = row => GUTTER_WIDTH - saved.gutterWidth + (indent[row] || 0) * (INDENT_WIDTH - saved.indentWidth);
    const dy = row => TOP_MARGIN - saved.topMargin + row * (LINE_HEIGHT - saved.lineHeight);

    let lastRow = -1, maxX = 0, maxId = 0;
    for (const s of state.strokes) {
        for (const p of s.points) {
            p.x += dx(s.row);
            p.y += dy(s.row);
            if (p.x > maxX) maxX = p.x;
        }
        if (s.row > lastRow) lastRow = s.row;
        if (s.id > maxId) maxId = s.id;
        strokes.push(s);
    }
    for (const [row, words] of Object.entries(state.recognizedWords || {})) {
        for (const w of words) { w.x += dx(row); w.y += dy(row); }
    }
    Object.assign(rowIndent, indent);
    Object.assign(recognizedRows, state.recognizedRows);
    Object.assign(recognizedWords, state.recognizedWords);
    // Files saved before spacing.js hold the spaced text; rebuild it so it matches the word positions
    for (const row of Object.keys(recognizedWords)) recognizedRows[row] = rowTextFromWords(row);
    Object.assign(rowOverride, state.typedRows);
    clearTimeout(typedTimer);
    typedRows.clear();

    nextId = maxId + 1;
    rows = Math.max(INITIAL_ROWS, state.rows || 0, lastRow + 1 + MIN_EMPTY_ROWS);
    contentWidth = strokes.length ? maxX + RIGHT_PADDING : 0;

    // The loaded text is the starting point of the new log
    const loaded = {};
    for (const k of new Set([...Object.keys(recognizedRows), ...Object.keys(rowOverride)])) loaded[k] = effectiveText(k);
    evalLog.reset('project-opened');
    evalLog.loadedRows(loaded);

    resizeCanvas();
    renderRecognized();
    updateSummary();

    for (const r of state.pendingRows || []) dirtyRows.add(r);
    if (dirtyRows.size > 0) scheduleRecognition();
}

window.projectApi = {
    finishRecognition,
    getState: getProjectState,
    setState: setProjectState,
    hasWork: () => strokes.length > 0 || Object.keys(rowOverride).length > 0
};

function clearAll() {
    for (const k of Object.keys(rowIndent)) delete rowIndent[k]; // before resizeCanvas, which draws the indent lines
    strokes.length = 0;
    current = null;
    erasing = null;
    rows = INITIAL_ROWS;
    contentWidth = 0;
    area.scrollTop = 0;
    area.scrollLeft = 0;
    resizeCanvas();
    lastEl.textContent = '(none yet)';
    generation++;
    clearTimeout(recognizeTimer);
    dirtyRows.clear();
    for (const k of Object.keys(recognizedRows)) delete recognizedRows[k];
    for (const k of Object.keys(recognizedWords)) delete recognizedWords[k];
    for (const k of Object.keys(rowOverride)) delete rowOverride[k];
    evalLog.reset('clear');
    dirtyRegions = [];
    inflightRegions = [];
    renderRecognized();
    if (window.viewApi) viewApi.clearCodeMarker();
    recognizeStatusEl.textContent = '';
    updateSummary();
}

// The Clear button asks first when there is something to lose
const clearDialog = document.getElementById('clearDialog');
document.getElementById('clearBtn').addEventListener('click', () => {
    if (!window.projectApi.hasWork() && Object.keys(rowIndent).length === 0) { clearAll(); return; }
    clearDialog.returnValue = '';
    clearDialog.showModal();
});
clearDialog.addEventListener('close', () => { if (clearDialog.returnValue === 'clear') clearAll(); });

document.getElementById('exportBtn').addEventListener('click', () => {
    const data = { lineHeight: LINE_HEIGHT, topMargin: TOP_MARGIN, rows, strokes };
    const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'strokes.json';
    a.click();
    URL.revokeObjectURL(a.href);
});

eraserBtn.addEventListener('click', () => setEraserMode(!eraserMode));

// The writing area has no size while it is hidden, so the canvas is rebuilt when it is shown again
window.addEventListener('viewchange', e => { if (e.detail.view === 'write') resizeCanvas(); });

window.addEventListener('resize', resizeCanvas);
window.addEventListener('themechange', redraw);
resizeCanvas();
updateSummary();