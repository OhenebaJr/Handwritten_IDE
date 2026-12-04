// Popup menu for a row. It opens next to the tapped row number (called from capture.js)
// and works on the rows only through window.rowApi.
(function () {
    const gutter = document.getElementById('gutter');

    const backdrop = document.createElement('div');
    backdrop.className = 'menu-backdrop';
    backdrop.hidden = true;

    const menu = document.createElement('div');
    menu.className = 'row-menu';
    menu.hidden = true;

    document.body.appendChild(backdrop);
    document.body.appendChild(menu);

    let row = null;   // 0-based row the menu is open for
    let cell = null;  // the number square of that row

    function close() {
        menu.hidden = true;
        backdrop.hidden = true;
        if (cell) cell.classList.remove('selected');
        cell = null;
        row = null;
    }

    function addButton(label, onClick, className, disabled) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        if (className) b.className = className;
        b.disabled = !!disabled;
        b.addEventListener('click', onClick);
        menu.appendChild(b);
    }

    function showItems() {
        menu.textContent = '';
        const r = row;
        addButton('Insert row above', () => { close(); rowApi.insertRow(r); });
        addButton('Insert row below', () => { close(); rowApi.insertRow(r + 1); });
        addButton('Add indentation', () => { close(); rowApi.indentRow(r); });
        // Greyed out when there is nothing to remove
        addButton('Remove indentation', () => { close(); rowApi.unindentRow(r); }, '', rowApi.getIndent(r) === 0);
        addButton('Delete row', () => {
            // An empty row has nothing to lose, so it is deleted without asking
            if (!rowApi.rowHasStrokes(r)) { close(); rowApi.deleteRow(r); return; }
            showConfirm();
        }, 'danger');
    }

    function showConfirm() {
        const r = row;
        menu.textContent = '';
        const note = document.createElement('div');
        note.className = 'menu-note';
        note.textContent = `Delete row ${r + 1} and its handwriting?`;
        menu.appendChild(note);
        addButton('Delete', () => { close(); rowApi.deleteRow(r); }, 'danger');
        addButton('Cancel', close);
    }

    function position() {
        const rect = cell.getBoundingClientRect();
        const m = menu.getBoundingClientRect();
        const margin = 8;
        let left = rect.right + 6;
        let top = rect.top;
        if (left + m.width > window.innerWidth - margin) left = window.innerWidth - margin - m.width;
        if (top + m.height > window.innerHeight - margin) top = window.innerHeight - margin - m.height;
        menu.style.left = Math.max(margin, left) + 'px';
        menu.style.top = Math.max(margin, top) + 'px';
    }

    function open(r) {
        close();
        cell = gutter.querySelector(`.gutter-cell[data-row="${r}"]`);
        if (!cell) return;
        row = r;
        cell.classList.add('selected');
        showItems();
        backdrop.hidden = false;
        menu.hidden = false;
        position();
    }

    backdrop.addEventListener('pointerdown', e => { e.preventDefault(); close(); });
    window.addEventListener('resize', close);

    window.rowMenu = { open, close };
})();