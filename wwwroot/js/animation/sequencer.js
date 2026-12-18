// Per-property track-based keyframe animation. Playback writes directly to Three.js objects,
// bypassing the registry so it doesn't fire change events or trigger auto-save.
//
// Data model:
//   seq.tracks: { [trackKey]: [{ t, value, easing }] }
//   trackKey format: "<target>.<property>" — e.g. "slot:hunter.position", "liveCamera.fov"
//
// A derived `seq.keyframes` array is maintained for the UI's "unified keyframe at time T" view.
// It's rebuilt from tracks on every mutation, preserving object identity where possible so
// scrub-bar / sidebar selection references survive across mutations.

import * as THREE from 'three';
import { registry, hexToInt, intToHex } from '../editor/registry.js';
import { state as characterState, applySlotTransform } from '../characters/loader.js';
import { getTeamColor } from '../state/teamColors.js';

function newId(prefix) {
    if (crypto && crypto.randomUUID) return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
    return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

export const EASING_NAMES = ['linear', 'cubicIn', 'cubicOut', 'cubicInOut', 'sineIn', 'sineOut', 'sineInOut'];

export function ease(name, t) {
    switch (name) {
        case 'cubicIn': return t * t * t;
        case 'cubicOut': return 1 - Math.pow(1 - t, 3);
        case 'cubicInOut': return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
        case 'sineIn': return 1 - Math.cos((t * Math.PI) / 2);
        case 'sineOut': return Math.sin((t * Math.PI) / 2);
        case 'sineInOut': return -(Math.cos(Math.PI * t) - 1) / 2;
        case 'linear':
        default: return t;
    }
}

function lerp(a, b, t) { return a + (b - a) * t; }
function lerpVec3(a, b, t) {
    return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

// Slerp Euler XYZ triples via quaternions — component-wise lerp of Euler angles causes
// flips at ±π wraparound (e.g. z: 3.13 → -3.04 sends the object through 0).
const _qA = new THREE.Quaternion();
const _qB = new THREE.Quaternion();
const _eTmp = new THREE.Euler();
function slerpEulerXYZ(a, b, t) {
    _qA.setFromEuler(_eTmp.set(a[0], a[1], a[2], 'XYZ'));
    _qB.setFromEuler(_eTmp.set(b[0], b[1], b[2], 'XYZ'));
    _qA.slerp(_qB, t);
    _eTmp.setFromQuaternion(_qA, 'XYZ');
    return [_eTmp.x, _eTmp.y, _eTmp.z];
}
function lerpHexColor(a, b, t) {
    const ca = hexToInt(a), cb = hexToInt(b);
    const r = lerp((ca >> 16) & 0xff, (cb >> 16) & 0xff, t);
    const g = lerp((ca >> 8) & 0xff, (cb >> 8) & 0xff, t);
    const bl = lerp(ca & 0xff, cb & 0xff, t);
    return intToHex((Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(bl));
}
function lerpExtras(a, b, t) {
    const out = { ...a };
    for (const k of Object.keys(a || {})) {
        if (a[k] != null && b?.[k] != null && typeof a[k] === 'number' && typeof b[k] === 'number') {
            out[k] = lerp(a[k], b[k], t);
        }
    }
    return out;
}

// Round to millisecond precision so Map/set keys are stable across float dust.
const TIME_EPS = 0.001;
function roundT(t) { return Math.round(t * 1000) / 1000; }
function sameT(a, b) { return Math.abs(a - b) < TIME_EPS; }

// Property kind table — decides interpolation + storage shape.
const PROP_KINDS = {
    position: 'vec3',
    scale: 'vec3',
    target: 'vec3',
    rotation: 'vec3-slerp',
    fov: 'number',
    dofBlur: 'number',
    dofFocus: 'number',
    dofMode: 'step',
    dofTarget: 'step',
    intensity: 'number',
    opacity: 'number',
    penumbra: 'number',
    coneOpacity: 'number',
    color: 'color',
    extras: 'extras'
};

function isValidTrackValue(kind, v) {
    switch (kind) {
        case 'vec3':
        case 'vec3-slerp':
            return Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
        case 'number': return Number.isFinite(v);
        case 'color': return typeof v === 'string' || Number.isFinite(v);
        case 'extras': return !!v && typeof v === 'object';
        default: return v !== undefined && v !== null;
    }
}

function propKindOf(trackKey) {
    const dot = trackKey.lastIndexOf('.');
    if (dot < 0) return 'number';
    const prop = trackKey.slice(dot + 1);
    return PROP_KINDS[prop] || 'number';
}

function splitTrackKey(trackKey) {
    const dot = trackKey.lastIndexOf('.');
    if (dot < 0) return { target: trackKey, prop: '' };
    return { target: trackKey.slice(0, dot), prop: trackKey.slice(dot + 1) };
}

// One of: 'liveCamera', 'light', 'slot', 'asset'. Used to gate retargeting.
function typeFamily(target) {
    if (target === 'liveCamera') return 'liveCamera';
    const colon = target.indexOf(':');
    return colon < 0 ? target : target.slice(0, colon);
}

function moveSnapshotBucket(snap, oldTarget, newTarget) {
    if (!snap) return;
    if (oldTarget.startsWith('light:')) {
        const o = oldTarget.slice(6), n = newTarget.slice(6);
        if (snap.lights && snap.lights[o] !== undefined) {
            snap.lights[n] = snap.lights[o];
            if (o !== n) delete snap.lights[o];
        }
    } else if (oldTarget.startsWith('slot:')) {
        const o = oldTarget.slice(5), n = newTarget.slice(5);
        if (snap.slots && snap.slots[o] !== undefined) {
            snap.slots[n] = snap.slots[o];
            if (o !== n) delete snap.slots[o];
        }
    } else if (oldTarget.startsWith('asset:')) {
        const o = oldTarget.slice(6), n = newTarget.slice(6);
        if (snap.assets && snap.assets[o] !== undefined) {
            snap.assets[n] = snap.assets[o];
            if (o !== n) delete snap.assets[o];
        }
    }
}

function interpolateTrackValue(kind, a, b, t) {
    switch (kind) {
        case 'vec3': return lerpVec3(a, b, t);
        case 'vec3-slerp': return slerpEulerXYZ(a, b, t);
        case 'number': return lerp(a, b, t);
        case 'color': return lerpHexColor(a, b, t);
        case 'extras': return lerpExtras(a, b, t);
        case 'step': return t < 1 ? a : b;          // hold until the next keyframe
        default: return t < 0.5 ? a : b;
    }
}

// Resolves an entry's stored value against its team-color binding at playback time.
// Only affects hex-string values; anything else is returned as-is.
function effectiveEntryValue(entry) {
    if (entry && typeof entry.value === 'string' && entry.binding && entry.binding !== 'static') {
        const bound = getTeamColor(entry.binding);
        if (bound) return bound;
    }
    return entry ? entry.value : undefined;
}

function captureLight(spec) {
    const out = {
        intensity: spec.intensity,
        color: typeof spec.color === 'string' ? spec.color : intToHex(spec.color),
        position: [...spec.position],
        target: [...spec.target],
        extras: {
            angle: spec.extras?.angle,
            distance: spec.extras?.distance
        }
    };
    if (spec.type === 'Spot') {
        // Own channels for Spot so the scrub bar shows independent rows.
        out.penumbra = spec.extras?.penumbra;
        out.coneOpacity = spec.extras?.coneOpacity;
    } else {
        // Non-spot: keep penumbra in extras (legacy shape) — irrelevant to the light anyway.
        out.extras.penumbra = spec.extras?.penumbra;
    }
    return out;
}

function captureSlot(spec) {
    return {
        position: [...spec.position],
        rotation: [...spec.rotation],
        scale: [...spec.scale]
    };
}

function captureAsset(spec) {
    return {
        position: [...spec.position],
        rotation: [...spec.rotation],
        scale: [...spec.scale],
        opacity: spec.opacity ?? 1
    };
}

// What is rendered right now (after scrubbing / preview / gizmo drags), as opposed to the
// saved rest values the capture* helpers above read.
function captureLightOnScreen(entry) {
    const out = captureLight(entry.spec);
    const l = entry.threeObject;
    out.intensity = l.intensity;
    if (l.color) out.color = '#' + l.color.getHexString();
    out.position = l.position.toArray();
    if (l.target) out.target = l.target.position.toArray();
    if (l.isSpotLight) {
        out.extras.angle = l.angle;
        out.penumbra = l.penumbra;
        const u = entry.coneMesh?.material?.uniforms?.uOpacity;
        if (u) out.coneOpacity = u.value;
    }
    if (l.isSpotLight || l.isPointLight) out.extras.distance = l.distance;
    return out;
}

function captureAssetOnScreen(entry) {
    const out = captureAsset(entry.spec);
    const root = entry.root;
    if (!root) return out;
    out.position = root.position.toArray();
    out.rotation = [root.rotation.x, root.rotation.y, root.rotation.z];
    out.scale = root.scale.toArray();
    if (typeof root.userData.opacity === 'number') out.opacity = root.userData.opacity;
    return out;
}

function captureLiveCamera() {
    if (!registry.liveCameraRef) return null;
    const cam = registry.liveCameraRef;
    return {
        position: [cam.position.x, cam.position.y, cam.position.z],
        rotation: [cam.rotation.x, cam.rotation.y, cam.rotation.z],
        fov: cam.fov,
        ...(cam.userData.lens || {})
    };
}

// Target IDs: "liveCamera", "light:<id>", "slot:<id>", "asset:<id>". Null/undefined captures all.
export function captureSnapshot(targets) {
    const snapshot = { lights: {}, slots: {}, assets: {}, liveCamera: null };

    if (!targets) {
        for (const spec of registry.listLights()) snapshot.lights[spec.id] = captureLight(spec);
        for (const spec of registry.listSlots()) snapshot.slots[spec.id] = captureSlot(spec);
        for (const spec of registry.listAssets()) snapshot.assets[spec.id] = captureAsset(spec);
        snapshot.liveCamera = captureLiveCamera();
        return snapshot;
    }

    for (const target of targets) {
        if (target === 'liveCamera') {
            snapshot.liveCamera = captureLiveCamera();
        } else if (target.startsWith('light:')) {
            const id = target.slice('light:'.length);
            const entry = registry.getLight(id);
            if (entry) snapshot.lights[id] = captureLight(entry.spec);
        } else if (target.startsWith('slot:')) {
            const id = target.slice('slot:'.length);
            const spec = registry.getSlot(id);
            if (spec) snapshot.slots[id] = captureSlot(spec);
        } else if (target.startsWith('asset:')) {
            const id = target.slice('asset:'.length);
            const entry = registry.getAsset(id);
            if (entry) snapshot.assets[id] = captureAsset(entry.spec);
        }
    }
    return snapshot;
}

export function availableTargets() {
    const all = ['liveCamera'];
    for (const spec of registry.listLights()) all.push(`light:${spec.id}`);
    for (const spec of registry.listSlots()) all.push(`slot:${spec.id}`);
    for (const spec of registry.listAssets()) all.push(`asset:${spec.id}`);
    return all;
}

// -------- Snapshot ↔ Track helpers --------

const SLOT_PROPS = ['position', 'rotation', 'scale'];
const CAMERA_PROPS = ['position', 'rotation', 'fov', 'dofBlur', 'dofFocus', 'dofMode', 'dofTarget'];
const LENS_PROPS = ['dofBlur', 'dofFocus', 'dofMode', 'dofTarget'];
const LIGHT_PROPS = ['position', 'target', 'intensity', 'color', 'extras'];
// Spot-only: penumbra + coneOpacity get their own channels so they can be scrubbed independently.
const LIGHT_PROPS_SPOT = ['position', 'target', 'intensity', 'color', 'extras', 'penumbra', 'coneOpacity'];
const ASSET_PROPS = ['position', 'rotation', 'scale', 'opacity'];

function propsFor(target) {
    if (target === 'liveCamera') return CAMERA_PROPS;
    if (target.startsWith('slot:')) return SLOT_PROPS;
    if (target.startsWith('light:')) {
        const spec = registry.getLight(target.slice(6))?.spec;
        return spec?.type === 'Spot' ? LIGHT_PROPS_SPOT : LIGHT_PROPS;
    }
    if (target.startsWith('asset:')) return ASSET_PROPS;
    return [];
}

function readSnapshotProp(snap, target, prop) {
    if (!snap) return undefined;
    if (target === 'liveCamera') return snap.liveCamera?.[prop];
    if (target.startsWith('slot:')) return snap.slots?.[target.slice(5)]?.[prop];
    if (target.startsWith('light:')) return snap.lights?.[target.slice(6)]?.[prop];
    if (target.startsWith('asset:')) return snap.assets?.[target.slice(6)]?.[prop];
    return undefined;
}

function writeSnapshotProp(snap, target, prop, value) {
    if (target === 'liveCamera') {
        snap.liveCamera = snap.liveCamera || {};
        snap.liveCamera[prop] = value;
    } else if (target.startsWith('slot:')) {
        const id = target.slice(5);
        snap.slots = snap.slots || {};
        snap.slots[id] = snap.slots[id] || {};
        snap.slots[id][prop] = value;
    } else if (target.startsWith('light:')) {
        const id = target.slice(6);
        snap.lights = snap.lights || {};
        snap.lights[id] = snap.lights[id] || {};
        snap.lights[id][prop] = value;
    } else if (target.startsWith('asset:')) {
        const id = target.slice(6);
        snap.assets = snap.assets || {};
        snap.assets[id] = snap.assets[id] || {};
        snap.assets[id][prop] = value;
    }
}

function deepClone(v) {
    if (v == null || typeof v !== 'object') return v;
    return JSON.parse(JSON.stringify(v));
}

function applyLightSnapshot(id, vals) {
    const entry = registry.getLight(id);
    if (!entry) return;
    const light = entry.threeObject;
    if (vals.intensity != null) light.intensity = vals.intensity;
    if (vals.color && light.color) light.color.setHex(hexToInt(vals.color));
    if (vals.position && !light.isAmbientLight) light.position.set(...vals.position);
    if (vals.target && light.target) light.target.position.set(...vals.target);
    // Top-level Spot channels — split out of extras so the scrub bar can key them independently.
    if (vals.penumbra != null && light.isSpotLight) light.penumbra = vals.penumbra;
    if (vals.coneOpacity != null) {
        const o = Math.max(0, Math.min(1, vals.coneOpacity));
        if (entry.coneMesh?.material?.uniforms?.uOpacity) entry.coneMesh.material.uniforms.uOpacity.value = o;
    }
    if (vals.extras) {
        if (vals.extras.angle != null && light.isSpotLight) light.angle = vals.extras.angle;
        if (vals.extras.penumbra != null && light.isSpotLight) light.penumbra = vals.extras.penumbra;
        if (vals.extras.distance != null && (light.isSpotLight || light.isPointLight)) {
            light.distance = vals.extras.distance;
        }
        // Cone opacity animates without a spec round-trip; feed the shader uniform directly.
        if (vals.extras.coneOpacity != null && entry.coneMesh?.material?.uniforms?.uOpacity) {
            const o = Math.max(0, Math.min(1, vals.extras.coneOpacity));
            entry.coneMesh.material.uniforms.uOpacity.value = o;
        }
    }
    // Cone shader/orientation reads from spec normally; sequencer bypasses spec, so pull
    // color and pose from the live light so the cone follows animated color/position/target.
    if (light.isSpotLight && entry.coneMesh) registry.syncSpotConeLive(id);
}

function applyAssetSnapshot(id, vals) {
    const entry = registry.getAsset(id);
    const root = entry?.root;
    if (!root || !vals) return;
    if (Array.isArray(vals.position)) root.position.set(...vals.position);
    if (Array.isArray(vals.rotation)) root.rotation.set(vals.rotation[0], vals.rotation[1], vals.rotation[2]);
    if (Array.isArray(vals.scale)) root.scale.set(...vals.scale);
    if (typeof vals.opacity === 'number') registry._applyAssetOpacity(root, vals.opacity);
}

function applySlotSnapshot(id, vals) {
    const slot = registry.getSlot(id);
    if (!slot) return;
    const role = slot.role;
    let charData = null;
    if (role === 'hunter') {
        charData = characterState.loadedCharacters.hunter;
    } else if (role.startsWith('survivor_')) {
        const idx = parseInt(role.split('_')[1]) - 1;
        if (idx >= 0 && idx < 4) charData = characterState.loadedCharacters.survivors[idx];
    }
    if (charData && charData.model) applySlotTransform(charData.model, vals);
}

function applyLiveCameraSnapshot(vals) {
    const cam = registry.liveCameraRef;
    if (!cam) return;
    if (vals.position) cam.position.set(...vals.position);
    if (vals.rotation) {
        cam.rotation.set(vals.rotation[0], vals.rotation[1], vals.rotation[2]);
    } else if (vals.target) {
        cam.lookAt(vals.target[0], vals.target[1], vals.target[2]);
    }
    if (vals.fov != null && Math.abs(cam.fov - vals.fov) > 0.001) {
        cam.fov = vals.fov;
        cam.updateProjectionMatrix();
    }
    if (LENS_PROPS.some(k => vals[k] != null)) {
        const lens = { ...(cam.userData.lens || {}) };
        for (const k of LENS_PROPS) if (vals[k] != null) lens[k] = vals[k];
        cam.userData.lens = lens;
    }
}

export function applySnapshot(snapshot) {
    for (const id of Object.keys(snapshot.lights || {})) {
        applyLightSnapshot(id, snapshot.lights[id]);
    }
    for (const id of Object.keys(snapshot.slots || {})) {
        applySlotSnapshot(id, snapshot.slots[id]);
    }
    for (const id of Object.keys(snapshot.assets || {})) {
        applyAssetSnapshot(id, snapshot.assets[id]);
    }
    if (snapshot.liveCamera) applyLiveCameraSnapshot(snapshot.liveCamera);
}

function applyTrackValue(trackKey, value) {
    const { target, prop } = splitTrackKey(trackKey);
    if (target === 'liveCamera') {
        applyLiveCameraSnapshot({ [prop]: value });
    } else if (target.startsWith('slot:')) {
        applySlotSnapshot(target.slice(5), { [prop]: value });
    } else if (target.startsWith('light:')) {
        applyLightSnapshot(target.slice(6), { [prop]: value });
    } else if (target.startsWith('asset:')) {
        applyAssetSnapshot(target.slice(6), { [prop]: value });
    }
}

function inferTargetsFromTracks(tracks) {
    const set = new Set();
    for (const key of Object.keys(tracks || {})) set.add(splitTrackKey(key).target);
    return [...set];
}

// -------- Legacy migration --------

// Convert legacy `keyframes: [{t, snapshot, easing}]` to `tracks: { key: [entries] }`.
function legacyKeyframesToTracks(keyframes, targets) {
    const tracks = {};
    const addEntry = (key, t, value, easing) => {
        if (value === undefined) return;
        if (!tracks[key]) tracks[key] = [];
        tracks[key].push({ t: roundT(t), value: deepClone(value), easing: easing || 'cubicInOut' });
    };
    // Fall back to inferring targets from snapshot contents when the sequence's targets[] is empty.
    const inferredTargets = new Set(targets || []);
    for (const kf of keyframes) {
        const snap = kf.snapshot || {};
        if (snap.liveCamera) inferredTargets.add('liveCamera');
        for (const id of Object.keys(snap.lights || {})) inferredTargets.add(`light:${id}`);
        for (const id of Object.keys(snap.slots || {})) inferredTargets.add(`slot:${id}`);
    }
    for (const kf of keyframes) {
        const snap = kf.snapshot || {};
        for (const target of inferredTargets) {
            for (const prop of propsFor(target)) {
                const v = readSnapshotProp(snap, target, prop);
                if (v !== undefined) addEntry(`${target}.${prop}`, kf.t, v, kf.easing);
            }
        }
    }
    for (const key of Object.keys(tracks)) tracks[key].sort((a, b) => a.t - b.t);
    return tracks;
}

// -------- Sequencer --------

// Seconds a resumed loop takes to ease from where the interrupting one-shot left the object.
const DEFAULT_BLEND_BACK = 0;

class Sequencer extends EventTarget {
    constructor() {
        super();
        this.sequences = new Map();
        this.active = new Map();
        // Loops paused by a one-shot on the same object: loopId -> { runner, elapsed, by }.
        this.suspended = new Map();
        this.now = 0;
    }

    _emit(type, detail) {
        this.dispatchEvent(new CustomEvent(type, { detail }));
        this.dispatchEvent(new CustomEvent('change', { detail: { type, ...detail } }));
    }

    listSequences() { return Array.from(this.sequences.values()); }
    getSequence(id) { return this.sequences.get(id); }

    addSequence(spec = {}) {
        const id = spec.id || newId('seq');
        const seqLevelEasing = EASING_NAMES.includes(spec.easing) ? spec.easing : 'cubicInOut';

        // Normalize input: prefer new `tracks`; fall back to converting legacy `keyframes`.
        let tracks;
        if (spec.tracks && typeof spec.tracks === 'object') {
            tracks = {};
            for (const [key, entries] of Object.entries(spec.tracks)) {
                if (!Array.isArray(entries)) continue;
                const kind = propKindOf(key);
                const valid = entries.filter(e => e && Number.isFinite(e.t) && isValidTrackValue(kind, e.value));
                if (valid.length !== entries.length) {
                    console.warn(`Sequence "${spec.name || spec.id}": dropped ${entries.length - valid.length} malformed entr(y/ies) in ${key}`);
                }
                tracks[key] = valid
                    .map(e => {
                        const out = {
                            t: roundT(e.t),
                            value: deepClone(e.value),
                            easing: EASING_NAMES.includes(e.easing) ? e.easing : seqLevelEasing,
                            locked: !!e.locked
                        };
                        if (typeof e.binding === 'string' && e.binding !== 'static') out.binding = e.binding;
                        return out;
                    })
                    .sort((a, b) => a.t - b.t);
            }
        } else if (Array.isArray(spec.keyframes)) {
            const legacyKfs = spec.keyframes.map(k => ({
                t: k.t,
                snapshot: k.snapshot,
                easing: EASING_NAMES.includes(k.easing) ? k.easing : seqLevelEasing
            }));
            const targetsForLegacy = Array.isArray(spec.targets) ? spec.targets : (spec.target ? [spec.target] : []);
            tracks = legacyKeyframesToTracks(legacyKfs, targetsForLegacy);
        } else {
            tracks = {};
        }

        // Legacy `targets[]`/`target` collapsed to a single primary target for the UI.
        let target = spec.target;
        if (!target && Array.isArray(spec.targets) && spec.targets.length > 0) {
            target = spec.targets[0];
        }
        if (!target) {
            target = inferTargetsFromTracks(tracks)[0] || null;
        }
        const targets = target ? [target] : [];

        // Legacy `loop` via magic trigger entry.
        let triggers = Array.isArray(spec.triggers) ? [...spec.triggers] : [];
        let loop = !!spec.loop;
        if (triggers.includes('loop')) {
            loop = true;
            triggers = triggers.filter(t => t !== 'loop');
        }
        const stopTriggers = Array.isArray(spec.stopTriggers) ? [...spec.stopTriggers] : [];

        const normalized = {
            id,
            name: spec.name || `sequence_${this.sequences.size + 1}`,
            loop,
            // Loops only: what happens when a one-shot on the same object interrupts it.
            onInterrupt: spec.onInterrupt === 'stop' ? 'stop' : 'resume',
            // One-shots only: 'skip' = don't start when triggered while another one-shot is
            // already running on the same object (a loop still gets interrupted).
            whenBusy: spec.whenBusy === 'skip' ? 'skip' : 'interrupt',
            // Legacy "Then play" link; converted to an "Animation finished" trigger by
            // migrateChains() (triggers.js) right after loading, and no longer saved.
            chainTo: typeof spec.chainTo === 'string' && spec.chainTo ? spec.chainTo : null,
            blendBack: Number.isFinite(spec.blendBack) && spec.blendBack >= 0 ? spec.blendBack : DEFAULT_BLEND_BACK,
            triggers,
            stopTriggers,
            targets,
            tracks,
            keyframes: [] // populated by _rebuildKeyframes
        };
        // Seed empty tracks for every property of the sequence's targets so channel rows
        // always render (even before any keyframes are recorded, and after all are deleted).
        this._ensureTracksForTargets(normalized);
        this._rebuildKeyframes(normalized);
        this.sequences.set(id, normalized);
        this._emit('seq:add', { id, spec: normalized });
        return id;
    }

    _uniqueTimes(seq) {
        const set = new Set();
        for (const entries of Object.values(seq.tracks || {})) {
            for (const e of entries) set.add(roundT(e.t));
        }
        return [...set].sort((a, b) => a - b);
    }

    // Sampled per-track so the snapshot is complete even for sparse tracks — callers
    // (sidebar kf-detail, applySnapshotToRegistry) assume no missing fields.
    _synthesizeSnapshotAt(seq, t) {
        const snap = { lights: {}, slots: {}, assets: {}, liveCamera: null };
        for (const [trackKey, entries] of Object.entries(seq.tracks || {})) {
            if (entries.length === 0) continue;
            const value = this._sampleTrackAt(trackKey, entries, t);
            if (value === undefined) continue;
            const { target, prop } = splitTrackKey(trackKey);
            writeSnapshotProp(snap, target, prop, deepClone(value));
        }
        return snap;
    }

    // Returns the STORED value (not team-color-resolved) so round-trips through
    // updateKeyframe don't freeze a bound entry's fallback hex to the current team color.
    // Runtime resolution against team colors happens only in _tickSequence.
    _sampleTrackAt(trackKey, entries, t) {
        if (entries.length === 0) return undefined;
        if (entries.length === 1) return entries[0].value;
        let a = entries[0], b = entries[entries.length - 1];
        for (let i = 0; i < entries.length - 1; i++) {
            if (entries[i].t <= t && t <= entries[i + 1].t) {
                a = entries[i]; b = entries[i + 1]; break;
            }
        }
        if (t <= a.t) return a.value;
        if (t >= b.t) return b.value;
        const u = (t - a.t) / (b.t - a.t);
        const eased = ease(a.easing || 'cubicInOut', u);
        return interpolateTrackValue(propKindOf(trackKey), a.value, b.value, eased);
    }

    // Different tracks at the same t may have different easings; unified UI shows the first one.
    _pickEasingAt(seq, t) {
        for (const entries of Object.values(seq.tracks || {})) {
            const entry = entries.find(e => sameT(e.t, t));
            if (entry) return entry.easing || 'cubicInOut';
        }
        return 'cubicInOut';
    }

    // Preserves kf object identity for unchanged times so external refs (scrub-bar selection,
    // sidebar expansion) survive across mutations.
    _rebuildKeyframes(seq) {
        const existing = Array.isArray(seq.keyframes) ? seq.keyframes : [];
        const byT = new Map();
        for (const kf of existing) byT.set(roundT(kf.t), kf);

        const times = this._uniqueTimes(seq);
        const next = times.map(t => {
            const snap = this._synthesizeSnapshotAt(seq, t);
            const easing = this._pickEasingAt(seq, t);
            let kf = byT.get(t);
            if (kf) {
                kf.t = t;
                kf.snapshot = snap;
                kf.easing = easing;
                byT.delete(t);
            } else {
                kf = { t, snapshot: snap, easing };
            }
            return kf;
        });
        seq.keyframes = next;
    }

    effectiveDuration(seq) {
        if (!seq) return 0;
        let max = 0;
        for (const entries of Object.values(seq.tracks || {})) {
            for (const e of entries) if (e.t > max) max = e.t;
        }
        return max;
    }

    duplicateSequence(id) {
        const seq = this.sequences.get(id);
        if (!seq) return null;
        const clone = {
            name: `${seq.name}_copy`,
            loop: !!seq.loop,
            triggers: [...seq.triggers],
            stopTriggers: [...(seq.stopTriggers || [])],
            targets: [...seq.targets],
            tracks: deepClone(seq.tracks)
        };
        return this.addSequence(clone);
    }

    removeSequence(id) {
        if (!this.sequences.has(id)) return;
        this.stop(id);
        this.sequences.delete(id);
        this._emit('seq:remove', { id });
    }

    updateSequence(id, partial) {
        const cur = this.sequences.get(id);
        if (!cur) return;
        Object.assign(cur, partial);
        this._rebuildKeyframes(cur);
        this._emit('seq:update', { id, spec: cur });
    }

    // Retarget only within the same type family (light↔light, slot↔slot, asset↔asset).
    // Rewrites track keys and moves snapshot buckets so the sequence plays against the
    // new target with the exact same values.
    retargetSequence(id, newTarget) {
        const seq = this.sequences.get(id);
        if (!seq || !newTarget) return false;
        const oldTarget = seq.targets[0];
        if (!oldTarget || oldTarget === newTarget) return false;
        if (typeFamily(oldTarget) !== typeFamily(newTarget)) return false;

        const oldPrefix = oldTarget + '.';
        const newPrefix = newTarget + '.';
        const nextTracks = {};
        for (const [k, entries] of Object.entries(seq.tracks || {})) {
            const newKey = k.startsWith(oldPrefix) ? newPrefix + k.slice(oldPrefix.length) : k;
            nextTracks[newKey] = entries;
        }
        seq.tracks = nextTracks;
        seq.targets = [newTarget];

        for (const kf of seq.keyframes || []) {
            moveSnapshotBucket(kf.snapshot, oldTarget, newTarget);
        }

        this._rebuildKeyframes(seq);
        this._emit('seq:update', { id, spec: seq });
        return true;
    }

    _ensureTracksForTargets(seq) {
        for (const target of seq.targets) {
            for (const prop of propsFor(target)) {
                const key = `${target}.${prop}`;
                if (!seq.tracks[key]) seq.tracks[key] = [];
            }
        }
    }

    _upsertTrackEntry(entries, t, value, easing) {
        const rt = roundT(t);
        const idx = entries.findIndex(e => sameT(e.t, rt));
        if (idx >= 0) {
            entries[idx] = {
                t: rt,
                value: deepClone(value),
                easing: entries[idx].easing || easing,
                locked: !!entries[idx].locked
            };
        } else {
            entries.push({ t: rt, value: deepClone(value), easing, locked: false });
            entries.sort((a, b) => a.t - b.t);
        }
    }

    // Like captureSnapshot, but lights/assets are read from the scene so a key added at the
    // playhead matches what is shown. Slots (whose character models carry per-model offsets)
    // use the sequence's own interpolated value at t.
    _captureOnScreen(seq, t) {
        const snap = captureSnapshot(seq.targets);
        const sampled = this._synthesizeSnapshotAt(seq, t);
        for (const target of seq.targets) {
            if (target.startsWith('light:')) {
                const id = target.slice('light:'.length);
                const entry = registry.getLight(id);
                if (entry) snap.lights[id] = captureLightOnScreen(entry);
            } else if (target.startsWith('asset:')) {
                const id = target.slice('asset:'.length);
                const entry = registry.getAsset(id);
                if (entry) snap.assets[id] = captureAssetOnScreen(entry);
            } else if (target.startsWith('slot:')) {
                const id = target.slice('slot:'.length);
                if (sampled.slots[id]) snap.slots[id] = { ...snap.slots[id], ...sampled.slots[id] };
            }
        }
        return snap;
    }

    recordKeyframe(id, t, opts = {}) {
        const seq = this.sequences.get(id);
        if (!seq) return;
        this._ensureTracksForTargets(seq);
        const snapshot = opts.onScreen ? this._captureOnScreen(seq, t) : captureSnapshot(seq.targets);
        for (const [trackKey, entries] of Object.entries(seq.tracks)) {
            const { target, prop } = splitTrackKey(trackKey);
            const v = readSnapshotProp(snapshot, target, prop);
            if (v === undefined) continue;
            this._upsertTrackEntry(entries, t, v, 'cubicInOut');
        }
        this._rebuildKeyframes(seq);
        this._emit('seq:update', { id, spec: seq, recordedT: roundT(t) });
    }

    setKeyframeEasing(seqId, t, easing) {
        const seq = this.sequences.get(seqId);
        if (!seq || !EASING_NAMES.includes(easing)) return;
        let changed = false;
        for (const entries of Object.values(seq.tracks)) {
            for (const e of entries) if (sameT(e.t, t)) { e.easing = easing; changed = true; }
        }
        if (changed) {
            this._rebuildKeyframes(seq);
            this._emit('seq:update', { id: seqId, spec: seq });
        }
    }

    resetTarget(seqId, target) {
        const seq = this.sequences.get(seqId);
        if (!seq) return false;
        const props = propsFor(target);
        const values = {};
        for (const prop of props) {
            const entries = seq.tracks[`${target}.${prop}`];
            if (!entries || entries.length === 0) continue;
            values[prop] = deepClone(entries[0].value);
        }
        if (Object.keys(values).length === 0) return false;
        if (this.active.has(seqId)) {
            this.active.delete(seqId);
            this._emit('seq:stop', { id: seqId });
        }

        if (target === 'liveCamera') {
            registry.updateLiveCamera({
                position: values.position || [0, 0, 0],
                rotation: values.rotation || [0, 0, 0],
                fov: values.fov ?? 50,
                ...Object.fromEntries(LENS_PROPS.filter(k => values[k] != null).map(k => [k, values[k]]))
            });
            return true;
        }
        if (target.startsWith('light:')) {
            const id = target.slice('light:'.length);
            registry.updateLight(id, {
                intensity: values.intensity,
                color: values.color,
                position: values.position ? [...values.position] : undefined,
                target: values.target ? [...values.target] : undefined,
                extras: values.extras ? { ...values.extras } : undefined
            });
            return true;
        }
        if (target.startsWith('slot:')) {
            const id = target.slice('slot:'.length);
            registry.updateSlot(id, {
                position: values.position ? [...values.position] : [0, 0, 0],
                rotation: values.rotation ? [...values.rotation] : [0, 0, 0],
                scale: values.scale ? [...values.scale] : [1, 1, 1]
            });
            return true;
        }
        return false;
    }

    duplicateKeyframe(seqId, t) {
        const seq = this.sequences.get(seqId);
        if (!seq) return null;
        const rt = roundT(t);
        let hasAny = false;
        for (const entries of Object.values(seq.tracks)) {
            if (entries.some(e => sameT(e.t, rt))) { hasAny = true; break; }
        }
        if (!hasAny) return null;
        const newT = roundT(this.effectiveDuration(seq) + 1);
        for (const entries of Object.values(seq.tracks)) {
            const src = entries.find(e => sameT(e.t, rt));
            if (!src) continue;
            const dup = { t: newT, value: deepClone(src.value), easing: src.easing || 'cubicInOut' };
            if (src.binding && src.binding !== 'static') dup.binding = src.binding;
            entries.push(dup);
            entries.sort((a, b) => a.t - b.t);
        }
        this._rebuildKeyframes(seq);
        this._emit('seq:update', { id: seqId, spec: seq, recordedT: newT });
        return newT;
    }

    tracksAtTime(seq, t) {
        if (!seq?.tracks) return [];
        const rt = roundT(t);
        const out = [];
        for (const [trackKey, entries] of Object.entries(seq.tracks)) {
            if (entries.some(e => sameT(e.t, rt))) out.push(trackKey);
        }
        return out;
    }

    recordTrackEntry(seqId, trackKey, t, opts = {}) {
        const seq = this.sequences.get(seqId);
        if (!seq) return;
        const { target, prop } = splitTrackKey(trackKey);
        const snap = opts.onScreen ? this._captureOnScreen(seq, t) : captureSnapshot([target]);
        const value = readSnapshotProp(snap, target, prop);
        if (value === undefined) return;
        if (!seq.tracks[trackKey]) seq.tracks[trackKey] = [];
        this._upsertTrackEntry(seq.tracks[trackKey], t, value, 'cubicInOut');
        this._rebuildKeyframes(seq);
        this._emit('seq:update', { id: seqId, spec: seq });
    }

    setTrackEntry(seqId, trackKey, t, value, easing = 'cubicInOut') {
        const seq = this.sequences.get(seqId);
        if (!seq) return;
        if (!seq.tracks[trackKey]) seq.tracks[trackKey] = [];
        this._upsertTrackEntry(seq.tracks[trackKey], t, value, easing);
        this._rebuildKeyframes(seq);
        this._emit('seq:update', { id: seqId, spec: seq });
    }

    // `locked` is a UI hint — the sequencer's mutation methods don't enforce it, so
    // scripted operations remain unaffected.
    setTrackEntryLocked(seqId, trackKey, t, locked) {
        const seq = this.sequences.get(seqId);
        if (!seq || !seq.tracks[trackKey]) return;
        const entry = seq.tracks[trackKey].find(e => sameT(e.t, t));
        if (!entry) return;
        entry.locked = !!locked;
        this._rebuildKeyframes(seq);
        this._emit('seq:update', { id: seqId, spec: seq });
    }

    setTrackEntryValue(seqId, trackKey, t, value) {
        const seq = this.sequences.get(seqId);
        if (!seq || !seq.tracks[trackKey]) return;
        const entry = seq.tracks[trackKey].find(e => sameT(e.t, t));
        if (!entry) return;
        entry.value = deepClone(value);
        this._rebuildKeyframes(seq);
        this._emit('seq:update', { id: seqId, spec: seq });
    }

    setTrackEntryBinding(seqId, trackKey, t, binding) {
        const seq = this.sequences.get(seqId);
        if (!seq || !seq.tracks[trackKey]) return;
        const entry = seq.tracks[trackKey].find(e => sameT(e.t, t));
        if (!entry) return;
        entry.binding = binding || 'static';
        this._rebuildKeyframes(seq);
        this._emit('seq:update', { id: seqId, spec: seq });
    }

    setTrackEntryEasing(seqId, trackKey, t, easing) {
        const seq = this.sequences.get(seqId);
        if (!seq || !EASING_NAMES.includes(easing) || !seq.tracks[trackKey]) return;
        const entry = seq.tracks[trackKey].find(e => sameT(e.t, t));
        if (!entry) return;
        entry.easing = easing;
        this._rebuildKeyframes(seq);
        this._emit('seq:update', { id: seqId, spec: seq });
    }

    setTrackEntryTime(seqId, trackKey, oldT, newT) {
        const seq = this.sequences.get(seqId);
        if (!seq || !seq.tracks[trackKey]) return;
        const entry = seq.tracks[trackKey].find(e => sameT(e.t, oldT));
        if (!entry) return;
        const rn = roundT(Math.max(0, newT));
        if (!sameT(rn, oldT) && seq.tracks[trackKey].some(e => e !== entry && sameT(e.t, rn))) return false;
        entry.t = rn;
        seq.tracks[trackKey].sort((a, b) => a.t - b.t);
        this._rebuildKeyframes(seq);
        this._emit('seq:update', { id: seqId, spec: seq });
    }

    removeTrackEntry(seqId, trackKey, t) {
        const seq = this.sequences.get(seqId);
        if (!seq || !seq.tracks[trackKey]) return;
        const before = seq.tracks[trackKey].length;
        seq.tracks[trackKey] = seq.tracks[trackKey].filter(e => !sameT(e.t, t));
        if (seq.tracks[trackKey].length === before) return;
        this._rebuildKeyframes(seq);
        this._emit('seq:update', { id: seqId, spec: seq });
    }

    removeKeyframe(id, t) {
        const seq = this.sequences.get(id);
        if (!seq) return;
        let changed = false;
        for (const key of Object.keys(seq.tracks)) {
            const before = seq.tracks[key].length;
            seq.tracks[key] = seq.tracks[key].filter(e => !sameT(e.t, t));
            if (seq.tracks[key].length !== before) changed = true;
        }
        if (changed) {
            this._rebuildKeyframes(seq);
            this._emit('seq:update', { id, spec: seq });
        }
    }

    // Only writes back to tracks that already have an entry at t (preserves sparsity).
    updateKeyframe(seqId, t, mutator) {
        const seq = this.sequences.get(seqId);
        if (!seq) return;
        const rt = roundT(t);
        const snap = this._synthesizeSnapshotAt(seq, rt);
        mutator(snap);
        this._writeSnapshotToExistingTracks(seq, rt, snap);
        this._rebuildKeyframes(seq);
        this._emit('seq:update', { id: seqId, spec: seq });
    }

    // True when another keyframe already sits at newT, so moving oldT there would collide.
    _timeOccupied(seq, oldT, newT) {
        if (sameT(oldT, newT)) return false;
        return Object.values(seq.tracks).some(entries => entries.some(e => sameT(e.t, newT)));
    }

    _writeSnapshotToExistingTracks(seq, t, snap) {
        for (const [trackKey, entries] of Object.entries(seq.tracks)) {
            const entry = entries.find(e => sameT(e.t, t));
            // #13: locked entries are only changed by explicit per-entry edits.
            if (!entry || entry.locked) continue;
            const { target, prop } = splitTrackKey(trackKey);
            const v = readSnapshotProp(snap, target, prop);
            if (v !== undefined) entry.value = deepClone(v);
        }
    }

    setKeyframeTime(id, oldT, newT) {
        const seq = this.sequences.get(id);
        if (!seq) return;
        const rt = roundT(oldT), rn = roundT(Math.max(0, newT));
        if (this._timeOccupied(seq, rt, rn)) return false;
        let changed = false;
        for (const entries of Object.values(seq.tracks)) {
            for (const e of entries) if (sameT(e.t, rt)) { e.t = rn; changed = true; }
            entries.sort((a, b) => a.t - b.t);
        }
        if (changed) {
            this._rebuildKeyframes(seq);
            this._emit('seq:update', { id, spec: seq });
        }
    }

    updateKeyframeRef(id, kfRef, mutator) {
        const seq = this.sequences.get(id);
        if (!seq || seq.keyframes.indexOf(kfRef) < 0) return;
        const t = kfRef.t;
        mutator(kfRef.snapshot);
        this._writeSnapshotToExistingTracks(seq, t, kfRef.snapshot);
        this._rebuildKeyframes(seq);
        this._emit('seq:update', { id, spec: seq });
    }

    removeKeyframeRef(id, kfRef) {
        const seq = this.sequences.get(id);
        if (!seq || seq.keyframes.indexOf(kfRef) < 0) return;
        this.removeKeyframe(id, kfRef.t);
    }

    setKeyframeTimeRef(id, kfRef, newT) {
        const seq = this.sequences.get(id);
        if (!seq || seq.keyframes.indexOf(kfRef) < 0) return;
        const oldT = kfRef.t;
        const rn = roundT(Math.max(0, newT));
        if (this._timeOccupied(seq, oldT, rn)) return false;
        for (const entries of Object.values(seq.tracks)) {
            for (const e of entries) if (sameT(e.t, oldT)) e.t = rn;
            entries.sort((a, b) => a.t - b.t);
        }
        kfRef.t = rn; // preserve ref identity for the rebuild's byT lookup
        this._rebuildKeyframes(seq);
        this._emit('seq:update', { id, spec: seq });
    }

    setKeyframeEasingRef(id, kfRef, easing) {
        const seq = this.sequences.get(id);
        if (!seq || seq.keyframes.indexOf(kfRef) < 0) return;
        this.setKeyframeEasing(id, kfRef.t, easing);
    }

    play(id, opts = {}) {
        const seq = this.sequences.get(id);
        if (!seq) return;
        if ((seq.keyframes?.length ?? 0) < 1) {
            console.warn(`Sequence "${seq.name}" has no keyframes`);
            return;
        }
        // Wall clock, same base as the rAF timestamps update() receives. this.now only
        // advances while frames render, so it is stale when a trigger fires on a hidden page.
        const nowS = performance.now() / 1000;

        if (seq.whenBusy === 'skip' && !seq.loop && !opts.force) {
            for (const [otherId, other] of this.active) {
                if (otherId !== id && other.sequence.targets[0] === seq.targets[0] && !other.sequence.loop) return;
            }
        }

        // One object, one animation: whatever ran on this target is interrupted.
        this.suspended.delete(id);
        this.active.delete(id); // re-trigger moves it to the end of the map (applied last)
        for (const [otherId, other] of Array.from(this.active)) {
            if (other.sequence.targets[0] === seq.targets[0]) this._interrupt(otherId, other, seq, nowS);
        }

        this.active.set(id, {
            sequence: seq,
            startTime: nowS,
            iterationCount: opts.iterationCount ?? 1,
            iterationsDone: 0
        });
        this._emit('seq:play', { id });
    }

    // A loop interrupted by a one-shot waits (unless set to stop) and resumes when that one-shot
    // ends. Anything else is replaced. Loops waiting on a replaced one-shot now wait on the
    // newcomer, or stop if the newcomer is itself a loop.
    _interrupt(otherId, other, bySeq, nowS) {
        this.active.delete(otherId);
        const os = other.sequence;
        if (os.loop && !bySeq.loop && os.onInterrupt !== 'stop') {
            this.suspended.set(otherId, { runner: other, elapsed: nowS - other.startTime, by: bySeq.id });
        } else {
            this._emit('seq:stop', { id: otherId });
        }
        for (const [loopId, s] of Array.from(this.suspended)) {
            if (s.by !== otherId) continue;
            if (bySeq.loop) {
                this.suspended.delete(loopId);
                this._emit('seq:stop', { id: loopId });
            } else {
                s.by = bySeq.id;
            }
        }
    }

    // Called when a one-shot ends (or is stopped) at local time byT: resume the loops it paused,
    // from where they paused, easing out of the one-shot's last values.
    _resumeAfter(bySeq, byT, nowS) {
        for (const [loopId, s] of Array.from(this.suspended)) {
            if (s.by !== bySeq.id) continue;
            this.suspended.delete(loopId);
            const runner = s.runner;
            runner.startTime = nowS - s.elapsed;
            runner.blend = null;
            const dur = runner.sequence.blendBack ?? DEFAULT_BLEND_BACK;
            if (dur > 0) {
                const from = {};
                for (const [key, entries] of Object.entries(bySeq.tracks || {})) {
                    if (entries.length && runner.sequence.tracks?.[key]?.length) {
                        from[key] = this._sampleTrackAt(key, entries, byT);
                    }
                }
                if (Object.keys(from).length) runner.blend = { from, start: nowS, dur };
            }
            this.active.set(loopId, runner);
            this._emit('seq:play', { id: loopId });
        }
    }

    stop(id) {
        if (this.suspended.delete(id)) {
            this._emit('seq:stop', { id });
            return;
        }
        const runner = this.active.get(id);
        if (!runner) return;
        this.active.delete(id);
        // Freeze at whatever the last tick wrote — consistent with natural completion.
        this._emit('seq:stop', { id });
        const nowS = performance.now() / 1000;
        const duration = this.effectiveDuration(runner.sequence);
        const elapsed = Math.max(0, nowS - runner.startTime);
        this._resumeAfter(runner.sequence, duration > 0 ? Math.min(elapsed, duration) : 0, nowS);
    }

    stopAll() {
        // Clear waiting loops first so stopping their interrupter doesn't resume them.
        for (const id of Array.from(this.suspended.keys())) this.stop(id);
        for (const id of Array.from(this.active.keys())) this.stop(id);
    }

    // Paused loops count as playing: they will continue, and Stop should cancel them.
    isPlaying(id) {
        return this.active.has(id) || this.suspended.has(id);
    }

    update(seconds) {
        this.now = seconds;
        for (const [id, runner] of Array.from(this.active.entries())) {
            const seq = runner.sequence;
            const duration = this.effectiveDuration(seq);
            const elapsed = seconds - runner.startTime;

            if (duration <= 0) {
                this._tickSequence(seq, 0, runner);
                if (runner.iterationCount !== Infinity) {
                    this.active.delete(id);
                    this._emit('seq:stop', { id, reason: 'finished' });
                    this._resumeAfter(seq, 0, seconds);
                }
                continue;
            }

            const iterations = Math.floor(elapsed / duration);
            const localTime = elapsed % duration;

            if (runner.iterationCount !== Infinity && iterations >= runner.iterationCount) {
                this.active.delete(id);
                this._tickSequence(seq, duration, runner);
                this._emit('seq:stop', { id, reason: 'finished' });
                this._resumeAfter(seq, duration, seconds);
                continue;
            }

            this._tickSequence(seq, localTime, runner);
        }
    }

    sampleAt(id, t) {
        const seq = this.sequences.get(id);
        if (!seq || (seq.keyframes?.length ?? 0) === 0) return;
        if (this.active.has(id)) {
            this.active.delete(id);
            this._emit('seq:stop', { id });
        }
        const duration = this.effectiveDuration(seq);
        const clamped = duration > 0 ? Math.max(0, Math.min(t, duration)) : 0;
        this._tickSequence(seq, clamped);
        this._emit('seq:scrub', { id, t: clamped, duration });
    }

    _tickSequence(seq, t, runner = null) {
        // Blend-back after an interruption: ease from the interrupter's last values.
        const blend = runner?.blend;
        let k = 1;
        if (blend) {
            k = Math.min(1, Math.max(0, (this.now - blend.start) / blend.dur));
            if (k >= 1) runner.blend = null;
        }
        for (const [trackKey, entries] of Object.entries(seq.tracks || {})) {
            if (entries.length === 0) continue;
            const kind = propKindOf(trackKey);
            let value = this._effectiveValueAt(kind, entries, t);
            if (blend && k < 1 && blend.from[trackKey] !== undefined) {
                value = interpolateTrackValue(kind, blend.from[trackKey], value, ease('cubicInOut', k));
            }
            applyTrackValue(trackKey, value);
        }
    }

    // Like _sampleTrackAt, but resolves team-color bindings for playback.
    _effectiveValueAt(kind, entries, t) {
        if (entries.length === 1) return effectiveEntryValue(entries[0]);
        let a = entries[0], b = entries[entries.length - 1];
        for (let i = 0; i < entries.length - 1; i++) {
            if (entries[i].t <= t && t <= entries[i + 1].t) {
                a = entries[i];
                b = entries[i + 1];
                break;
            }
        }
        if (t <= a.t) return effectiveEntryValue(a);
        if (t >= b.t) return effectiveEntryValue(b);
        const u = (t - a.t) / (b.t - a.t);
        return interpolateTrackValue(kind, effectiveEntryValue(a), effectiveEntryValue(b), ease(a.easing || 'cubicInOut', u));
    }

    serialize() {
        return Array.from(this.sequences.values()).map(s => ({
            id: s.id,
            name: s.name,
            loop: !!s.loop,
            onInterrupt: s.onInterrupt || 'resume',
            whenBusy: s.whenBusy || 'interrupt',
            blendBack: s.blendBack ?? DEFAULT_BLEND_BACK,
            triggers: [...s.triggers],
            stopTriggers: [...(s.stopTriggers || [])],
            targets: [...s.targets],
            tracks: Object.fromEntries(
                Object.entries(s.tracks).map(([k, entries]) => [
                    k,
                    entries.map(e => {
                        const out = { t: e.t, value: deepClone(e.value), easing: e.easing || 'cubicInOut', locked: !!e.locked };
                        if (e.binding && e.binding !== 'static') out.binding = e.binding;
                        return out;
                    })
                ])
            ),
            // Legacy shape emitted alongside tracks so older readers can still recover data.
            keyframes: (s.keyframes || []).map(k => ({
                t: k.t,
                snapshot: deepClone(k.snapshot),
                easing: k.easing || 'cubicInOut'
            }))
        }));
    }

    hydrate(data) {
        this.stopAll();
        this.sequences.clear();
        if (!Array.isArray(data)) return;
        for (const spec of data) this.addSequence(spec);
    }
}

export const sequencer = new Sequencer();
