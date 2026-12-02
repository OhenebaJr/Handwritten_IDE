// Switches between the writing area and the Monaco editor. Only one is visible at a time.
// Run button, problems list and output panel are outside both and stay visible.
// capture.js and editor.js are not touched by the switching itself: they get a 'viewchange'
// event (capture.js) or a layout() call (editor.js).
(function () {
    const area = document.getElementById('area');
    const codeView = document.getElementById('codeView');
    const btn = document.getElementById('viewBtn');
    const label = document.getElementById('viewLabel');
    const dot = document.getElementById('codeDot');

    let view = 'write';             // 'write' or 'code'
    let saved = { left: 0, top: 0 }; // scroll position of the writing area, lost while it is hidden

    function show(next) {
        if (next === view) return;
        if (view === 'write') saved = { left: area.scrollLeft, top: area.scrollTop };
        view = next;

        const code = view === 'code';
        area.hidden = code;
        codeView.hidden = !code;
        label.textContent = code ? 'Show writing' : 'Show code';

        if (code) {
            dot.hidden = true;
            if (window.editorApi) editorApi.layout();
        } else {
            window.dispatchEvent(new CustomEvent('viewchange', { detail: { view } }));
            area.scrollLeft = saved.left;
            area.scrollTop = saved.top;
        }
    }

    btn.addEventListener('click', () => show(view === 'write' ? 'code' : 'write'));

    window.viewApi = {
        // Called when the recognized code changed. Shows the marker only if the code is not visible.
        markCodeUpdated() { if (view === 'write') dot.hidden = false; },
        clearCodeMarker() { dot.hidden = true; }
    };
})();