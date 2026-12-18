import { state as sceneState, hideDummyModels } from '../scene/loader.js';
import { state as characterState, loadCharacterModel, disposeCharacterData, invalidateSlot } from './loader.js';
import { playOutro } from './transitions.js';
import { fire, registerTrigger } from '../animation/triggers.js';
import { updateTeamColors } from '../state/teamColors.js';
import { registry } from '../editor/registry.js';
import { DEV, DEV_DATA } from '../config.js';
import { getEditorPreview, onEditorPreviewChange } from '../state/editorPreview.js';

const isWebContext = window.location.protocol.startsWith('http');
let lastFetchedData = null;
let lastHunterKey = null;
let lastSurvivorKeys = [null, null, null, null];
let lastHunterPicking = false;
let lastSurvivorPicking = [false, false, false, false];
let sceneLoadedFired = false;
let lastJson = null;

const pendingLoads = { hunter: null, survivors: [null, null, null, null] };
const requestedUrls = { hunter: null, survivors: [null, null, null, null] };

function cancelPending(slotKey) {
    if (slotKey === 'hunter') {
        if (pendingLoads.hunter) { clearTimeout(pendingLoads.hunter); pendingLoads.hunter = null; }
    } else {
        const i = parseInt(slotKey.split('_')[1]) - 1;
        if (pendingLoads.survivors[i]) { clearTimeout(pendingLoads.survivors[i]); pendingLoads.survivors[i] = null; }
    }
}

function scheduleLoad(slotKey, doLoad) {
    cancelPending(slotKey);
    const delayMs = (registry.getSlot(slotKey)?.pickDelay ?? 0) * 1000;
    if (delayMs <= 0) { doLoad(); return; }
    const timer = setTimeout(() => {
        if (slotKey === 'hunter') pendingLoads.hunter = null;
        else pendingLoads.survivors[parseInt(slotKey.split('_')[1]) - 1] = null;
        doLoad();
    }, delayMs);
    if (slotKey === 'hunter') pendingLoads.hunter = timer;
    else pendingLoads.survivors[parseInt(slotKey.split('_')[1]) - 1] = timer;
}

console.log('[Init] Hostname:', window.location.hostname);
console.log('[Init] Is web context:', isWebContext);

function characterKey(c) {
    if (!c || !c.hasModel) return null;
    return (c.modelPath || '') + (c.modelFile || '');
}

// ---------- Dev page preview (World tab > Editor preview) ----------

let lastHostData = null;
const EMPTY_SLOT = { name: '', hasModel: false };

// Per slot: the neo-bpsys pick when receiving picks and one is set, otherwise the sample
// character when enabled, otherwise empty.
function editorPicks() {
    const prefs = getEditorPreview();
    const host = prefs.receiveHostPicks ? lastHostData : null;
    const pick = (hostSlot, sample) => {
        if (hostSlot && hostSlot.hasModel) return hostSlot;
        const fallback = prefs.showDefaultCharacters ? sample : EMPTY_SLOT;
        return { ...fallback, isPicking: !!hostSlot?.isPicking };
    };
    const out = {
        hunter: pick(host?.hunter, DEV_DATA.hunter),
        survivors: [0, 1, 2, 3].map(i => pick(host?.survivors?.[i], DEV_DATA.survivors[i]))
    };
    if (host?.teams) out.teams = host.teams;
    if (host?.events) out.events = host.events;
    return out;
}

export function refreshEditorPicks() {
    if (DEV && window.loadCharactersJson) window.loadCharactersJson(editorPicks());
}

async function pollCharacterData() {
    if (!isWebContext) return;

    try {
        const response = await fetch('/api/characters');
        const data = await response.json();
        const dataStr = JSON.stringify(data);
        if (dataStr !== lastFetchedData) {
            lastFetchedData = dataStr;
            lastHostData = data;
            // The live page always shows exactly what neo-bpsys picked.
            if (DEV) refreshEditorPicks();
            else window.loadCharactersJson(data);
        }
    } catch (error) {
        console.error('Failed to fetch character data:', error);
    }
}

