import { sequencer } from './sequencer.js';
import { clipManager } from './clips.js';
import { t } from '../i18n.js';

const bus = new EventTarget();

// Trigger catalog. Character triggers are generated (who x what); everything else is registered
// with a group, including triggers the host app announces at runtime (characters/api.js).
export const CHARACTER_SUBJECTS = ['hunter', 'survivor_1', 'survivor_2', 'survivor_3', 'survivor_4', 'survivor_any'];
// selected = empty slot -> character, changed = character -> other character.
export const CHARACTER_EVENTS = ['selected', 'changed', 'deselected', 'picking_started', 'picking_ended'];
const CHARACTER_IDS = new Set(CHARACTER_SUBJECTS.flatMap(s => CHARACTER_EVENTS.map(e => `${s}_${e}`)));

const catalog = new Map(); // id -> { id, group, label }

export function isCharacterTrigger(id) {
    return CHARACTER_IDS.has(id);
}

// Returns true when the trigger is new (so the editor can re-render its pickers).
export function registerTrigger({ id, group = 'host', label = null }) {
    if (!id || isCharacterTrigger(id)) return false;
    const existing = catalog.get(id);
    if (existing && existing.group === group && existing.label === label) return false;
    catalog.set(id, { id, group, label });
    if (!existing) bus.dispatchEvent(new CustomEvent('__catalog', { detail: { id } }));
    return !existing;
}

registerTrigger({ id: 'scene_loaded', group: 'scene' });

// Kept for older callers: every built-in trigger id.
export const STANDARD_EVENTS = ['scene_loaded', ...CHARACTER_IDS];

// Non-character triggers by group. Ids used by sequences/clips but unknown to the catalog (e.g.
// saved before the host stopped sending them) are listed under 'custom' so they stay editable.
export function listTriggerGroups(extraIds = []) {
    const groups = new Map();
    const add = (def) => {
        if (!groups.has(def.group)) groups.set(def.group, []);
        groups.get(def.group).push(def);
    };
    for (const def of catalog.values()) add(def);
    for (const id of new Set([...extraIds, ...usedTriggerIds()])) {
        if (!isCharacterTrigger(id) && !catalog.has(id)) add({ id, group: 'custom', label: null });
    }
    return [...groups.entries()].map(([group, triggers]) => ({ group, triggers }));
}

function usedTriggerIds() {
    const ids = [];
    for (const seq of sequencer.listSequences()) ids.push(...(seq.triggers || []), ...(seq.stopTriggers || []));
    for (const clip of clipManager.listClips()) ids.push(...(clip.config.triggers || []), ...(clip.config.stopTriggers || []));
    return ids;
}

export function onCatalogChange(handler) {
    bus.addEventListener('__catalog', handler);
    return () => bus.removeEventListener('__catalog', handler);
}

let firingAllowed = true;

export function setFiringAllowed(allowed) {
    firingAllowed = allowed;
    if (!allowed) {
        sequencer.stopAll();
        clipManager.stopAll();
    }
}

export function isFiringAllowed() {
    return firingAllowed;
}

// Human-friendly label for an event id. The id stays as-is in save data (checkbox
// value=, seq.triggers[], etc.); this is display-only. Falls back to the raw id
// for user-defined events without a translation entry.
export function eventLabel(id) {
    const key = `triggers.${id}`;
    const val = t(key);
    if (val !== key) return val;
    return catalog.get(id)?.label || id;
}

export function listKnownEvents() {
    return [...STANDARD_EVENTS.filter(id => id !== 'scene_loaded'),
        ...listTriggerGroups().flatMap(g => g.triggers.map(d => d.id))];
}

// opts.force plays matching animations even in editor mode (used by the "Test trigger" control).
export function fire(eventName, detail = {}, opts = {}) {
    console.log(`[trigger] ${eventName}`, detail);
    bus.dispatchEvent(new CustomEvent(eventName, { detail }));
    bus.dispatchEvent(new CustomEvent('any', { detail: { eventName, ...detail } }));

    if (!firingAllowed && !opts.force) return;

    for (const seq of sequencer.listSequences()) {
        if (Array.isArray(seq.triggers) && seq.triggers.includes(eventName)) {
            sequencer.play(seq.id, { iterationCount: seq.loop ? Infinity : 1 });
        }
        if (Array.isArray(seq.stopTriggers) && seq.stopTriggers.includes(eventName)) {
            sequencer.stop(seq.id);
        }
    }

    for (const clip of clipManager.listClips()) {
        const cfg = clip.config;
        if (Array.isArray(cfg.triggers) && cfg.triggers.includes(eventName)) {
            clipManager.play(clip.name);
        }
        if (cfg.loop && Array.isArray(cfg.stopTriggers) && cfg.stopTriggers.includes(eventName)) {
            clipManager.stop(clip.name);
        }
    }
}

// Chaining: when a one-shot sequence finishes on its own (not stopped/interrupted), start the
// sequence or clip it points at. Works in the editor too, so chains can be previewed.
sequencer.addEventListener('seq:stop', (e) => {
    if (e.detail?.reason !== 'finished') return;
    const seq = sequencer.getSequence(e.detail.id);
    const next = seq && !seq.loop ? seq.chainTo : null;
    if (!next) return;
    if (next.startsWith('seq:')) {
        const target = sequencer.getSequence(next.slice(4));
        if (target) sequencer.play(target.id, { iterationCount: target.loop ? Infinity : 1 });
    } else if (next.startsWith('clip:')) {
        clipManager.play(next.slice(5));
    }
});

// Rehearse a trigger from the editor without the host app.
export function testFire(eventName) {
    fire(eventName, { test: true }, { force: true });
}

// Bypasses firingAllowed so the Animations panel's Play button works in editor mode.
export function playSequence(id, opts) {
    sequencer.play(id, opts);
}

export function stopSequence(id) {
    sequencer.stop(id);
}

export function playClip(name) {
    clipManager.play(name);
}

export function stopClip(name) {
    clipManager.stop(name);
}

export function on(eventName, handler) {
    bus.addEventListener(eventName, handler);
    return () => bus.removeEventListener(eventName, handler);
}

export function onAny(handler) {
    return on('any', handler);
}
