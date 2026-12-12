// The alternatives list that opens when an uncertain word is tapped in the editor.
// Shows why the word was flagged, the other candidate readings of the recognizer, and "keep as written".
// The choice is handed to window.correctionApi (capture.js), which changes the recognized text.
(function () {
    let popup = null;

    function close() {
        if (popup) { popup.remove(); popup = null; }
        evalLog.tapClosed();   // does nothing when a choice was made
    }

    function button(label, onTap, className) {
        const b = document.createElement('button');
        b.textContent = label;
        if (className) b.className = className;
        b.addEventListener('click', () => { onTap(); close(); });
        return b;
    }

    function line(text, className) {
        const d = document.createElement('div');
        d.textContent = text;
        d.className = className;
        return d;
    }

    // mark: one entry from uncertain.js; at: { x, top, bottom } screen position of the word
    function open(mark, at) {
        close();
        popup = document.createElement('div');
        popup.className = 'corr-popup';

        popup.appendChild(line(`"${mark.best}"`, 'corr-title word-' + mark.kind));
        for (const d of mark.roslyn) popup.appendChild(line(`Roslyn ${d.id}: ${d.message}`, 'corr-reason roslyn'));
        if (mark.unknownNames.length) {
            popup.appendChild(line(`Unknown name: ${mark.unknownNames.join(', ')}`, 'corr-reason vocab'));
        }

        const others = mark.candidates.slice(1);
        if (others.length) {
            popup.appendChild(line('Other readings', 'corr-label'));
            others.forEach((c, i) => {
                popup.appendChild(button(c, () => correctionApi.choose(mark.row, mark.index, i + 1), 'corr-candidate'));
            });
        }
        popup.appendChild(button('Keep as written', () => correctionApi.keep(mark.row, mark.index), 'corr-keep'));
        popup.appendChild(button('Cancel', () => { }, 'corr-cancel'));

        document.body.appendChild(popup);
        evalLog.tapOpened(mark);

        // Place it under the word, or above it when there is no room, and keep it on screen
        const w = popup.offsetWidth, h = popup.offsetHeight;
        const left = Math.max(8, Math.min(at.x, window.innerWidth - w - 8));
        const below = at.bottom + 6;
        const top = below + h > window.innerHeight - 8 ? Math.max(8, at.top - h - 6) : below;
        popup.style.left = left + 'px';
        popup.style.top = top + 'px';
    }

    // Tapping anywhere else closes it
    document.addEventListener('pointerdown', e => {
        if (popup && !popup.contains(e.target)) close();
    }, true);
    document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });

    window.correctionUi = { open, close };
})();