// Host-defined triggers. The host may add to its JSON:
//   "events": [{ "id": "ban_phase_started", "label": "Ban phase started", "group": "Match", "count": 3 }]
// Each entry is registered (so the editor offers it), and fires whenever `count` goes up. The
// first poll only records counts, so a page opened mid-match doesn't replay earlier events.
const hostEventCounts = new Map();
function handleHostEvents(list) {
    if (!Array.isArray(list)) return;
    for (const ev of list) {
        if (!ev || typeof ev.id !== 'string' || !/^[A-Za-z0-9_.:-]{1,64}$/.test(ev.id)) continue;
        registerTrigger({
            id: ev.id,
            group: typeof ev.group === 'string' && ev.group ? ev.group : 'host',
            label: typeof ev.label === 'string' ? ev.label : null
        });
        const count = Number(ev.count) || 0;
        const prev = hostEventCounts.get(ev.id);
        hostEventCounts.set(ev.id, count);
        if (prev !== undefined && count > prev) fire(ev.id, { host: true, count });
    }
}

function fireDiffEvents(jsonData) {
    const newHunterKey = characterKey(jsonData.hunter);
    if (newHunterKey !== lastHunterKey) {
        if (newHunterKey === null) {
            fire('hunter_deselected', {});
        } else if (lastHunterKey === null) {
            fire('hunter_selected', { name: jsonData.hunter?.name });
        } else {
            fire('hunter_changed', { name: jsonData.hunter?.name });
        }
    }
    lastHunterKey = newHunterKey;

    let anySelected = false;
    let anyChanged = false;
    let anyDeselected = false;
    const survivors = jsonData.survivors || [];
    for (let i = 0; i < 4; i++) {
        const survivor = survivors[i];
        const newKey = characterKey(survivor);
        if (newKey !== lastSurvivorKeys[i]) {
            if (newKey === null) {
                fire(`survivor_${i + 1}_deselected`, { index: i });
                anyDeselected = true;
            } else if (lastSurvivorKeys[i] === null) {
                fire(`survivor_${i + 1}_selected`, { index: i, name: survivor?.name });
                anySelected = true;
            } else {
                fire(`survivor_${i + 1}_changed`, { index: i, name: survivor?.name });
                anyChanged = true;
            }
        }
        lastSurvivorKeys[i] = newKey;
    }
    if (anySelected) fire('survivor_any_selected', {});
    if (anyChanged) fire('survivor_any_changed', {});
    if (anyDeselected) fire('survivor_any_deselected', {});

    const newHunterPicking = !!jsonData.hunter?.isPicking;
    if (newHunterPicking !== lastHunterPicking) {
        fire(newHunterPicking ? 'hunter_picking_started' : 'hunter_picking_ended',
             { name: jsonData.hunter?.name });
        lastHunterPicking = newHunterPicking;
    }

    let anyPickingStarted = false;
    let anyPickingEnded = false;
    for (let i = 0; i < 4; i++) {
        const newPicking = !!survivors[i]?.isPicking;
        if (newPicking !== lastSurvivorPicking[i]) {
            fire(`survivor_${i + 1}_${newPicking ? 'picking_started' : 'picking_ended'}`,
                 { index: i, name: survivors[i]?.name });
            if (newPicking) anyPickingStarted = true;
            else anyPickingEnded = true;
            lastSurvivorPicking[i] = newPicking;
        }
    }
    if (anyPickingStarted) fire('survivor_any_picking_started', {});
    if (anyPickingEnded) fire('survivor_any_picking_ended', {});
}

let resyncSlots = () => {};

export function resyncCharacterSlots() {
    resyncSlots();
}

