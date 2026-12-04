import * as THREE from 'three';
import { createGLTFLoader } from '../scene/gltfLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { TARGET_HEIGHT } from '../config.js';
import { playIntro, stopTransition } from './transitions.js';
import { applyMaterialSettings } from '../customization/materials.js';
import { applyRimLight } from '../scene/rimLight.js';
import { registry } from '../editor/registry.js';

export const state = {
    loadedCharacters: {
        hunter: null,
        survivors: [null, null, null, null]
    },
    customScales: null
};

const modelCache = new Map();

export function disposeCharacterData(characterData) {
    if (!characterData || !characterData.model) return;

    console.log('Disposing model resources:', characterData.name);

    stopTransition(characterData.model);

    if (characterData.mixer) {
        characterData.mixer.stopAllAction();
        characterData.mixer = null;
    }

    characterData.model.traverse((node) => {
        if (node.geometry) {
            node.geometry.dispose();
        }

        if (node.material) {
            const materials = Array.isArray(node.material) ? node.material : [node.material];
            materials.forEach((material) => {
                if (material) {
                    if (material.map) material.map.dispose();
                    if (material.lightMap) material.lightMap.dispose();
                    if (material.bumpMap) material.bumpMap.dispose();
                    if (material.normalMap) material.normalMap.dispose();
                    if (material.specularMap) material.specularMap.dispose();
                    if (material.envMap) material.envMap.dispose();
                    if (material.alphaMap) material.alphaMap.dispose();
                    if (material.aoMap) material.aoMap.dispose();
                    if (material.displacementMap) material.displacementMap.dispose();
                    if (material.emissiveMap) material.emissiveMap.dispose();
                    if (material.gradientMap) material.gradientMap.dispose();
                    if (material.metalnessMap) material.metalnessMap.dispose();
                    if (material.roughnessMap) material.roughnessMap.dispose();

                    material.dispose();
                }
            });
        }
    });
}

export async function loadCustomScales() {
    if (state.customScales) return state.customScales;

    try {
        const response = await fetch('./custom_scales.json?t=' + Date.now());
        if (!response.ok) {
            console.warn('custom_scales.json not found, using default scales');
            state.customScales = {};
            return state.customScales;
        }
        state.customScales = await response.json();
        console.log('Loaded custom scales:', state.customScales);
        return state.customScales;
    } catch (error) {
        console.warn('Failed to load custom_scales.json:', error);
        state.customScales = {};
        return state.customScales;
    }
}

function processAndAddModel(gltf, scene, url, name, transform, type, index, options) {
    const model = SkeletonUtils.clone(gltf.scene);

    requestAnimationFrame(() => {
        model.position.set(0, 0, 0);
        model.scale.set(1, 1, 1);
        model.updateMatrixWorld(true);

        const box = new THREE.Box3().setFromObject(model);
        const size = box.getSize(new THREE.Vector3());
        const height = size.y;

        if (height > 0) {
            const baseScale = TARGET_HEIGHT / height;
            let finalScale = baseScale;

            if (options.bypassNormalization) {
                finalScale = 1.0;
            }

            const folderName = url.split('/').filter(Boolean).slice(-2, -1)[0];

            if (state.customScales) {
                const customData = state.customScales[folderName] || state.customScales[name];
                if (customData) {
                    if (typeof customData === 'number') {
                        finalScale *= customData;
                        console.log(`Applied custom scale for ${folderName}: ${customData}`);
                    } else if (customData.scale) {
                        finalScale *= customData.scale;
                        console.log(`Applied custom scale for ${folderName}: ${customData.scale}`);
                    }
                }
            }

            model.userData.baseScale = finalScale;
            model.scale.set(
                finalScale * transform.scale.x,
                finalScale * transform.scale.y,
                finalScale * transform.scale.z
            );

            console.log(`Normalized ${name}: height=${height.toFixed(2)}, base=${baseScale.toFixed(2)}, dummy scale=(${transform.scale.x.toFixed(2)}, ${transform.scale.y.toFixed(2)}, ${transform.scale.z.toFixed(2)})`);
        }

        const folderName = url.split('/').filter(Boolean).slice(-2, -1)[0];
        const customData = state.customScales?.[folderName] || state.customScales?.[name];
        model.userData.slotOffset = {
            y: customData?.yOffset || 0,
            rotationY: typeof customData?.rotationY === 'number' ? customData.rotationY : 0
        };
        applySlotTransform(model, transform);

        requestAnimationFrame(() => {
            applyMaterialSettings(model);
            applyRimLight(model);

            let mixer = null;
            if (gltf.animations && gltf.animations.length > 0) {
                mixer = new THREE.AnimationMixer(model);

                const clip = gltf.animations[0];
                const action = mixer.clipAction(clip);
                action.play();

                console.log(`Playing animation: "${clip.name}" (1 of ${gltf.animations.length})`);
            }

            requestAnimationFrame(() => {
                if (getSlotRequest(type, index) !== options.req) {
                    console.log(`Dropped superseded load of ${type} ${name}`);
                    return;
                }
                if (type === 'survivor' && index >= 0 && index < 4) {
                    if (state.loadedCharacters.survivors[index]) {
                        disposeCharacterData(state.loadedCharacters.survivors[index]);
                        scene.remove(state.loadedCharacters.survivors[index].model);
                    }
                } else if (type === 'hunter') {
                    if (state.loadedCharacters.hunter) {
                        disposeCharacterData(state.loadedCharacters.hunter);
                        scene.remove(state.loadedCharacters.hunter.model);
                    }
                }

                model.userData.isCharacter = true;
                scene.add(model);

                playIntro(model);

                const characterData = {
                    model: model,
                    mixer: mixer,
                    name: name,
                    url: url
                };

                if (type === 'hunter') {
                    state.loadedCharacters.hunter = characterData;
                } else if (type === 'survivor' && index >= 0 && index < 4) {
                    state.loadedCharacters.survivors[index] = characterData;
                }
            });
        });
    });
}

