import * as THREE from 'three';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { registry } from './registry.js';
import { renderLightsPanel } from './lightsPanel.js';
import { renderSlotsPanel } from './slotsPanel.js';
import { renderCameraPanel } from './cameraPanel.js';
import { renderAnimationsPanel, serializeCleanRegistry, isPreviewSerializeInProgress, consumeGizmoEdit, resetAnimationEditing, restoreAnimationEditing } from './animationsPanel.js';
import { renderWorldPanel } from './worldPanel.js';
import { renderAssetsPanel } from './assetsPanel.js';
import { saveSettings, getLastLoaded } from '../storage/settingsStorage.js';
import { sequencer } from '../animation/sequencer.js';
import { clipManager } from '../animation/clips.js';
import { setFiringAllowed } from '../animation/triggers.js';
import { initLightHelpers, setHelpersVisible } from './lightHelpers.js';
import { t, toggleLanguage } from '../i18n.js';
import { PLUGIN_VERSION } from '../config.js';
import { effectiveColor } from './colorBinding.js';
import { replayLiveTriggers } from '../characters/api.js';
import { applyRegistrySlotsToCharacterPositions } from '../scene/loader.js';
import { resetHistory, recordState, rebaseState, stepBack, stepForward, canUndo, canRedo, onHistoryChange } from './history.js';

let mode = 'live';
let editorCamera = null;
let liveCamera = null;
let cameraHelper = null;
let orbitControls = null;
let transformControls = null;
let transformHelper = null; // the gizmo visuals (scene object) since three r169
let selectedTargetId = null;
let proxyByKey = new Map();
let scene = null;

let autoSaveTimer = null;
const AUTO_SAVE_DELAY = 600;
// Serialized editor state as last written (or as loaded from disk). Saves that match it are skipped,
// so merely opening the editor or switching modes never rewrites settings.json.
let lastSavedJson = null;

export function getMode() {
    return mode;
}

export function getActiveCamera() {
    return mode === 'editor' ? editorCamera : liveCamera;
}

function updateProxyVisibility() {
    for (const [key, proxy] of proxyByKey) {
        proxy.visible = (mode === 'editor') && (selectedTargetId === key);
    }
}

export async function setMode(next) {
    if (mode === next) return;
    mode = next;
    const isEditor = mode === 'editor';
    if (orbitControls) orbitControls.enabled = isEditor;
    if (cameraHelper) cameraHelper.visible = isEditor;
    setHelpersVisible(isEditor);
    if (transformControls) {
        if (!isEditor) detachGizmo();
        transformHelper.visible = isEditor && !!selectedTargetId;
        transformControls.enabled = isEditor;
    }
    updateProxyVisibility();
    const panel = document.getElementById('editorPanel');
    if (panel) panel.style.display = isEditor ? 'flex' : 'none';
    const toggleBtn = document.getElementById('modeToggleBtn');
    if (toggleBtn) toggleBtn.textContent = isEditor ? t('topActions.switchToLive') : t('topActions.switchToEditor');

    // Editor mode pauses auto-trigger firing so authoring doesn't get overwritten.
    setFiringAllowed(!isEditor);
    if (isEditor) {
        // Stopped sequences freeze where they were; show the saved rest pose instead.
        registry.restoreRestPose();
        applyRegistrySlotsToCharacterPositions(registry);
    } else {
        replayLiveTriggers();
    }
}

function detachGizmo() {
    if (!transformControls) return;
    transformControls.detach();
    transformHelper.visible = false;
    selectedTargetId = null;
    updateProxyVisibility();
}

