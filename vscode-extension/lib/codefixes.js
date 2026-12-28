// Correction rules for common recognition mistakes in C#, found in the test log of 27 Dec 2026.
// Like spacing.js, these only look at the recognized words of one row, never at typed text.
// A fixed word keeps the recognizer's reading as an alternative (and in w.original), so the user can
// tap it and go back. Words the user already chose or kept (w.checked) are never changed.
// The rules that need to know the declared names (capitals, a known word in the alternatives) are in
// extension.js, next to the word analysis they use.
const spacing = require('./spacing.js');
const { KEYWORDS, KNOWN_NAMES } = require('./wordanalysis.js');

const RULES = {
    comment: 'the start of a // comment was read as 1/ or similar',
    dash: 'a "-" between a class and its member is a "."',
    operator: 'a two-character operator was read as two words',
    casing: 'the capital letters of a C# or .NET name',
    alternative: 'another reading of the word is a known C# word',
    intStart: 'a statement cannot start with "in"; it was "int"',
    declarationColon: 'a ":" after a new variable\'s name is an "="'
};

// Types that start a variable declaration ("int rest = ...")
const DECLARATION_TYPES = new Set('int double string bool char long float decimal var short byte object'.split(' '));

// Two-character operators that are never valid when split: "a = = b", "x & & y", "b > = 0".
// (++ and -- are left out: "a + +b" and "a - -b" are valid C#.)
const OPERATORS = new Set(['==', '!=', '<=', '>=', '&&', '||', '=>', '+=', '-=', '*=', '/=', '%=']);

// "//" read as 1/ I/ l/ |/ \/, or the other way round
const COMMENT_START = /^(?:[1Il|\\]\/|\/[1Il|\\])/;

const LOWER = new Map();   // lower-case name -> the name, for names that differ only in capitals
for (const name of [...KEYWORDS, ...KNOWN_NAMES]) {
    const k = name.toLowerCase();
    LOWER.set(k, LOWER.has(k) && LOWER.get(k) !== name ? null : name);   // null = ambiguous
}

function isKnown(name) { return KEYWORDS.has(name) || KNOWN_NAMES.has(name); }
function knownIgnoringCase(name) { return isKnown(name) || !!LOWER.get(name.toLowerCase()); }

// Puts text at the top of the word's readings; the old top reading stays as an alternative
function setTop(w, text, rule) {
    const from = w.candidates[0];
    if (from === text) return null;
    w.candidates = [text, ...w.candidates.filter(c => c !== text)];
    if (w.original === undefined) w.original = from;
    w.rule = rule;
    return { from, to: text, rule };
}

// The row text in front of word i, joined the way spacing.js joins it
function textBefore(words, i) {
    return spacing.join(words.slice(0, i).map(w => w.candidates[0]));
}

function inStringOrComment(words, i, partOfWord) {
    const before = textBefore(words, i);
    return spacing.inStringOrComment(before + (before ? ' ' : '') + (partOfWord || ''));
}

// 1/adds -> //adds at the start of a row or after a ";"
function fixComments(words, fixes) {
    words.forEach((w, i) => {
        if (w.checked) return;
        const top = w.candidates[0];
        const atStart = i === 0 || /;$/.test(words[i - 1].candidates[0]);
        if (!atStart || !COMMENT_START.test(top) || inStringOrComment(words, i)) return;
        const f = setTop(w, '//' + top.slice(2), 'comment');
        if (f) fixes.push(f);
    });
}

// Console-WriteLine -> Console.WriteLine (also "Console-" + "WriteLine(...)" as two words)
function fixDashes(words, fixes) {
    words.forEach((w, i) => {
        if (w.checked) return;
        const top = w.candidates[0];
        const fixed = top.replace(/([A-Za-z_][A-Za-z0-9_]*)-([A-Za-z_][A-Za-z0-9_]*)/g, (m, left, right, at) => {
            if (!/^[A-Z]/.test(left) || !isKnown(left) || !knownIgnoringCase(right)) return m;
            if (inStringOrComment(words, i, top.slice(0, at))) return m;
            return left + '.' + right;
        });
        let result = fixed;
        const next = words[i + 1];
        const trailing = /([A-Za-z_][A-Za-z0-9_]*)-$/.exec(fixed);
        if (trailing && next && !next.checked && /^[A-Z]/.test(trailing[1]) && isKnown(trailing[1])) {
            const first = (/^[A-Za-z_][A-Za-z0-9_]*/.exec(next.candidates[0]) || [''])[0];
            if (first && knownIgnoringCase(first) && !inStringOrComment(words, i, fixed)) result = fixed.slice(0, -1) + '.';
        }
        const f = setTop(w, result, 'dash');
        if (f) fixes.push(f);
    });
}