// Poses a character at a slot transform ({position, rotation, scale} as Vector3/Euler or arrays,
// any may be omitted). Per-model corrections from custom_scales.json (baseScale, yOffset,
// rotationY) are layered on top, so slot edits and slot animations keep them.
export function applySlotTransform(model, { position, rotation, scale } = {}) {
    const off = model.userData.slotOffset || { y: 0, rotationY: 0 };
    const arr = v => Array.isArray(v) ? v : [v.x, v.y, v.z];
    if (position) {
        const p = arr(position);
        model.position.set(p[0], p[1] + off.y, p[2]);
    }
    if (rotation) {
        const r = arr(rotation);
        model.rotation.set(r[0], r[1] + off.rotationY, r[2]);
    }
    if (scale) {
        const s = arr(scale);
        const base = model.userData.baseScale ?? 1;
        model.scale.set(base * s[0], base * s[1], base * s[2]);
    }
}

// Latest load request per slot. A load that finishes after the slot was re-picked or cleared
// is discarded, otherwise a slow model could replace (or outlive) the current pick.
let requestCounter = 0;
const slotRequests = { hunter: 0, survivors: [0, 0, 0, 0] };

function getSlotRequest(type, index) {
    return type === 'hunter' ? slotRequests.hunter : slotRequests.survivors[index];
}

function setSlotRequest(type, index, req) {
    if (type === 'hunter') slotRequests.hunter = req;
    else if (index >= 0 && index < 4) slotRequests.survivors[index] = req;
}

export function invalidateSlot(type, index = -1) {
    setSlotRequest(type, index, ++requestCounter);
}

export function loadCharacterModel(scene, url, name, transform, type, index, options = {}) {
    const req = ++requestCounter;
    setSlotRequest(type, index, req);
    options = { ...options, req };

    if (modelCache.has(url)) {
        console.log(`Loading ${type}: ${name} from cache (instant)`);
        const cachedGltf = modelCache.get(url);
        processAndAddModel(cachedGltf, scene, url, name, transform, type, index, options);
        return;
    }

    console.log(`Loading ${type}: ${name} from ${url}`);

    const loader = createGLTFLoader(registry.rendererRef);
    loader.load(
        url,
        (gltf) => {
            console.log(`Successfully loaded ${type}: ${name}`);

            if (!modelCache.has(url)) {
                modelCache.set(url, gltf);
                console.log(`Cached model: ${name}`);
            }

            processAndAddModel(gltf, scene, url, name, transform, type, index, options);
        },
        undefined,
        (error) => {
            console.error(`Error loading ${type} ${name}:`, error);
        }
    );
}