export function selectTarget(key) {
    if (!transformControls) return;
    selectedTargetId = key;
    if (!key) {
        detachGizmo();
        return;
    }

    if (key === 'liveCamera') {
        transformControls.attach(liveCamera);
        setGizmoMode('translate');
        transformHelper.visible = true;
        updateProxyVisibility();
        return;
    }

    if (key.startsWith('light-target:')) {
        const id = key.slice('light-target:'.length);
        const light = registry.getLight(id)?.threeObject;
        if (light?.target) {
            transformControls.attach(light.target);
            setGizmoMode('translate');
            transformHelper.visible = true;
        }
        updateProxyVisibility();
        return;
    }

    if (key.startsWith('light:')) {
        const id = key.slice('light:'.length);
        const light = registry.getLight(id)?.threeObject;
        if (light) {
            transformControls.attach(light);
            setGizmoMode('translate');
            transformHelper.visible = true;
        }
        updateProxyVisibility();
        return;
    }

    if (key.startsWith('slot:')) {
        const id = key.slice('slot:'.length);
        const proxy = ensureSlotProxy(id);
        if (proxy) {
            transformControls.attach(proxy);
            setGizmoMode('translate');
            transformHelper.visible = true;
        }
        updateProxyVisibility();
        return;
    }

    if (key.startsWith('asset:')) {
        const id = key.slice('asset:'.length);
        const root = registry.getAsset(id)?.root;
        if (root) {
            transformControls.attach(root);
            setGizmoMode('translate');
            transformHelper.visible = true;
        }
        updateProxyVisibility();
    }
}

function setGizmoMode(mode) {
    if (!transformControls) return;
    transformControls.setMode(mode);
}

function ensureSlotProxy(slotId) {
    const key = `slot:${slotId}`;
    let proxy = proxyByKey.get(key);
    const slot = registry.getSlot(slotId);
    if (!slot) return null;
    if (!proxy) {
        const geometry = new THREE.BoxGeometry(0.6, 1.8, 0.4);
        const material = new THREE.MeshBasicMaterial({
            color: 0xff9900,
            transparent: true,
            opacity: 0.35,
            wireframe: true
        });
        proxy = new THREE.Mesh(geometry, material);
        proxy.userData.slotId = slotId;
        proxy.visible = false;
        scene.add(proxy);
        proxyByKey.set(key, proxy);
    }
    proxy.position.set(...slot.position);
    proxy.rotation.set(...slot.rotation);
    proxy.scale.set(slot.scale[0], slot.scale[1], slot.scale[2]);
    return proxy;
}

function refreshSlotProxies() {
    for (const slot of registry.listSlots()) {
        const proxy = proxyByKey.get(`slot:${slot.id}`);
        if (proxy && !proxy.userData.previewPose) {
            proxy.position.set(...slot.position);
            proxy.rotation.set(...slot.rotation);
            proxy.scale.set(slot.scale[0], slot.scale[1], slot.scale[2]);
        }
    }
}

function disposeSlotProxies(removedId) {
    if (removedId) {
        const key = `slot:${removedId}`;
        const proxy = proxyByKey.get(key);
        if (proxy) {
            scene.remove(proxy);
            proxy.geometry.dispose();
            proxy.material.dispose();
            proxyByKey.delete(key);
        }
        if (selectedTargetId === key) detachGizmo();
    }
}

// Values the gizmo just changed, keyed like sequencer snapshot fields, for animation editing.
function gizmoEditValues() {
    const id = selectedTargetId;
    const vec = v => [v.x, v.y, v.z];
    const rot = r => [r.x, r.y, r.z];
    if (id === 'liveCamera') {
        return ['liveCamera', { position: vec(liveCamera.position), rotation: rot(liveCamera.rotation) }];
    }
    if (id.startsWith('light-target:')) {
        const lid = id.slice('light-target:'.length);
        const target = registry.getLight(lid)?.threeObject?.target;
        return target ? [`light:${lid}`, { target: vec(target.position) }] : null;
    }
    if (id.startsWith('light:')) {
        const light = registry.getLight(id.slice('light:'.length))?.threeObject;
        return light ? [id, { position: vec(light.position) }] : null;
    }
    if (id.startsWith('slot:')) {
        const proxy = proxyByKey.get(id);
        return proxy ? [id, { position: vec(proxy.position), rotation: rot(proxy.rotation), scale: vec(proxy.scale) }] : null;
    }
    if (id.startsWith('asset:')) {
        const root = registry.getAsset(id.slice('asset:'.length))?.root;
        return root ? [id, { position: vec(root.position), rotation: rot(root.rotation), scale: vec(root.scale) }] : null;
    }
    return null;
}

function routeGizmoEditToAnimation() {
    const edit = gizmoEditValues();
    if (!edit || !consumeGizmoEdit(edit[0], edit[1])) return false;
    cameraHelper && cameraHelper.update();
    return true;
}