// "=" + "=b" -> "==b", "&" + "&" -> "&&", "b>" + "=0" -> "b>=0"
function fixSplitOperators(words, fixes) {
    for (let i = 0; i + 1 < words.length; i++) {
        const a = words[i], b = words[i + 1];
        if (a.checked || b.checked) continue;
        const ta = a.candidates[0], tb = b.candidates[0];
        if (!ta || !tb || !OPERATORS.has(ta.slice(-1) + tb[0])) continue;
        // not when either side already ends or starts with a two-character operator ("==" + "=")
        if (OPERATORS.has(ta.slice(-2)) || OPERATORS.has(tb.slice(0, 2))) continue;
        if (inStringOrComment(words, i + 1)) continue;
        const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y);
        const merged = {
            candidates: [ta + tb, ta + ' ' + tb],    // the split reading stays as an alternative
            x: x0, y: y0,
            width: Math.max(a.x + a.width, b.x + b.width) - x0,
            height: Math.max(a.y + a.height, b.y + b.height) - y0,
            original: ta + ' ' + tb,
            rule: 'operator'
        };
        words.splice(i, 2, merged);
        fixes.push({ from: ta + ' ' + tb, to: ta + tb, rule: 'operator' });
        i--;   // the merged word may join the next one too
    }
}

// "in b = a*2+3;" -> "int b = ...": a row cannot start with the keyword "in" (it is only used
// inside foreach), so when "int" is one of the readings it is the right one
function fixInAtStart(words, fixes) {
    const w = words[0];
    if (!w || w.checked || !/^in(?![A-Za-z0-9_])/.test(w.candidates[0])) return;
    const wanted = 'int' + w.candidates[0].slice(2);
    if (!w.candidates.includes(wanted)) return;
    const f = setTop(w, wanted, 'intStart');
    if (f) fixes.push(f);
}

// "int rest: 5% 3;" -> "int rest= 5% 3;": in a declaration, a ":" right after the new name is an "="
function fixDeclarationColon(words, fixes) {
    for (let i = 1; i < words.length; i++) {
        const w = words[i];
        if (w.checked || !DECLARATION_TYPES.has(words[i - 1].candidates[0])) continue;
        const m = /^([A-Za-z_][A-Za-z0-9_]*):(?!:)(.*)$/.exec(w.candidates[0]);
        if (m) {
            const f = setTop(w, `${m[1]}=${m[2]}`, 'declarationColon');
            if (f) fixes.push(f);
            continue;
        }
        // the name and the ":" as separate words: "int" "rest" ":" "5"
        const colon = words[i + 1];
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(w.candidates[0]) && colon && !colon.checked && /^:(?!:)/.test(colon.candidates[0])) {
            const f = setTop(colon, '=' + colon.candidates[0].slice(1), 'declarationColon');
            if (f) fixes.push(f);
        }
    }
}

// The rules that only need the row's own words. Returns [{ from, to, rule }]
function fixRow(words) {
    const fixes = [];
    fixInAtStart(words, fixes);
    fixDeclarationColon(words, fixes);
    fixComments(words, fixes);
    fixDashes(words, fixes);
    fixSplitOperators(words, fixes);
    return fixes;
}

// Replaces a whole name (not part of a longer name) in a word
function replaceName(text, name, replacement) {
    const re = new RegExp(`(^|[^A-Za-z0-9_])${name.replace(/[$]/g, '\\$&')}(?![A-Za-z0-9_])`, 'g');
    return text.replace(re, (m, before) => before + replacement);
}

function knownWords(text) {
    const outsideStrings = text.replace(/"(?:[^"\\]|\\.)*"?/g, ' ');
    // "in" is left out: as a reading it is nearly always a misread "int" (it -> in, Cint -> (in+)
    return new Set((outsideStrings.match(/[A-Za-z_][A-Za-z0-9_]*/g) || []).filter(n => n !== 'in' && isKnown(n)));
}

// Does the other reading bring in a known C# word that the current reading does not have
// (book -> bool, Cint -> (int), or turn the word into a comment? A reading that only swaps an
// unknown name for something else (WriteLine(a -> WriteLine(9) is not chosen.
function addsKnownWord(current, other) {
    if (other.startsWith('//')) return !current.startsWith('//');
    const have = knownWords(current);
    return [...knownWords(other)].some(name => !have.has(name));
}

module.exports = { fixRow, setTop, replaceName, addsKnownWord, LOWER, RULES, OPERATORS };
