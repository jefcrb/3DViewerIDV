// Editor-only preview options for the dev page. Kept in this browser's storage instead of the
// scene's settings.json, so the live/OBS page never reads them.

const STORAGE_KEY = 'viewer.editorPreview';
const DEFAULTS = {
    showDefaultCharacters: true, // fill empty slots with the sample cast
    receiveHostPicks: true       // follow the picks made in neo-bpsys
};

const listeners = new Set();
let prefs = load();

function load() {
    try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
        return { ...DEFAULTS, ...saved };
    } catch {
        return { ...DEFAULTS };
    }
}

export function getEditorPreview() {
    return { ...prefs };
}

export function setEditorPreview(partial) {
    prefs = { ...prefs, ...partial };
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
        // Storage blocked: the setting still applies until the page reloads.
    }
    for (const fn of listeners) fn(getEditorPreview());
}

export function onEditorPreviewChange(fn) {
    listeners.add(fn);
}