// Places a slot's gizmo proxy at a keyframe pose while it is previewed (null = back to rest).
export function poseSlotProxy(slotId, vals) {
    const proxy = ensureSlotProxy(slotId);
    if (!proxy) return;
    proxy.userData.previewPose = !!vals;
    if (!vals) return;
    if (vals.position) proxy.position.set(...vals.position);
    if (vals.rotation) proxy.rotation.set(...vals.rotation);
    if (vals.scale) proxy.scale.set(...vals.scale);
}

function wireGizmoTransforms() {
    // 'objectChange' fires ONLY when the attached object is modified by the gizmo itself.
    // Using plain 'change' would also fire when sampleAt/playback moves the object externally,
    // causing the scrub-bar write-back to overwrite selected keyframes with interpolated values.
    transformControls.addEventListener('objectChange', () => {
        if (!selectedTargetId) return;
        if (routeGizmoEditToAnimation()) return;
        if (selectedTargetId === 'liveCamera') {
            registry.updateLiveCamera({
                position: [liveCamera.position.x, liveCamera.position.y, liveCamera.position.z],
                rotation: [liveCamera.rotation.x, liveCamera.rotation.y, liveCamera.rotation.z]
            });
            cameraHelper && cameraHelper.update();
            return;
        }
        if (selectedTargetId.startsWith('light-target:')) {
            const id = selectedTargetId.slice('light-target:'.length);
            const entry = registry.getLight(id);
            if (entry?.threeObject?.target) {
                const p = entry.threeObject.target.position;
                registry.updateLight(id, { target: [p.x, p.y, p.z] });
            }
            return;
        }
        if (selectedTargetId.startsWith('light:')) {
            const id = selectedTargetId.slice('light:'.length);
            const entry = registry.getLight(id);
            if (entry) {
                const pos = entry.threeObject.position;
                registry.updateLight(id, { position: [pos.x, pos.y, pos.z] }, { trackSpotTarget: true });
            }
            return;
        }
        if (selectedTargetId.startsWith('slot:')) {
            const id = selectedTargetId.slice('slot:'.length);
            const proxy = proxyByKey.get(selectedTargetId);
            if (proxy) {
                // Slots scale uniformly — take the axis the user is dragging.
                if (transformControls.mode === 'scale') {
                    const axis = transformControls.axis;
                    let u = proxy.scale.x;
                    if (axis === 'Y') u = proxy.scale.y;
                    else if (axis === 'Z') u = proxy.scale.z;
                    proxy.scale.set(u, u, u);
                }
                registry.updateSlot(id, {
                    position: [proxy.position.x, proxy.position.y, proxy.position.z],
                    rotation: [proxy.rotation.x, proxy.rotation.y, proxy.rotation.z],
                    scale: [proxy.scale.x, proxy.scale.y, proxy.scale.z]
                });
            }
            return;
        }
        if (selectedTargetId.startsWith('asset:')) {
            const id = selectedTargetId.slice('asset:'.length);
            const root = registry.getAsset(id)?.root;
            if (root) {
                registry.updateAsset(id, {
                    position: [root.position.x, root.position.y, root.position.z],
                    rotation: [root.rotation.x, root.rotation.y, root.rotation.z],
                    scale: [root.scale.x, root.scale.y, root.scale.z]
                });
            }
        }
    });
}

function setIfNotFocused(el, value) {
    if (!el) return;
    if (document.activeElement === el) return;
    if (el.type === 'checkbox') {
        el.checked = !!value;
    } else if (el.type === 'color') {
        el.value = typeof value === 'string' ? value : '#ffffff';
    } else {
        el.value = value;
    }
}

