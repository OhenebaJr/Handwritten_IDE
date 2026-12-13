// Top bar: opens and closes the "more options" menu and shows or hides the stroke details.
(function () {
    const menuBtn = document.getElementById('menuBtn');
    const menu = document.getElementById('appMenu');
    const strokeBtn = document.getElementById('strokeBtn');
    const strokeDetails = document.getElementById('strokeDetails');

    function setMenu(open) {
        menu.hidden = !open;
        menuBtn.setAttribute('aria-expanded', String(open));
    }

    menuBtn.addEventListener('click', () => setMenu(menu.hidden));

    // A tap outside closes the menu. A pen stroke that starts on the canvas still gets written.
    document.addEventListener('pointerdown', e => {
        if (!menu.hidden && !menu.contains(e.target) && !menuBtn.contains(e.target)) setMenu(false);
    }, true);

    strokeBtn.addEventListener('click', () => {
        const show = strokeDetails.hidden;
        strokeDetails.hidden = !show;
        strokeBtn.textContent = show ? 'Stroke details: on' : 'Stroke details: off';
        strokeBtn.classList.toggle('active', show);
        strokeBtn.setAttribute('aria-pressed', String(show));
    });
})();