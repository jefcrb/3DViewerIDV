import { registry, LENS_DEFAULTS, LENS_MODES } from './registry.js';
import { selectTarget } from './editorMode.js';
import { t } from '../i18n.js';
import { linkedAnimationsHtml } from './linkedAnimations.js';

let editorCameraRef = null;

export function setEditorCameraRef(cam) {
    editorCameraRef = cam;
}

export function getEditorCameraRef() {
    return editorCameraRef;
}

const RAD2DEG = 180 / Math.PI;
const DEG2RAD = Math.PI / 180;

function asDeg(rad) { return (rad * RAD2DEG).toFixed(2); }
function fromDeg(deg) { return parseFloat(deg) * DEG2RAD; }

export function renderCameraPanel() {
    const pane = document.querySelector('.tab-pane[data-tab="cameras"]');
    if (!pane) return;
    const spec = registry.liveCamera;
    pane.innerHTML = `
        <div class="editor-row cam-basic">
            <div class="row-head">
                <strong>${t('cameras.live')}</strong>
                <button id="liveCamSelect" class="select-btn" title="${t('cameras.attachGizmo')}">⊕</button>
            </div>
            <div class="row-body">
                <label>${t('cameras.position')}
                    <input type="number" step="0.1" value="${spec.position[0]}" id="liveCamX">
                    <input type="number" step="0.1" value="${spec.position[1]}" id="liveCamY">
                    <input type="number" step="0.1" value="${spec.position[2]}" id="liveCamZ">
                </label>
                <label>${t('cameras.rotationDeg')}
                    <input type="number" step="1" value="${asDeg(spec.rotation[0])}" id="liveCamRX">
                    <input type="number" step="1" value="${asDeg(spec.rotation[1])}" id="liveCamRY">
                    <input type="number" step="1" value="${asDeg(spec.rotation[2])}" id="liveCamRZ">
                </label>
                <label class="slider-row">${t('cameras.fov')}
                    <input type="range" min="10" max="120" step="1" value="${spec.fov}" id="liveCamFov">
                    <span id="liveCamFovValue">${spec.fov}°</span>
                </label>
                <div class="button-row">
                    <button id="liveCamSnap">${t('cameras.snap')}</button>
                </div>
            </div>
            ${linkedAnimationsHtml('liveCamera')}
        </div>
        ${lensHtml(spec)}
    `;

    pane.querySelector('#liveCamSelect').onclick = () => selectTarget('liveCamera');

    pane.querySelector('#liveCamSnap').onclick = () => {
        if (!editorCameraRef) return;
        const pos = editorCameraRef.position;
        const rot = editorCameraRef.rotation;
        registry.updateLiveCamera({
            position: [pos.x, pos.y, pos.z],
            rotation: [rot.x, rot.y, rot.z],
            fov: editorCameraRef.fov
        });
    };

    const collectAndApply = () => {
        registry.updateLiveCamera({
            position: [
                parseFloat(pane.querySelector('#liveCamX').value),
                parseFloat(pane.querySelector('#liveCamY').value),
                parseFloat(pane.querySelector('#liveCamZ').value)
            ],
            rotation: [
                fromDeg(pane.querySelector('#liveCamRX').value),
                fromDeg(pane.querySelector('#liveCamRY').value),
                fromDeg(pane.querySelector('#liveCamRZ').value)
            ],
            fov: parseFloat(pane.querySelector('#liveCamFov').value)
        });
        pane.querySelector('#liveCamFovValue').textContent = `${pane.querySelector('#liveCamFov').value}°`;
    };

    pane.querySelectorAll('.cam-basic input').forEach(el => {
        el.oninput = collectAndApply;
    });
    wireLens(pane);
}

// Options for the focus subject: the character line-up, each slot, lights and assets.
function focusTargetOptions(current) {
    const opts = [['characters', t('cameras.focusCharacters')]];
    for (const s of registry.listSlots()) opts.push([`slot:${s.id}`, `${t('cameras.focusSlot')}: ${s.role}`]);
    for (const l of registry.listLights()) opts.push([`light:${l.id}`, `${t('cameras.focusLight')}: ${l.name || l.id}`]);
    for (const a of registry.listAssets()) opts.push([`asset:${a.id}`, `${t('cameras.focusAsset')}: ${a.name || a.id}`]);
    if (!opts.some(([v]) => v === current)) opts.push([current, current]);
    return opts.map(([v, label]) => `<option value="${v}" ${v === current ? 'selected' : ''}>${label}</option>`).join('');
}

function lensHtml(spec) {
    const dofOn = (registry.world.postFx || []).some(f => f.type === 'depthOfField' && f.enabled !== false);
    const blur = spec.dofBlur ?? LENS_DEFAULTS.dofBlur;
    const mode = spec.dofMode || LENS_DEFAULTS.dofMode;
    return `
        <div class="editor-row cam-lens">
            <div class="row-head"><strong>${t('cameras.lens')}</strong></div>
            <div class="row-body">
                <label><input type="checkbox" id="lensDofOn" ${dofOn ? 'checked' : ''}> ${t('cameras.dofEnabled')}</label>
                ${dofOn ? `
                <label class="slider-row">${t('cameras.dofBlur')}
                    <input type="range" id="lensBlur" min="0" max="24" step="0.5" value="${blur}">
                    <span id="lensBlurValue">${Number(blur).toFixed(1)}</span>
                </label>
                <label>${t('cameras.dofMode')}
                    <select id="lensMode">${LENS_MODES.map(m => `<option value="${m}" ${m === mode ? 'selected' : ''}>${t('cameras.dofMode_' + m)}</option>`).join('')}</select>
                </label>
                ${mode === 'fixed' ? `<label>${t('cameras.dofFocus')}
                    <input type="number" id="lensFocus" min="0.1" step="0.5" value="${spec.dofFocus ?? LENS_DEFAULTS.dofFocus}">
                </label>` : ''}
                ${mode === 'follow' ? `<label>${t('cameras.dofTarget')}
                    <select id="lensTarget">${focusTargetOptions(spec.dofTarget || LENS_DEFAULTS.dofTarget)}</select>
                </label>` : ''}
                <div class="editor-note">${t('cameras.lensHint')}</div>` : ''}
            </div>
        </div>`;
}

function wireLens(pane) {
    const on = pane.querySelector('#lensDofOn');
    if (!on) return;
    on.onchange = () => {
        const fx = (registry.world.postFx || []).filter(f => f.type !== 'depthOfField');
        if (on.checked) fx.unshift({ type: 'depthOfField', enabled: true, focusRange: 2, focusPointY: 0.5 });
        registry.updateWorld({ postFx: fx });
        renderCameraPanel();
    };
    const blur = pane.querySelector('#lensBlur');
    if (blur) blur.oninput = () => {
        pane.querySelector('#lensBlurValue').textContent = parseFloat(blur.value).toFixed(1);
        registry.updateLiveCamera({ dofBlur: parseFloat(blur.value) });
    };
    const mode = pane.querySelector('#lensMode');
    if (mode) mode.onchange = () => { registry.updateLiveCamera({ dofMode: mode.value }); renderCameraPanel(); };
    const focus = pane.querySelector('#lensFocus');
    if (focus) focus.oninput = () => { const v = parseFloat(focus.value); if (v > 0) registry.updateLiveCamera({ dofFocus: v }); };
    const target = pane.querySelector('#lensTarget');
    if (target) target.onchange = () => registry.updateLiveCamera({ dofTarget: target.value });
}