function syncPanelInputs(detail) {
    if (!detail) return;
    if (detail.type === 'lights:update') {
        const spec = detail.spec;
        const row = document.querySelector(`.tab-pane[data-tab="lights"] .editor-row[data-id="${spec.id}"]`);
        if (!row) return;
        setIfNotFocused(row.querySelector('.intensity-input'), spec.intensity);
        const ival = row.querySelector('.intensity-value');
        if (ival) ival.textContent = (spec.intensity ?? 0).toFixed(2);
        setIfNotFocused(row.querySelector('.color-input'), effectiveColor(spec.color, spec.colorBinding));
        const groundEl = row.querySelector('.ground-input');
        if (groundEl) setIfNotFocused(groundEl, effectiveColor(spec.groundColor, spec.groundColorBinding));
        setIfNotFocused(row.querySelector('.pos-x'), spec.position[0]);
        setIfNotFocused(row.querySelector('.pos-y'), spec.position[1]);
        setIfNotFocused(row.querySelector('.pos-z'), spec.position[2]);
        setIfNotFocused(row.querySelector('.tgt-x'), spec.target[0]);
        setIfNotFocused(row.querySelector('.tgt-y'), spec.target[1]);
        setIfNotFocused(row.querySelector('.tgt-z'), spec.target[2]);
        setIfNotFocused(row.querySelector('.shadow-input'), spec.castShadow);
        return;
    }
    if (detail.type === 'slots:update') {
        const spec = detail.spec;
        const row = document.querySelector(`.tab-pane[data-tab="slots"] .editor-row[data-id="${spec.id}"]`);
        if (!row) return;
        setIfNotFocused(row.querySelector('.pos-x'), spec.position[0]);
        setIfNotFocused(row.querySelector('.pos-y'), spec.position[1]);
        setIfNotFocused(row.querySelector('.pos-z'), spec.position[2]);
        setIfNotFocused(row.querySelector('.rot-x'), spec.rotation[0]);
        setIfNotFocused(row.querySelector('.rot-y'), spec.rotation[1]);
        setIfNotFocused(row.querySelector('.rot-z'), spec.rotation[2]);
        setIfNotFocused(row.querySelector('.scl-uniform'), spec.scale[0]);
        return;
    }
    if (detail.type === 'assets:update') {
        const spec = detail.spec;
        const row = document.querySelector(`.tab-pane[data-tab="assets"] .editor-row[data-id="${spec.id}"]`);
        if (!row) return;
        const RAD2DEG = 180 / Math.PI;
        setIfNotFocused(row.querySelector('.pos-x'), spec.position[0]);
        setIfNotFocused(row.querySelector('.pos-y'), spec.position[1]);
        setIfNotFocused(row.querySelector('.pos-z'), spec.position[2]);
        setIfNotFocused(row.querySelector('.rot-x'), (spec.rotation[0] * RAD2DEG).toFixed(1));
        setIfNotFocused(row.querySelector('.rot-y'), (spec.rotation[1] * RAD2DEG).toFixed(1));
        setIfNotFocused(row.querySelector('.rot-z'), (spec.rotation[2] * RAD2DEG).toFixed(1));
        setIfNotFocused(row.querySelector('.scl-x'), spec.scale[0]);
        setIfNotFocused(row.querySelector('.scl-y'), spec.scale[1]);
        setIfNotFocused(row.querySelector('.scl-z'), spec.scale[2]);
        setIfNotFocused(row.querySelector('.opacity-input'), spec.opacity ?? 1);
        const opv = row.querySelector('.opacity-value');
        if (opv) opv.textContent = `${((spec.opacity ?? 1) * 100).toFixed(0)}%`;
        return;
    }
    if (detail.type === 'liveCamera:update') {
        const spec = detail.spec;
        const pane = document.querySelector('.tab-pane[data-tab="cameras"]');
        if (!pane) return;
        const RAD2DEG = 180 / Math.PI;
        setIfNotFocused(pane.querySelector('#liveCamX'), spec.position[0]);
        setIfNotFocused(pane.querySelector('#liveCamY'), spec.position[1]);
        setIfNotFocused(pane.querySelector('#liveCamZ'), spec.position[2]);
        setIfNotFocused(pane.querySelector('#liveCamRX'), (spec.rotation[0] * RAD2DEG).toFixed(2));
        setIfNotFocused(pane.querySelector('#liveCamRY'), (spec.rotation[1] * RAD2DEG).toFixed(2));
        setIfNotFocused(pane.querySelector('#liveCamRZ'), (spec.rotation[2] * RAD2DEG).toFixed(2));
        setIfNotFocused(pane.querySelector('#liveCamFov'), spec.fov);
        const fovLabel = pane.querySelector('#liveCamFovValue');
        if (fovLabel) fovLabel.textContent = `${spec.fov}°`;
    }
}

// ---------- Undo / redo ----------

const HISTORY_DELAY = 350; // edits settling within this window (slider drags, gizmo drags) = one step
let historyTimer = null;
let historyHasUserEdit = false;
let restoringHistory = false;