export function setupCharacterAPI(scene) {
    window.loadCharactersJson = function(jsonData) {
        console.log('Received character data from backend:', jsonData);
        lastJson = jsonData;

        if (jsonData.teams) updateTeamColors(jsonData.teams);
        handleHostEvents(jsonData.events);

        // Fire triggers up-front so pickDelay only delays the model load, not the animation.
        fireDiffEvents(jsonData);

        applyPicksToSlots(jsonData);
    };

    // Loads/removes models so each slot shows its pick. A role without a slot in the Characters
    // tab has no position and counts as empty, so its character never shows.
    function applyPicksToSlots(jsonData) {
        if (sceneState.sceneLoaded) {
            hideDummyModels(sceneState.dummyModels);
        }

        const hunterTransform = sceneState.characterPositions.hunter;
        const survivorTransforms = sceneState.characterPositions.survivors;

        const hunterUrl = (hunterTransform && jsonData.hunter && jsonData.hunter.hasModel)
            ? jsonData.hunter.modelPath + jsonData.hunter.modelFile
            : null;

        if (hunterUrl !== requestedUrls.hunter) {
            requestedUrls.hunter = hunterUrl;
            cancelPending('hunter');
            invalidateSlot('hunter');
            if (characterState.loadedCharacters.hunter) {
                const outgoing = characterState.loadedCharacters.hunter;
                characterState.loadedCharacters.hunter = null;
                playOutro(outgoing.model).then(() => {
                    scene.remove(outgoing.model);
                    disposeCharacterData(outgoing);
                });
                console.log('Removed old hunter');
            }
            if (hunterUrl) {
                scheduleLoad('hunter', () => loadCharacterModel(
                    scene, hunterUrl, jsonData.hunter.name, hunterTransform, 'hunter', -1
                ));
            }
        } else if (hunterUrl) {
            console.log(`Hunter unchanged: ${jsonData.hunter.name}`);
        }

        if (jsonData.survivors && Array.isArray(jsonData.survivors)) {
            jsonData.survivors.forEach((survivor, index) => {
                if (index >= 4) return;

                const survivorUrl = (survivorTransforms[index] && survivor && survivor.hasModel)
                    ? survivor.modelPath + survivor.modelFile
                    : null;

                if (survivorUrl !== requestedUrls.survivors[index]) {
                    requestedUrls.survivors[index] = survivorUrl;
                    cancelPending(`survivor_${index + 1}`);
                    invalidateSlot('survivor', index);
                    if (characterState.loadedCharacters.survivors[index]) {
                        const outgoing = characterState.loadedCharacters.survivors[index];
                        characterState.loadedCharacters.survivors[index] = null;
                        playOutro(outgoing.model).then(() => {
                            scene.remove(outgoing.model);
                            disposeCharacterData(outgoing);
                        });
                        console.log(`Removed old survivor at position ${index}`);
                    }
                    if (survivorUrl) {
                        scheduleLoad(`survivor_${index + 1}`, () => loadCharacterModel(
                            scene, survivorUrl, survivor.name, survivorTransforms[index], 'survivor', index
                        ));
                    }
                } else if (survivorUrl) {
                    console.log(`Survivor ${index} unchanged: ${survivor.name}`);
                }
            });
        }

        for (let i = (jsonData.survivors?.length || 0); i < 4; i++) {
            requestedUrls.survivors[i] = null;
            cancelPending(`survivor_${i + 1}`);
            invalidateSlot('survivor', i);
            if (characterState.loadedCharacters.survivors[i]) {
                const outgoing = characterState.loadedCharacters.survivors[i];
                characterState.loadedCharacters.survivors[i] = null;
                playOutro(outgoing.model).then(() => {
                    scene.remove(outgoing.model);
                    disposeCharacterData(outgoing);
                });
                console.log(`Removed survivor at position ${i} (no longer in data)`);
            }
        }
    }

    // Slot added/removed in the Characters tab: show or hide that slot's current pick.
    resyncSlots = () => { if (lastJson) applyPicksToSlots(lastJson); };

    window.loadHunterFromJson = window.loadCharactersJson;
    if (DEV) onEditorPreviewChange(() => refreshEditorPicks());

    if (isWebContext) {
        console.log('[Init] Starting polling (every 1 second)');
        setInterval(pollCharacterData, 1000);
        pollCharacterData();
    } else {
        console.log('[Init] WebView2 context detected, polling disabled');
    }
}

// Fires scene_loaded plus "selected"/"picking started" for everything currently picked, as a fresh
// page load would. Used when the dev page switches to live: those triggers fired (and were
// ignored) while the editor had firing paused.
export function replayLiveTriggers() {
    lastHunterKey = null;
    lastSurvivorKeys = [null, null, null, null];
    lastHunterPicking = false;
    lastSurvivorPicking = [false, false, false, false];
    fire('scene_loaded', {});
    if (lastJson) fireDiffEvents(lastJson);
}

export function fireSceneLoaded() {
    if (sceneLoadedFired) return;
    sceneLoadedFired = true;
    fire('scene_loaded', {});
    fire('loop', {});
}
