// Pure helpers for the debug view (no DOM): where each recognized word sits in the editor text,
// which Roslyn diagnostics touch it, and which names in it are unknown to C#.
// These are the two candidate "uncertain word" signals being measured in phase 1b.
// Works in the browser (window.wordAnalysis) and in Node (module.exports) so it can be tested alone.
(function (root) {
    const spacing = typeof require === 'function' && typeof module !== 'undefined' ? require('./spacing.js') : root.spacing;

    // ---- Vocabulary signal ----
    const KEYWORDS = new Set((
        'abstract as base bool break byte case catch char checked class const continue decimal default delegate do double ' +
        'else enum event explicit extern false finally fixed float for foreach goto if implicit in int interface internal ' +
        'is lock long namespace new null object operator out override params private protected public readonly ref return ' +
        'sbyte sealed short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked ' +
        'unsafe ushort using virtual void volatile while ' +
        'var async await dynamic get set value init record yield nameof when where partial add remove global'
    ).split(' '));

    // Names from the .NET libraries that handwritten console programs commonly use. Extend as needed.
    const KNOWN_NAMES = new Set((
        'System Collections Generic Linq Text IO Threading Tasks ' +
        'Console Math String Convert List Dictionary HashSet Queue Stack Array Random DateTime Environment ' +
        'Program Main args Task StringBuilder Exception Object Int32 Double Boolean Char ' +
        'Write WriteLine ReadLine Read ReadKey Clear Add Remove Contains Count Length Sort Reverse ToString Parse TryParse ' +
        'Max Min Abs Sqrt Pow Floor Ceiling Round Join Split Substring ToUpper ToLower Trim Replace IndexOf Equals ' +
        'Insert Append Format Now Next'
    ).split(' '));

    const TYPE_KEYWORDS = new Set(
        'int double string bool char long float decimal object var short byte uint ulong sbyte ushort'.split(' '));

    // Splits one line into tokens, skipping string/char literals and // comments.
    // Token: { kind: 'id' | 'num' | 'sym', text, start }   (start is a 0-based index into the line)
    function tokenize(line) {
        const tokens = [];
        let i = 0;
        while (i < line.length) {
            const c = line[i];
            if (/\s/.test(c)) { i++; continue; }
            if (c === '/' && line[i + 1] === '/') break;
            if (c === '"' || c === "'") {
                let j = i + 1;
                while (j < line.length && line[j] !== c) j += line[j] === '\\' ? 2 : 1;
                i = j + 1;
                continue;
            }
            let m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(line.slice(i));
            if (m) { tokens.push({ kind: 'id', text: m[0], start: i }); i += m[0].length; continue; }
            m = /^\d+(\.\d+)?/.exec(line.slice(i));
            if (m) { tokens.push({ kind: 'num', text: m[0], start: i }); i += m[0].length; continue; }
            tokens.push({ kind: 'sym', text: c, start: i });
            i++;
        }
        return tokens;
    }

    // Is the identifier at tokens[k] the name in a declaration (int x, int[] x, List<T> x)?
    function isDeclaration(tokens, k) {
        const p1 = tokens[k - 1], p2 = tokens[k - 2];
        if (!p1) return false;
        if (p1.kind === 'id' && TYPE_KEYWORDS.has(p1.text)) return true;
        if (p1.text === ']' && p2 && p2.text === '[') return true;
        if (p1.text === '>') {                       // generic type such as List<string> names
            for (let j = k - 2; j >= 1; j--) {
                if (tokens[j].text === '<') return tokens[j - 1].kind === 'id';
            }
        }
        return false;
    }

    // ---- Code text and word positions (must match renderRecognized in capture.js) ----
    // data = { rows: {r: text}, words: {r: [{candidates, ...}]}, indent: {r: steps} }
    function buildCode(data, indentSpaces) {
        // A row the user typed in the editor (data.override) uses that text and has no recognizer words
        const typed = r => !!data.override && data.override[r] !== undefined;
        const textOf = r => (typed(r) ? data.override[r] : data.rows[r]) || '';
        const keys = new Set([...Object.keys(data.rows), ...Object.keys(data.override || {})].map(Number));
        const rowsWithText = [...keys].filter(r => textOf(r));
        const last = rowsWithText.length ? Math.max(...rowsWithText) : -1;
        const lines = [];
        const ranges = {};                           // row -> [{ start, end }]  1-based columns, end exclusive
        for (let r = 0; r <= last; r++) {
            const words = typed(r) ? [] : (data.words[r] || []);
            const text = textOf(r);
            const pad = text ? (data.indent[r] || 0) * indentSpaces : 0;
            lines.push(text ? ' '.repeat(pad) + text : '');
            let col = pad + 1;
            const best = words.map(w => w.candidates && w.candidates[0] || '');
            const seps = spacing.separators(best);   // same joining as the row text
            ranges[r] = best.map((word, i) => {
                col += seps[i].length;
                const range = { start: col, end: col + word.length };
                col = range.end;
                return range;
            });
        }
        return { lines, ranges };
    }

    // Diagnostics touching a column range [start, end) of a 1-based line number.
    function diagnosticsFor(diagnostics, line, start, end) {
        return diagnostics.filter(d => {
            if (line < d.startLine || line > d.endLine) return false;
            const from = line === d.startLine ? d.startColumn : 1;
            const to = line === d.endLine ? d.endColumn : Infinity;
            if (d.startLine === d.endLine && from === to) return from >= start && from <= end;  // empty range, e.g. "; expected"
            return from < end && to > start;
        });
    }

    // Returns { code, rows: { r: [ { range, roslyn: [diag], unknownNames: [string] } ] } }
    function analyse(data, diagnostics, indentSpaces) {
        const { lines, ranges } = buildCode(data, indentSpaces);
        const tokensByLine = lines.map(tokenize);

        const declared = new Set();
        tokensByLine.forEach(tokens => tokens.forEach((t, k) => {
            if (t.kind === 'id' && isDeclaration(tokens, k)) declared.add(t.text);
        }));
        const known = name => KEYWORDS.has(name) || KNOWN_NAMES.has(name) || declared.has(name);

        const rows = {};
        Object.keys(ranges).forEach(key => {
            const r = Number(key);
            rows[r] = ranges[r].map(rg => ({
                range: rg,                           // { start, end } 1-based columns, end exclusive
                roslyn: diagnosticsFor(diagnostics || [], r + 1, rg.start, rg.end),
                unknownNames: []
            }));
            for (const t of tokensByLine[r] || []) {
                if (t.kind !== 'id' || known(t.text)) continue;
                const col = t.start + 1;
                const w = ranges[r].findIndex(rg => col >= rg.start && col < rg.end);
                if (w >= 0) rows[r][w].unknownNames.push(t.text);
            }
        });
        return { code: lines.join('\n'), rows };
    }

    const api = { analyse, buildCode, diagnosticsFor, tokenize, KEYWORDS, KNOWN_NAMES };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.wordAnalysis = api;
})(typeof window !== 'undefined' ? window : globalThis);