function scheduleHistory(userEdit = true) {
    if (restoringHistory) return;
    if (userEdit) historyHasUserEdit = true;
    clearTimeout(historyTimer);
    historyTimer = setTimeout(flushHistory, HISTORY_DELAY);
}

function flushHistory() {
    if (historyTimer === null) return;
    clearTimeout(historyTimer);
    historyTimer = null;
    const json = JSON.stringify(serializeEditorState());
    if (historyHasUserEdit) recordState(json);
    else rebaseState(json);
    historyHasUserEdit = false;
}

function applyHistoryState(json) {
    if (!json) return;
    const data = JSON.parse(json);
    restoringHistory = true;
    let animEditing = null;
    try {
        detachGizmo();
        animEditing = resetAnimationEditing();
        registry.restore(data);
        sequencer.hydrate(Array.isArray(data.sequences) ? data.sequences : []);
        clipManager.hydrate(data.clips || {});
    } finally {
        restoringHistory = false;
    }
    renderLightsPanel();
    renderSlotsPanel();
    renderCameraPanel();
    renderWorldPanel();
    renderAssetsPanel();
    renderAnimationsPanel();
    restoreAnimationEditing(animEditing);
    scheduleAutoSave();
}

function undo() {
    flushHistory(); // an edit still settling becomes its own step first
    applyHistoryState(stepBack());
}

function redo() {
    flushHistory();
    applyHistoryState(stepForward());
}

function updateHistoryButtons() {
    const u = document.getElementById('undoBtn');
    const r = document.getElementById('redoBtn');
    if (u) u.disabled = !canUndo();
    if (r) r.disabled = !canRedo();
}

function scheduleAutoSave() {
    setSaveStatus('pending');
    clearTimeout(autoSaveTimer);
    autoSaveTimer = setTimeout(() => {
        saveEditorState({ silent: true });
    }, AUTO_SAVE_DELAY);
}

function buildHeader(panel) {
    const header = document.createElement('div');
    header.className = 'editor-header';
    header.innerHTML = `
        <h3>${t('header.title')}<span class="editor-header-version">v${PLUGIN_VERSION}</span></h3>
        <div class="editor-actions">
            <button id="gizmoTranslate" class="gizmo-btn" title="${t('header.translateTitle')}">✥</button>
            <button id="gizmoRotate" class="gizmo-btn" title="${t('header.rotateTitle')}">↻</button>
            <button id="gizmoScale" class="gizmo-btn" title="${t('header.scaleTitle')}">⤢</button>
            <button id="gizmoDetach" class="gizmo-btn" title="${t('header.deselectTitle')}">×</button>
            <span class="header-sep"></span>
            <button id="undoBtn" class="gizmo-btn" title="${t('header.undoTitle')}" disabled>↶</button>
            <button id="redoBtn" class="gizmo-btn" title="${t('header.redoTitle')}" disabled>↷</button>
            <button id="saveAllBtn" data-state="saved" title="${t('header.status.saved')}"><svg class="save-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M2 1h9.6L15 4.4V14a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1zm2 1.5V6h7V2.5H4zM8 9a2 2 0 1 0 0 4 2 2 0 0 0 0-4z"/></svg><span class="save-badge"></span></button>
        </div>
    `;
    panel.appendChild(header);

    header.querySelector('#gizmoTranslate').onclick = () => setGizmoMode('translate');
    header.querySelector('#gizmoRotate').onclick = () => setGizmoMode('rotate');
    header.querySelector('#gizmoScale').onclick = () => setGizmoMode('scale');
    header.querySelector('#gizmoDetach').onclick = () => detachGizmo();
    header.querySelector('#saveAllBtn').onclick = () => saveEditorState({ force: true });
    header.querySelector('#undoBtn').onclick = () => undo();
    header.querySelector('#redoBtn').onclick = () => redo();
}

function wireTopActions() {
    const langBtn = document.getElementById('langToggleBtn');
    if (langBtn) {
        langBtn.textContent = t('topActions.langToggle');
        langBtn.onclick = () => toggleLanguage();
    }
}

