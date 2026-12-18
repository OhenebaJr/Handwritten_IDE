// The recognizer returns separate words and the app used to put one space between all of them,
// which gives "Console. WriteLine (total);". This decides, for each pair of neighbouring words,
// whether C# code is normally written with a space there.
// Only spaces BETWEEN recognized words are removed. Text inside one word, and text typed in the editor,
// is never changed. Spaces inside "string literals" and // comments are always kept.
// Works in the browser (window.spacing) and in Node (module.exports) so it can be tested alone.
(function (root) {
    // After these words a "(" keeps its space: if (x), for (...), return (a + b)
    const SPACE_BEFORE_PAREN = new Set(
        'if else for foreach while switch catch lock using return in is new throw await case when and or not'.split(' '));

    // Is the end of this text inside a string literal or a // comment?
    function inStringOrComment(text) {
        let inString = false;
        for (let i = 0; i < text.length; i++) {
            const c = text[i];
            if (inString) {
                if (c === '\\') i++;
                else if (c === '"') inString = false;
            }
            else if (c === '"') inString = true;
            else if (c === '/' && text[i + 1] === '/') return true;
        }
        return inString;
    }

    // left = the line built so far, right = the next word
    function needsSpace(left, right) {
        if (inStringOrComment(left)) return true;

        // Member access: "Console." + "WriteLine", or "Console" + ".WriteLine"
        if (/[A-Za-z0-9_)\]]\.$/.test(left) && /^[A-Za-z_]/.test(right)) return false;
        if (/[A-Za-z0-9_)\]]$/.test(left) && /^\.[A-Za-z_]/.test(right)) return false;

        const lastName = (/[A-Za-z_][A-Za-z0-9_]*$/.exec(left) || [''])[0];

        // Method call or declaration: "WriteLine" + "(total);", "List<string>" + "();"
        if (right.startsWith('(')) {
            if (lastName) return SPACE_BEFORE_PAREN.has(lastName);
            if (/<[A-Za-z_][\w<>,\[\]]*>$/.test(left)) return false;
        }

        // Array type: "int" + "[]"
        if (right.startsWith('[]') && /[A-Za-z0-9_\]>]$/.test(left)) return SPACE_BEFORE_PAREN.has(lastName);

        // Generic type: "List" + "<string>"  (a comparison such as "i <3;" keeps its space)
        if (/^<[A-Za-z_][\w<>,\[\]]*>/.test(right) && /^[A-Z]/.test(lastName)) return false;

        return true;
    }

    // The text in front of each word: '' or ' '
    function separators(words) {
        let line = '';
        return words.map((word, i) => {
            const sep = i > 0 && needsSpace(line, word) ? ' ' : '';
            line += sep + word;
            return sep;
        });
    }

    function join(words) {
        const seps = separators(words);
        return words.map((word, i) => seps[i] + word).join('');
    }

    const api = { join, separators, needsSpace };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.spacing = api;
})(typeof window !== 'undefined' ? window : globalThis);