// Undo/redo over whole editor-state snapshots (serialized JSON strings), one entry per settled
// edit. Snapshots are small (specs + keyframes, no geometry), so a flat list is fine.

const MAX_STEPS = 100;
let entries = [];
let index = -1;
const listeners = new Set();

function notify() {
    for (const fn of listeners) fn();
}

export function onHistoryChange(fn) {
    listeners.add(fn);
}

export function resetHistory(json) {
    entries = [json];
    index = 0;
    notify();
}

// A user edit: drops any redo branch and appends.
export function recordState(json) {
    if (index < 0 || json === entries[index]) return;
    entries = entries.slice(0, index + 1);
    entries.push(json);
    if (entries.length > MAX_STEPS + 1) entries.shift();
    index = entries.length - 1;
    notify();
}

// A change that isn't the user's (e.g. an asset finished loading and registered its clips):
// fold it into the current entry instead of creating an undo step.
export function rebaseState(json) {
    if (index >= 0) entries[index] = json;
}

export function stepBack() {
    if (index <= 0) return null;
    index--;
    notify();
    return entries[index];
}

export function stepForward() {
    if (index >= entries.length - 1) return null;
    index++;
    notify();
    return entries[index];
}

export function canUndo() {
    return index > 0;
}

export function canRedo() {
    return index >= 0 && index < entries.length - 1;
}