function buildTabs(panel) {
    const tabs = document.createElement('div');
    tabs.className = 'editor-tabs';
    tabs.innerHTML = `
        <button class="tab-btn active" data-tab="assets">${t('tabs.assets')}</button>
        <button class="tab-btn" data-tab="lights">${t('tabs.lights')}</button>
        <button class="tab-btn" data-tab="slots">${t('tabs.characters')}</button>
        <button class="tab-btn" data-tab="cameras">${t('tabs.cameras')}</button>
        <button class="tab-btn" data-tab="world">${t('tabs.world')}</button>
        <button class="tab-btn" data-tab="animations">${t('tabs.animations')}</button>
    `;
    panel.appendChild(tabs);

    const tabContent = document.createElement('div');
    tabContent.className = 'editor-tab-content';
    tabContent.innerHTML = `
        <div class="tab-pane active" data-tab="assets"></div>
        <div class="tab-pane" data-tab="lights"></div>
        <div class="tab-pane" data-tab="slots"></div>
        <div class="tab-pane" data-tab="cameras"></div>
        <div class="tab-pane" data-tab="world"></div>
        <div class="tab-pane" data-tab="animations"></div>
    `;
    panel.appendChild(tabContent);

    tabs.querySelectorAll('.tab-btn').forEach(btn => {
        btn.onclick = () => {
            tabs.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            tabContent.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
            tabContent.querySelector(`.tab-pane[data-tab="${btn.dataset.tab}"]`).classList.add('active');
        };
    });
}

function serializeEditorState() {
    // Use the clean serializer so an active keyframe preview doesn't bake itself into the
    // static registry values.
    return {
        ...serializeCleanRegistry(),
        sequences: sequencer.serialize(),
        clips: clipManager.serialize()
    };
}

// Save icon states: saved, pending (edit not written yet), saving, error. Autosave stays on;
// the asterisk only shows while a change is on its way to disk.
function setSaveStatus(state) {
    const el = document.getElementById('saveAllBtn');
    if (!el) return;
    el.dataset.state = state;
    el.title = `${t(`header.status.${state}`)} (Ctrl+S)`;
}

async function saveEditorState(opts = {}) {
    const editor = serializeEditorState();
    const json = JSON.stringify(editor);
    if (!opts.force && json === lastSavedJson) {
        setSaveStatus('saved');
        return;
    }
    setSaveStatus('saving');
    const ok = await saveSettings({ editor });
    if (ok) lastSavedJson = json;
    setSaveStatus(ok ? 'saved' : 'error');
}

// Opens the editor view where the broadcast camera is, orbiting around what it looks at.
function matchEditorCameraToLive() {
    editorCamera.position.copy(liveCamera.position);
    editorCamera.quaternion.copy(liveCamera.quaternion);
    editorCamera.fov = liveCamera.fov;
    editorCamera.updateProjectionMatrix();
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(liveCamera.quaternion);
    let distance = 10;
    const hunter = registry.getSlot('hunter');
    if (hunter) {
        const along = new THREE.Vector3(...hunter.position).sub(liveCamera.position).dot(forward);
        if (along > 0.5) distance = along;
    }
    orbitControls.target.copy(liveCamera.position).addScaledVector(forward, distance);
    // Step back a little so the live camera's frustum helper frames the shot instead of
    // slicing through the middle of the view.
    editorCamera.position.addScaledVector(forward, -distance * 0.3);
    orbitControls.update();
}

