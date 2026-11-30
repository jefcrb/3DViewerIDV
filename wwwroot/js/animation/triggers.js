import { sequencer } from './sequencer.js';
import { clipManager } from './clips.js';
import { t } from '../i18n.js';

const bus = new EventTarget();

export const STANDARD_EVENTS = [
    'scene_loaded',
    'hunter_selected',
    'hunter_deselected',
    'survivor_1_selected',
    'survivor_2_selected',
    'survivor_3_selected',
    'survivor_4_selected',
    'survivor_any_selected',
    'survivor_1_deselected',
    'survivor_2_deselected',
    'survivor_3_deselected',
    'survivor_4_deselected',
    'survivor_any_deselected',
    'hunter_picking_started',
    'hunter_picking_ended',
    'survivor_1_picking_started',
    'survivor_2_picking_started',
    'survivor_3_picking_started',
    'survivor_4_picking_started',
    'survivor_any_picking_started',
    'survivor_1_picking_ended',
    'survivor_2_picking_ended',
    'survivor_3_picking_ended',
    'survivor_4_picking_ended',
    'survivor_any_picking_ended'
];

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
    return val === key ? id : val;
}

export function listKnownEvents() {
    const userEvents = new Set();
    for (const seq of sequencer.listSequences()) {
        const both = [...(seq.triggers || []), ...(seq.stopTriggers || [])];
        for (const e of both) {
            if (!STANDARD_EVENTS.includes(e)) userEvents.add(e);
        }
    }
    for (const clip of clipManager.listClips()) {
        const both = [...(clip.config.triggers || []), ...(clip.config.stopTriggers || [])];
        for (const e of both) {
            if (!STANDARD_EVENTS.includes(e)) userEvents.add(e);
        }
    }
    return [...STANDARD_EVENTS, ...userEvents];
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
