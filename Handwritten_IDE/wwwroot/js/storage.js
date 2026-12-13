// Saves the workspace as a project file on the iPad (a download) and opens it again (a file picker).
// The workspace itself is read and restored by capture.js through window.projectApi.
(function () {
    const FORMAT = 'handwritten-ide-project';
    const VERSION = 1;

    const nameInput = document.getElementById('projectName');
    const saveBtn = document.getElementById('saveBtn');
    const openBtn = document.getElementById('openBtn');
    const fileInput = document.getElementById('openFile');
    const statusEl = document.getElementById('projectStatus');

    function fileNameFor(name) {
        const safe = name.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
        return `${safe || 'program'}.hwide.json`;
    }

    async function save() {
        saveBtn.disabled = true;
        statusEl.textContent = '(saving...)';
        try {
            await projectApi.finishRecognition();
            const name = nameInput.value.trim();
            const project = Object.assign(
                { format: FORMAT, version: VERSION, name, savedAt: new Date().toISOString() },
                projectApi.getState(),
                { code: editorApi.getCode() }     // plain copy of the program, for reading the file directly
            );
            const fileName = fileNameFor(name);
            const url = URL.createObjectURL(new Blob([JSON.stringify(project)], { type: 'application/json' }));
            const a = document.createElement('a');
            a.href = url;
            a.download = fileName;
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 60000);   // Safari may read the file later
            evalLog.event('project-saved', { fileName });
            statusEl.textContent = `(file created: ${fileName})`;
        } catch (err) {
            statusEl.textContent = `(saving failed: ${err.message})`;
        } finally {
            saveBtn.disabled = false;
        }
    }

    // Returns what is wrong with the file, or null if it can be opened
    function problemWith(p) {
        if (!p || p.format !== FORMAT) return 'this is not a project file';
        if (p.version !== VERSION) return `unsupported file version ${p.version}`;
        const isObject = v => !!v && typeof v === 'object';
        const layoutOk = isObject(p.layout)
            && ['lineHeight', 'topMargin', 'gutterWidth', 'indentWidth'].every(k => Number.isFinite(p.layout[k]));
        const strokesOk = Array.isArray(p.strokes) && p.strokes.every(s =>
            s && Number.isInteger(s.row) && s.row >= 0 && Array.isArray(s.points) && s.points.length > 0
            && s.points.every(pt => pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)));
        const textOk = isObject(p.recognizedRows) && isObject(p.recognizedWords)
            && Object.values(p.recognizedWords).every(Array.isArray) && isObject(p.typedRows);
        return layoutOk && strokesOk && textOk ? null : 'the file is damaged';
    }

    async function open(file) {
        try {
            const project = JSON.parse(await file.text());
            const problem = problemWith(project);
            if (problem) throw new Error(problem);
            if (projectApi.hasWork()
                && !confirm('Open this project? The current handwriting and code will be replaced.')) return;
            projectApi.setState(project);
            nameInput.value = project.name || '';
            statusEl.textContent = `(opened: ${file.name})`;
        } catch (err) {
            statusEl.textContent = `(opening failed: ${err.message})`;
        }
    }

    saveBtn.addEventListener('click', save);
    openBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
        const file = fileInput.files[0];
        fileInput.value = '';          // so the same file can be picked again
        if (file) open(file);
    });
})();