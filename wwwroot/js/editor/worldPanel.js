import { registry } from './registry.js';
import { SHADOW_MAP_TYPES, TONE_MAPPING_TYPES, SKYBOX_MAPPINGS, ENVIRONMENT_MODES } from './registry.js';
import { t } from '../i18n.js';
import { bindingSelectHtml, effectiveColor } from './colorBinding.js';
import { onTeamColorsChange } from '../state/teamColors.js';
import { FILTER_TYPES } from '../scene/postFx.js';
import { getEditorPreview, setEditorPreview } from '../state/editorPreview.js';

let teamColorsSubscribed = false;

function refreshLabel(rate) {
    return rate > 0 ? t('world.envRefreshRate').replace('{n}', rate) : t('world.envRefreshOnce');
}

const SHADOW_MAP_SIZES = [256, 512, 1024, 2048, 4096];

function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = () => reject(r.error);
        r.readAsDataURL(file);
    });
}

function filtersMarkup(list) {
    if (!list.length) {
        return `<div class="hint" data-filter-empty>${t('world.addFilter').replace(/^\+ /, '')}…</div>`;
    }
    return list.map((f, i) => {
        const meta = FILTER_TYPES[f.type];
        if (!meta) return '';
        const params = { ...(meta.defaults || {}), ...f };
        return `
        <div class="filter-row" data-index="${i}">
            <div class="filter-row-head">
                <label class="filter-enable"><input type="checkbox" data-role="enabled" ${f.enabled !== false ? 'checked' : ''}></label>
                <span class="filter-row-name">${t(`world.filterType.${f.type}`)}</span>
                <button type="button" data-role="up" title="${t('world.filterMoveUp')}" ${i === 0 ? 'disabled' : ''}>▲</button>
                <button type="button" data-role="down" title="${t('world.filterMoveDown')}" ${i === list.length - 1 ? 'disabled' : ''}>▼</button>
                <button type="button" data-role="remove" title="${t('world.filterRemove')}">×</button>
            </div>
            <div class="filter-row-body">
                ${meta.params.map(p => `
                    <label class="slider-row">${t(`world.filterParam.${p.key}`)}
                        <input type="range" data-param="${p.key}" min="${p.min}" max="${p.max}" step="${p.step}" value="${params[p.key]}">
                        <span data-param-value="${p.key}">${Number(params[p.key]).toFixed(p.precision)}</span>
                    </label>
                `).join('')}
            </div>
        </div>`;
    }).join('');
}