export async function initEditor({ scene: sceneRef, editorCamera: ec, liveCamera: lc, orbitControls: oc, cameraHelper: ch, canvas }) {
    scene = sceneRef;
    editorCamera = ec;
    liveCamera = lc;
    orbitControls = oc;
    cameraHelper = ch;

    transformControls = new TransformControls(editorCamera, canvas);
    transformControls.addEventListener('dragging-changed', (e) => {
        orbitControls.enabled = !e.value;
    });
    transformHelper = transformControls.getHelper();
    scene.add(transformHelper);
    wireGizmoTransforms();

    initLightHelpers(scene);

    const toggleBtn = document.getElementById('modeToggleBtn');
    if (toggleBtn) {
        toggleBtn.onclick = () => setMode(mode === 'editor' ? 'live' : 'editor');
    }

    const panel = document.getElementById('editorPanel');
    panel.innerHTML = '';
    buildHeader(panel);
    buildTabs(panel);
    wireTopActions();

    renderAssetsPanel();
    renderLightsPanel();
    renderSlotsPanel();
    renderCameraPanel();
    renderWorldPanel();
    renderAnimationsPanel();

    // Re-render only on add/remove — update events would steal focus from inputs being typed into.
    registry.addEventListener('lights:add', () => renderLightsPanel());
    registry.addEventListener('lights:remove', () => renderLightsPanel());
    registry.addEventListener('slots:add', () => renderSlotsPanel());
    registry.addEventListener('slots:remove', () => renderSlotsPanel());
    registry.addEventListener('assets:add', () => renderAssetsPanel());
    registry.addEventListener('assets:remove', () => renderAssetsPanel());
    registry.addEventListener('assets:loaded', () => renderAssetsPanel());

    registry.addEventListener('change', (e) => {
        refreshSlotProxies();
        // Skip during a preview-restore/reapply pass — the mutations there aren't user edits.
        if (!isPreviewSerializeInProgress()) scheduleAutoSave();
        const type = e.detail?.type;
        // An asset finishing its download isn't an edit; anything else is.
        scheduleHistory(type !== 'assets:loaded');
        if (type === 'lights:update' || type === 'slots:update' || type === 'liveCamera:update' || type === 'assets:update') {
            syncPanelInputs(e.detail);
        }
    });
    registry.addEventListener('slots:remove', (e) => disposeSlotProxies(e.detail.id));
    registry.addEventListener('lights:remove', (e) => {
        if (selectedTargetId === `light:${e.detail.id}` || selectedTargetId === `light-target:${e.detail.id}`) detachGizmo();
    });
    registry.addEventListener('assets:remove', (e) => {
        if (selectedTargetId === `asset:${e.detail.id}`) detachGizmo();
    });

    // Skip re-render when focus is inside the animations pane to avoid yanking it from inputs.
    const rerenderIfSafe = () => {
        const pane = document.querySelector('.tab-pane[data-tab="animations"]');
        if (!pane || !pane.contains(document.activeElement)) {
            renderAnimationsPanel();
        }
    };
    sequencer.addEventListener('seq:add', () => { renderAnimationsPanel(); scheduleAutoSave(); scheduleHistory(); });
    sequencer.addEventListener('seq:remove', () => { renderAnimationsPanel(); scheduleAutoSave(); scheduleHistory(); });
    sequencer.addEventListener('seq:update', () => { rerenderIfSafe(); scheduleAutoSave(); scheduleHistory(); });
    sequencer.addEventListener('seq:play', () => rerenderIfSafe());
    sequencer.addEventListener('seq:stop', () => rerenderIfSafe());

    clipManager.addEventListener('clip:update', () => { rerenderIfSafe(); scheduleAutoSave(); scheduleHistory(); });
    // Clips registering after an asset loads change the snapshot without being an edit.
    clipManager.addEventListener('source:add', () => scheduleHistory(false));
    clipManager.addEventListener('source:remove', () => scheduleHistory(false));
    clipManager.addEventListener('clip:play', () => rerenderIfSafe());
    clipManager.addEventListener('clip:stop', () => rerenderIfSafe());

    window.addEventListener('keydown', (e) => {
        if (mode !== 'editor') return;
        const ctrl = e.ctrlKey || e.metaKey;
        if (ctrl) {
            // Text fields keep the browser's own undo; everything else is scene undo.
            const typing = e.target.matches?.('input[type="text"], input:not([type]), textarea, [contenteditable="true"]');
            const key = e.key.toLowerCase();
            if (key === 's') { e.preventDefault(); saveEditorState({ force: true }); return; }
            if (!typing && key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
            if (!typing && (key === 'y' || (key === 'z' && e.shiftKey))) { e.preventDefault(); redo(); return; }
        }
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
        if (e.key === 'w') setGizmoMode('translate');
        if (e.key === 'e') setGizmoMode('rotate');
        if (e.key === 'r') setGizmoMode('scale');
        if (e.key === 'Escape') detachGizmo();
    });

    matchEditorCameraToLive();
    await setMode('editor');
    // Baseline is the file as loaded: assets/clips finish loading after this point, and they
    // would otherwise make the first autosave look like a change.
    const loaded = getLastLoaded()?.editor;
    lastSavedJson = JSON.stringify(loaded ?? serializeEditorState());
    setSaveStatus('saved');
    onHistoryChange(updateHistoryButtons);
    resetHistory(JSON.stringify(serializeEditorState()));
}
