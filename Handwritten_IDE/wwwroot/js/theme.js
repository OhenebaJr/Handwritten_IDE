// Light and dark theme. "Automatic" follows the iPad setting; a manual choice is remembered on this device.
// Loaded in <head>, so the page is drawn in the right colours from the start.
(function () {
    const KEY = 'theme';
    const MODES = ['auto', 'light', 'dark'];
    const LABELS = { auto: 'Theme: automatic', light: 'Theme: light', dark: 'Theme: dark' };
    const systemDark = window.matchMedia('(prefers-color-scheme: dark)');

    let mode = 'auto';
    try {
        const saved = localStorage.getItem(KEY);
        if (MODES.includes(saved)) mode = saved;
    } catch { /* storage is blocked: stay automatic */ }

    const current = () => mode === 'auto' ? (systemDark.matches ? 'dark' : 'light') : mode;

    function apply() {
        document.documentElement.dataset.theme = current();
        const btn = document.getElementById('themeBtn');
        if (btn) btn.textContent = LABELS[mode];
        window.dispatchEvent(new Event('themechange'));
    }

    window.themeApi = { monacoTheme: () => current() === 'dark' ? 'vs-dark' : 'vs' };

    systemDark.addEventListener('change', apply);
    document.addEventListener('DOMContentLoaded', () => {
        apply();
        document.getElementById('themeBtn').addEventListener('click', () => {
            mode = MODES[(MODES.indexOf(mode) + 1) % MODES.length];
            try { localStorage.setItem(KEY, mode); } catch { /* not remembered */ }
            apply();
        });
    });
    apply();
})();