function wireFilters(pane) {
    const list = () => [...(registry.world.postFx || [])];
    const commit = (arr) => registry.updateWorld({ postFx: arr });

    pane.querySelector('#worldFilterAddBtn').onclick = () => {
        const type = pane.querySelector('#worldFilterTypeSelect').value;
        const meta = FILTER_TYPES[type];
        if (!meta) return;
        const next = list();
        next.push({ type, enabled: true, ...(meta.defaults || {}) });
        commit(next);
        renderWorldPanel();
    };

    pane.querySelectorAll('.filter-row').forEach(row => {
        const idx = parseInt(row.dataset.index);
        row.querySelector('[data-role="enabled"]').onchange = (e) => {
            const arr = list();
            arr[idx] = { ...arr[idx], enabled: e.target.checked };
            commit(arr);
        };
        row.querySelector('[data-role="remove"]').onclick = () => {
            const arr = list();
            arr.splice(idx, 1);
            commit(arr);
            renderWorldPanel();
        };
        const upBtn = row.querySelector('[data-role="up"]');
        if (upBtn && !upBtn.disabled) upBtn.onclick = () => {
            const arr = list();
            [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
            commit(arr);
            renderWorldPanel();
        };
        const downBtn = row.querySelector('[data-role="down"]');
        if (downBtn && !downBtn.disabled) downBtn.onclick = () => {
            const arr = list();
            [arr[idx], arr[idx + 1]] = [arr[idx + 1], arr[idx]];
            commit(arr);
            renderWorldPanel();
        };
        row.querySelectorAll('input[type="range"][data-param]').forEach(input => {
            const key = input.dataset.param;
            const meta = FILTER_TYPES[list()[idx].type];
            const paramMeta = meta.params.find(p => p.key === key);
            const valSpan = row.querySelector(`[data-param-value="${key}"]`);
            input.oninput = () => {
                const v = parseFloat(input.value);
                valSpan.textContent = v.toFixed(paramMeta.precision);
                const arr = list();
                arr[idx] = { ...arr[idx], [key]: v };
                commit(arr);
            };
        });
    });
}


export function renderWorldPanel() {
    const pane = document.querySelector('.tab-pane[data-tab="world"]');
    if (!pane) return;
    const w = registry.world;

    if (!teamColorsSubscribed) {
        teamColorsSubscribed = true;
        onTeamColorsChange(() => {
            const bgEl = document.querySelector('#worldBgColor');
            if (bgEl && bgEl !== document.activeElement) {
                bgEl.value = effectiveColor(registry.world.backgroundColor, registry.world.backgroundColorBinding);
            }
        });
    }
    const hasImage = !!w.skyboxImage;
    const transparent = !!w.transparentBackground;
    const disAttr = transparent ? 'disabled' : '';
    const preview = getEditorPreview();
    pane.innerHTML = `
        <div class="editor-row">
            <div class="row-head"><strong>${t('world.editorPreview')}</strong></div>
            <div class="row-body">
                <label><input type="checkbox" id="previewDefaultChars" ${preview.showDefaultCharacters ? 'checked' : ''}> ${t('world.showDefaultCharacters')}</label>
                <label><input type="checkbox" id="previewHostPicks" ${preview.receiveHostPicks ? 'checked' : ''}> ${t('world.receiveHostPicks')}</label>
            </div>
        </div>
        <div class="editor-row">
            <div class="row-head"><strong>${t('world.skybox')}</strong></div>
            <div class="row-body">
                <div class="skybox-color-row">
                    <label>${t('world.skyboxColor')}
                        <input type="color" id="worldBgColor" value="${effectiveColor(w.backgroundColor, w.backgroundColorBinding)}" ${(transparent || (w.backgroundColorBinding && w.backgroundColorBinding !== 'static')) ? 'disabled' : ''}>
                        <span id="worldBgColorBindingSlot">${bindingSelectHtml(w.backgroundColorBinding)}</span>
                    </label>
                    <label><input type="checkbox" id="worldTransparentBg" ${transparent ? 'checked' : ''}> ${t('world.transparent')}</label>
                </div>
                <div class="skybox-image">
                    <div class="skybox-image-actions">
                        <button type="button" class="btn" id="worldSkyboxUpload" ${disAttr}>${hasImage ? t('world.replaceImage') : t('world.uploadImage')}</button>
                        <button type="button" class="btn" id="worldSkyboxClear" ${(hasImage && !transparent) ? '' : 'disabled'}>${t('world.clearImage')}</button>
                        <input type="file" id="worldSkyboxFile" accept="image/*" hidden>
                    </div>
                    ${hasImage ? `<img class="skybox-preview" src="${w.skyboxImage}" alt="skybox preview">` : ''}
                    ${hasImage ? `
                        <label class="slider-row">${t('world.skyboxImageOpacity')}
                            <input type="range" id="worldSkyboxImageOpacity" min="0" max="1" step="0.01" value="${w.skyboxImageOpacity ?? 1}" ${disAttr}>
                            <span id="worldSkyboxImageOpacityValue">${((w.skyboxImageOpacity ?? 1) * 100).toFixed(0)}%</span>
                        </label>
                        <label>${t('world.skyboxMapping')}
                            <select id="worldSkyboxMapping" ${disAttr}>
                                ${Object.keys(SKYBOX_MAPPINGS).map(name =>
                                    `<option value="${name}" ${name === w.skyboxMapping ? 'selected' : ''}>${name}</option>`
                                ).join('')}
                            </select>
                        </label>
                    ` : ''}
                    ${transparent ? '' : `<div class="hint">${t('world.skyboxRatioHint')}</div>`}
                </div>
            </div>
        </div>
        <div class="editor-row">
            <div class="row-head"><strong>${t('world.shadows')}</strong></div>
            <div class="row-body">
                <label><input type="checkbox" id="worldShadowsEnabled" ${w.shadowsEnabled ? 'checked' : ''}> ${t('world.enabled')}</label>
                <label>${t('world.filter')}
                    <select id="worldShadowType">
                        ${Object.keys(SHADOW_MAP_TYPES).map(name =>
                            `<option value="${name}" ${name === w.shadowMapType ? 'selected' : ''}>${name}</option>`
                        ).join('')}
                    </select>
                </label>
                <label>${t('world.mapSize')}
                    <select id="worldShadowMapSize">
                        ${SHADOW_MAP_SIZES.map(s =>
                            `<option value="${s}" ${s === w.shadowMapSize ? 'selected' : ''}>${s}×${s}</option>`
                        ).join('')}
                    </select>
                </label>
                <label class="slider-row">${t('world.bias')}
                    <input type="range" id="worldShadowBias" min="-0.01" max="0.01" step="0.0001" value="${w.shadowBias}">
                    <span id="worldShadowBiasValue">${w.shadowBias.toFixed(4)}</span>
                </label>
                <label class="slider-row">${t('world.normalBias')}
                    <input type="range" id="worldShadowNormalBias" min="0" max="0.5" step="0.001" value="${w.shadowNormalBias}">
                    <span id="worldShadowNormalBiasValue">${w.shadowNormalBias.toFixed(3)}</span>
                </label>
                <label class="slider-row">${t('world.softness')}
                    <input type="range" id="worldShadowRadius" min="0" max="16" step="0.5" value="${w.shadowRadius}">
                    <span id="worldShadowRadiusValue">${w.shadowRadius.toFixed(1)}</span>
                </label>
                <label class="slider-row">${t('world.dirBounds')}
                    <input type="range" id="worldDirShadowBounds" min="5" max="200" step="1" value="${w.directionalShadowBounds}">
                    <span id="worldDirShadowBoundsValue">${w.directionalShadowBounds.toFixed(0)}</span>
                </label>
                <label class="slider-row">${t('world.dirFar')}
                    <input type="range" id="worldDirShadowFar" min="20" max="500" step="5" value="${w.directionalShadowFar}">
                    <span id="worldDirShadowFarValue">${w.directionalShadowFar.toFixed(0)}</span>
                </label>
            </div>
        </div>
        <div class="editor-row">
            <div class="row-head"><strong>${t('world.toneMapping')}</strong></div>
            <div class="row-body">
                <label>${t('world.toneMode')}
                    <select id="worldToneMapping">
                        ${Object.keys(TONE_MAPPING_TYPES).map(name =>
                            `<option value="${name}" ${name === w.toneMapping ? 'selected' : ''}>${name}</option>`
                        ).join('')}
                    </select>
                </label>
                <label class="slider-row">${t('world.exposure')}
                    <input type="range" id="worldToneExposure" min="0" max="4" step="0.01" value="${w.toneMappingExposure}">
                    <span id="worldToneExposureValue">${w.toneMappingExposure.toFixed(2)}</span>
                </label>
            </div>
        </div>
        <div class="editor-row">
            <div class="row-head"><strong>${t('world.environment')}</strong></div>
            <div class="row-body">
                <label>${t('world.envSource')}
                    <select id="worldEnvironment">
                        ${ENVIRONMENT_MODES.map(name =>
                            `<option value="${name}" ${name === w.environment ? 'selected' : ''}>${t('world.env' + name)}</option>`
                        ).join('')}
                    </select>
                </label>
                <label class="slider-row">${t('world.envIntensity')}
                    <input type="range" id="worldEnvIntensity" min="0" max="3" step="0.01" value="${w.environmentIntensity}">
                    <span id="worldEnvIntensityValue">${w.environmentIntensity.toFixed(2)}</span>
                </label>
                ${w.environment === 'Scene' ? `
                <label class="slider-row">${t('world.envRefresh')}
                    <input type="range" id="worldEnvRefresh" min="0" max="10" step="0.5" value="${w.environmentRefreshRate}">
                    <span id="worldEnvRefreshValue">${refreshLabel(w.environmentRefreshRate)}</span>
                </label>
                <div class="button-row"><button id="worldEnvCapture">${t('world.envCaptureNow')}</button></div>` : ''}
            </div>
        </div>
        <div class="editor-row">
            <div class="row-head"><strong>${t('world.rimLight')}</strong></div>
            <div class="row-body">
                <label><input type="checkbox" id="worldRimEnabled" ${w.rimLightEnabled ? 'checked' : ''}> ${t('world.rimLightEnabled')}</label>
                ${w.rimLightEnabled ? `
                <label>${t('world.rimLightColor')}
                    <input type="color" id="worldRimColor" value="${w.rimLightColor}">
                </label>
                <label class="slider-row">${t('world.rimLightIntensity')}
                    <input type="range" id="worldRimIntensity" min="0" max="3" step="0.01" value="${w.rimLightIntensity}">
                    <span id="worldRimIntensityValue">${w.rimLightIntensity.toFixed(2)}</span>
                </label>
                <label class="slider-row">${t('world.rimLightSharpness')}
                    <input type="range" id="worldRimSharpness" min="1" max="8" step="0.1" value="${w.rimLightSharpness}">
                    <span id="worldRimSharpnessValue">${w.rimLightSharpness.toFixed(1)}</span>
                </label>` : ''}
            </div>
        </div>
        <div class="editor-row">
            <div class="row-head"><strong>${t('world.atmosphere')}</strong></div>
            <div class="row-body">
                <label><input type="checkbox" id="worldAtmoEnabled" ${w.atmosphereEnabled ? 'checked' : ''}> ${t('world.atmosphereEnabled')}</label>
                ${w.atmosphereEnabled ? `
                <label>${t('world.atmoColor')}
                    <input type="color" id="worldAtmoColor" value="${w.atmosphereColor}">
                </label>
                <label class="slider-row">${t('world.atmoCount')}
                    <input type="range" id="worldAtmoCount" min="50" max="3000" step="50" value="${w.atmosphereCount}">
                    <span id="worldAtmoCountValue">${Number(w.atmosphereCount).toFixed(0)}</span>
                </label>
                <label class="slider-row">${t('world.atmoSize')}
                    <input type="range" id="worldAtmoSize" min="0.02" max="0.4" step="0.01" value="${w.atmosphereSize}">
                    <span id="worldAtmoSizeValue">${Number(w.atmosphereSize).toFixed(2)}</span>
                </label>
                <label class="slider-row">${t('world.atmoOpacity')}
                    <input type="range" id="worldAtmoOpacity" min="0" max="2" step="0.01" value="${w.atmosphereOpacity}">
                    <span id="worldAtmoOpacityValue">${Number(w.atmosphereOpacity).toFixed(2)}</span>
                </label>
                <label class="slider-row">${t('world.atmoSpeed')}
                    <input type="range" id="worldAtmoSpeed" min="0" max="4" step="0.05" value="${w.atmosphereSpeed}">
                    <span id="worldAtmoSpeedValue">${Number(w.atmosphereSpeed).toFixed(2)}</span>
                </label>` : ''}
            </div>
        </div>
        <div class="editor-row">
            <div class="row-head"><strong>${t('world.fog')}</strong></div>
            <div class="row-body">
                <label><input type="checkbox" id="worldFogEnabled" ${w.fogEnabled ? 'checked' : ''}> ${t('world.fogEnabled')}</label>
                ${w.fogEnabled ? `
                <label>${t('world.fogType')}
                    <select id="worldFogType">
                        <option value="Linear" ${w.fogType !== 'Exponential' ? 'selected' : ''}>${t('world.fogLinear')}</option>
                        <option value="Exponential" ${w.fogType === 'Exponential' ? 'selected' : ''}>${t('world.fogExponential')}</option>
                    </select>
                </label>
                <label><input type="checkbox" id="worldFogMatchSkybox" ${w.fogMatchSkybox ? 'checked' : ''}> ${t('world.fogMatchSkybox')}</label>
                ${w.fogMatchSkybox ? '' : `<label>${t('world.fogColor')} <input type="color" id="worldFogColor" value="${w.fogColor}"></label>`}
                ${w.fogType === 'Exponential' ? `
                <label class="slider-row">${t('world.fogDensity')}
                    <input type="range" id="worldFogDensity" min="0" max="0.1" step="0.001" value="${w.fogDensity}">
                    <span id="worldFogDensityValue">${w.fogDensity.toFixed(3)}</span>
                </label>` : `
                <label class="slider-row">${t('world.fogNear')}
                    <input type="range" id="worldFogNear" min="0" max="300" step="1" value="${w.fogNear}">
                    <span id="worldFogNearValue">${w.fogNear.toFixed(0)}</span>
                </label>
                <label class="slider-row">${t('world.fogFar')}
                    <input type="range" id="worldFogFar" min="1" max="1000" step="1" value="${w.fogFar}">
                    <span id="worldFogFarValue">${w.fogFar.toFixed(0)}</span>
                </label>`}` : ''}
            </div>
        </div>
        <div class="editor-row">
            <div class="row-head"><strong>${t('world.characterTransitions')}</strong></div>
            <div class="row-body">
                <label><input type="checkbox" id="worldCharFadeEnabled" ${w.characterFadeEnabled ? 'checked' : ''}> ${t('world.characterFadeEnabled')}</label>
                <label class="slider-row">${t('world.characterFadeDuration')}
                    <input type="range" id="worldCharFadeDuration" min="0" max="2000" step="50" value="${w.characterFadeDuration}" ${w.characterFadeEnabled ? '' : 'disabled'}>
                    <span id="worldCharFadeDurationValue">${w.characterFadeDuration} ms</span>
                </label>
                <label class="slider-row">${t('world.characterIntroDelay')}
                    <input type="range" id="worldCharIntroDelay" min="0" max="5000" step="50" value="${w.characterIntroDelay}">
                    <span id="worldCharIntroDelayValue">${w.characterIntroDelay} ms</span>
                </label>
                <label class="slider-row">${t('world.characterOutroDelay')}
                    <input type="range" id="worldCharOutroDelay" min="0" max="5000" step="50" value="${w.characterOutroDelay}">
                    <span id="worldCharOutroDelayValue">${w.characterOutroDelay} ms</span>
                </label>
            </div>
        </div>
        <div class="editor-row">
            <div class="row-head"><strong>${t('world.filters')}</strong></div>
            <div class="row-body" id="worldFiltersBody">
                ${filtersMarkup(w.postFx || [])}
                <div class="add-bar filters-add-bar">
                    <select id="worldFilterTypeSelect">
                        ${Object.keys(FILTER_TYPES).map(k =>
                            `<option value="${k}">${t(`world.filterType.${k}`)}</option>`
                        ).join('')}
                    </select>
                    <button id="worldFilterAddBtn">${t('world.addFilter')}</button>
                </div>
            </div>
        </div>
        <div class="add-bar">
            <span style="color:#b3b3b3; flex:1; font-size:11px;">${t('world.perfHint')}</span>
        </div>
    `;

    pane.querySelector('#worldTransparentBg').onchange = (e) => {
        registry.updateWorld({ transparentBackground: e.target.checked });
        renderWorldPanel();
    };
    pane.querySelector('#previewDefaultChars').onchange = (e) => setEditorPreview({ showDefaultCharacters: e.target.checked });
    pane.querySelector('#previewHostPicks').onchange = (e) => setEditorPreview({ receiveHostPicks: e.target.checked });

    pane.querySelector('#worldBgColor').oninput = (e) => {
        registry.updateWorld({ backgroundColor: e.target.value });
    };
    const bgBindEl = pane.querySelector('#worldBgColorBindingSlot .color-binding-select');
    if (bgBindEl) bgBindEl.onchange = (e) => {
        registry.updateWorld({ backgroundColorBinding: e.target.value });
        renderWorldPanel();
    };

    const fileInput = pane.querySelector('#worldSkyboxFile');
    pane.querySelector('#worldSkyboxUpload').onclick = () => fileInput.click();
    fileInput.onchange = async (e) => {
        const file = e.target.files?.[0];
        e.target.value = ''; // allow re-selecting the same file later
        if (!file) return;
        if (file.size > 10 * 1024 * 1024) {
            alert(t('world.imageTooLarge'));
            return;
        }
        try {
            const dataUrl = await readFileAsDataURL(file);
            registry.updateWorld({ skyboxImage: dataUrl });
            renderWorldPanel();
        } catch (err) {
            console.error('Failed to read skybox image:', err);
        }
    };
    pane.querySelector('#worldSkyboxClear').onclick = () => {
        registry.updateWorld({ skyboxImage: null });
        renderWorldPanel();
    };
    const mappingSel = pane.querySelector('#worldSkyboxMapping');
    if (mappingSel) mappingSel.onchange = (e) => registry.updateWorld({ skyboxMapping: e.target.value });
    const opacityInput = pane.querySelector('#worldSkyboxImageOpacity');
    const opacityLabel = pane.querySelector('#worldSkyboxImageOpacityValue');
    if (opacityInput) opacityInput.oninput = () => {
        const v = parseFloat(opacityInput.value);
        opacityLabel.textContent = `${(v * 100).toFixed(0)}%`;
        registry.updateWorld({ skyboxImageOpacity: v });
    };
    pane.querySelector('#worldShadowsEnabled').onchange = (e) => {
        registry.updateWorld({ shadowsEnabled: e.target.checked });
    };
    pane.querySelector('#worldShadowType').onchange = (e) => {
        registry.updateWorld({ shadowMapType: e.target.value });
    };
    pane.querySelector('#worldShadowMapSize').onchange = (e) => {
        registry.updateWorld({ shadowMapSize: parseInt(e.target.value) });
    };

    const biasInput = pane.querySelector('#worldShadowBias');
    const biasLabel = pane.querySelector('#worldShadowBiasValue');
    biasInput.oninput = () => {
        biasLabel.textContent = parseFloat(biasInput.value).toFixed(4);
        registry.updateWorld({ shadowBias: parseFloat(biasInput.value) });
    };

    const nbiasInput = pane.querySelector('#worldShadowNormalBias');
    const nbiasLabel = pane.querySelector('#worldShadowNormalBiasValue');
    nbiasInput.oninput = () => {
        nbiasLabel.textContent = parseFloat(nbiasInput.value).toFixed(3);
        registry.updateWorld({ shadowNormalBias: parseFloat(nbiasInput.value) });
    };

    const radiusInput = pane.querySelector('#worldShadowRadius');
    const radiusLabel = pane.querySelector('#worldShadowRadiusValue');
    radiusInput.oninput = () => {
        radiusLabel.textContent = parseFloat(radiusInput.value).toFixed(1);
        registry.updateWorld({ shadowRadius: parseFloat(radiusInput.value) });
    };

    const dirBoundsInput = pane.querySelector('#worldDirShadowBounds');
    const dirBoundsLabel = pane.querySelector('#worldDirShadowBoundsValue');
    dirBoundsInput.oninput = () => {
        dirBoundsLabel.textContent = parseFloat(dirBoundsInput.value).toFixed(0);
        registry.updateWorld({ directionalShadowBounds: parseFloat(dirBoundsInput.value) });
    };

    const dirFarInput = pane.querySelector('#worldDirShadowFar');
    const dirFarLabel = pane.querySelector('#worldDirShadowFarValue');
    dirFarInput.oninput = () => {
        dirFarLabel.textContent = parseFloat(dirFarInput.value).toFixed(0);
        registry.updateWorld({ directionalShadowFar: parseFloat(dirFarInput.value) });
    };

    pane.querySelector('#worldToneMapping').onchange = (e) => {
        registry.updateWorld({ toneMapping: e.target.value });
    };

    pane.querySelector('#worldEnvironment').onchange = (e) => {
        registry.updateWorld({ environment: e.target.value });
        renderWorldPanel();
    };
    const envRefresh = pane.querySelector('#worldEnvRefresh');
    if (envRefresh) {
        envRefresh.oninput = () => {
            pane.querySelector('#worldEnvRefreshValue').textContent = refreshLabel(parseFloat(envRefresh.value));
            registry.updateWorld({ environmentRefreshRate: parseFloat(envRefresh.value) });
        };
        pane.querySelector('#worldEnvCapture').onclick = () => registry.markEnvironmentDirty();
    }

    pane.querySelector('#worldRimEnabled').onchange = (e) => {
        registry.updateWorld({ rimLightEnabled: e.target.checked });
        renderWorldPanel();
    };
    const rimColor = pane.querySelector('#worldRimColor');
    if (rimColor) {
        rimColor.oninput = () => registry.updateWorld({ rimLightColor: rimColor.value });
        for (const [id, key, digits] of [['worldRimIntensity', 'rimLightIntensity', 2], ['worldRimSharpness', 'rimLightSharpness', 1]]) {
            const input = pane.querySelector('#' + id);
            input.oninput = () => {
                pane.querySelector(`#${id}Value`).textContent = parseFloat(input.value).toFixed(digits);
                registry.updateWorld({ [key]: parseFloat(input.value) });
            };
        }
    }
    pane.querySelector('#worldAtmoEnabled').onchange = (e) => {
        registry.updateWorld({ atmosphereEnabled: e.target.checked });
        renderWorldPanel();
    };
    const atmoColor = pane.querySelector('#worldAtmoColor');
    if (atmoColor) {
        atmoColor.oninput = () => registry.updateWorld({ atmosphereColor: atmoColor.value });
        for (const [id, key, digits] of [['worldAtmoCount', 'atmosphereCount', 0], ['worldAtmoSize', 'atmosphereSize', 2], ['worldAtmoOpacity', 'atmosphereOpacity', 2], ['worldAtmoSpeed', 'atmosphereSpeed', 2]]) {
            const input = pane.querySelector('#' + id);
            input.oninput = () => {
                pane.querySelector(`#${id}Value`).textContent = parseFloat(input.value).toFixed(digits);
                registry.updateWorld({ [key]: parseFloat(input.value) });
            };
        }
    }
    const envIntInput = pane.querySelector('#worldEnvIntensity');
    const envIntLabel = pane.querySelector('#worldEnvIntensityValue');
    envIntInput.oninput = () => {
        envIntLabel.textContent = parseFloat(envIntInput.value).toFixed(2);
        registry.updateWorld({ environmentIntensity: parseFloat(envIntInput.value) });
    };

    pane.querySelector('#worldFogEnabled').onchange = (e) => {
        registry.updateWorld({ fogEnabled: e.target.checked });
        renderWorldPanel();
    };
    const fogType = pane.querySelector('#worldFogType');
    if (fogType) fogType.onchange = (e) => {
        registry.updateWorld({ fogType: e.target.value });
        renderWorldPanel();
    };
    const fogMatch = pane.querySelector('#worldFogMatchSkybox');
    if (fogMatch) fogMatch.onchange = (e) => {
        registry.updateWorld({ fogMatchSkybox: e.target.checked });
        renderWorldPanel();
    };
    const fogColor = pane.querySelector('#worldFogColor');
    if (fogColor) fogColor.oninput = (e) => registry.updateWorld({ fogColor: e.target.value });
    for (const [id, key, digits] of [['worldFogNear', 'fogNear', 0], ['worldFogFar', 'fogFar', 0], ['worldFogDensity', 'fogDensity', 3]]) {
        const input = pane.querySelector(`#${id}`);
        if (!input) continue;
        input.oninput = () => {
            const v = parseFloat(input.value);
            pane.querySelector(`#${id}Value`).textContent = v.toFixed(digits);
            registry.updateWorld({ [key]: v });
        };
    }

    pane.querySelector('#worldCharFadeEnabled').onchange = (e) => {
        registry.updateWorld({ characterFadeEnabled: e.target.checked });
        // Enable/disable the fade-duration slider — the delay sliders stay live regardless.
        const dur = pane.querySelector('#worldCharFadeDuration');
        if (dur) dur.disabled = !e.target.checked;
    };
    const charFadeDurInput = pane.querySelector('#worldCharFadeDuration');
    const charFadeDurLabel = pane.querySelector('#worldCharFadeDurationValue');
    charFadeDurInput.oninput = () => {
        const v = parseInt(charFadeDurInput.value);
        charFadeDurLabel.textContent = `${v} ms`;
        registry.updateWorld({ characterFadeDuration: v });
    };
    const charIntroDelayInput = pane.querySelector('#worldCharIntroDelay');
    const charIntroDelayLabel = pane.querySelector('#worldCharIntroDelayValue');
    charIntroDelayInput.oninput = () => {
        const v = parseInt(charIntroDelayInput.value);
        charIntroDelayLabel.textContent = `${v} ms`;
        registry.updateWorld({ characterIntroDelay: v });
    };
    const charOutroDelayInput = pane.querySelector('#worldCharOutroDelay');
    const charOutroDelayLabel = pane.querySelector('#worldCharOutroDelayValue');
    charOutroDelayInput.oninput = () => {
        const v = parseInt(charOutroDelayInput.value);
        charOutroDelayLabel.textContent = `${v} ms`;
        registry.updateWorld({ characterOutroDelay: v });
    };

    const expInput = pane.querySelector('#worldToneExposure');
    const expLabel = pane.querySelector('#worldToneExposureValue');
    expInput.oninput = () => {
        expLabel.textContent = parseFloat(expInput.value).toFixed(2);
        registry.updateWorld({ toneMappingExposure: parseFloat(expInput.value) });
    };

    wireFilters(pane);
}
