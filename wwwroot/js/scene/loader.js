import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { SCENE_CONFIG, DEFAULT_POSITIONS } from '../config.js';
import { state as characterState, applySlotTransform } from '../characters/loader.js';
import { registry } from '../editor/registry.js';

const TEXTURE_SLOTS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'specularColorMap', 'specularIntensityMap'];

export const state = {
    dummyModels: {
        hunter: null,
        survivors: []
    },
    dummyTransforms: {
        hunter: null,
        survivors: []
    },
    characterPositions: {
        hunter: null,
        survivors: []
    },
    sceneLoaded: false,
    // Populated when the .glb ships with baked animations. Consumed by animation/clips.js.
    gltfRoot: null,
    gltfAnimations: []
};

function cloneTransform(t) {
    if (!t) return null;
    return {
        position: t.position.clone(),
        rotation: t.rotation.clone(),
        scale: t.scale.clone()
    };
}

function cloneTransforms(t) {
    return {
        hunter: cloneTransform(t.hunter),
        survivors: t.survivors.map(cloneTransform)
    };
}

function configureLightShadow(light, mapSize = 1024) {
    light.castShadow = true;
    light.shadow.mapSize.width = mapSize;
    light.shadow.mapSize.height = mapSize;
    light.shadow.bias = -0.0001;
    light.shadow.normalBias = 0.02;
    light.shadow.radius = 2;
}

function findDummyModels(loadedScene) {
    const hunter = loadedScene.getObjectByName(SCENE_CONFIG.dummyNames.hunter);
    const survivors = SCENE_CONFIG.dummyNames.survivors.map(name =>
        loadedScene.getObjectByName(name)
    ).filter(obj => obj !== undefined);

    if (hunter) {
        console.log(`Found hunter dummy: ${SCENE_CONFIG.dummyNames.hunter}`);
    } else {
        console.warn(`Hunter dummy not found: ${SCENE_CONFIG.dummyNames.hunter}`);
    }

    console.log(`Found ${survivors.length} survivor dummies`);

    return { hunter, survivors };
}

function worldTransformFromDummy(dummy) {
    dummy.updateWorldMatrix(true, false);
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    dummy.matrixWorld.decompose(position, quaternion, scale);
    const rotation = new THREE.Euler().setFromQuaternion(quaternion, 'XYZ');
    return { position, rotation, scale };
}

function getTransformsFromDummies(dummies) {
    const transforms = {
        hunter: null,
        survivors: []
    };

    if (dummies.hunter) {
        transforms.hunter = worldTransformFromDummy(dummies.hunter);
    } else {
        transforms.hunter = {
            position: DEFAULT_POSITIONS.hunter.clone(),
            rotation: new THREE.Euler(0, 0, 0),
            scale: new THREE.Vector3(1, 1, 1)
        };
    }

    for (let i = 0; i < 4; i++) {
        if (dummies.survivors[i]) {
            transforms.survivors.push(worldTransformFromDummy(dummies.survivors[i]));
        } else {
            transforms.survivors.push({
                position: DEFAULT_POSITIONS.survivors[i].clone(),
                rotation: new THREE.Euler(0, 0, 0),
                scale: new THREE.Vector3(1, 1, 1)
            });
        }
    }

    return transforms;
}

export function hideDummyModels(dummies) {
    if (dummies.hunter) {
        dummies.hunter.visible = false;
    }
    dummies.survivors.forEach(dummy => {
        if (dummy) dummy.visible = false;
    });
}

export function loadBlenderScene(scene, liveCamera) {
    return new Promise((resolve, reject) => {
        console.log(`Loading Blender scene from: ${SCENE_CONFIG.sceneUrl}`);

        const loader = new GLTFLoader();
        loader.load(
            SCENE_CONFIG.sceneUrl,
            (gltf) => {
                console.log('Blender scene loaded successfully');

                registry.applyEnvironmentIntensity(gltf.scene);
                scene.add(gltf.scene);

                // Sharpens textures viewed at grazing angles (floors), which otherwise blur/shimmer.
                const maxAniso = registry.rendererRef?.capabilities?.getMaxAnisotropy?.() ?? 1;

                let lightCount = 0;
                gltf.scene.traverse((child) => {
                    if (child.isMesh) {
                        child.castShadow = true;
                        child.receiveShadow = true;

                        // Emission from Blender (Emission shader / Principled emission) is kept as exported.
                        const mats = Array.isArray(child.material) ? child.material : [child.material];
                        mats.forEach(m => {
                            if (!m) return;
                            TEXTURE_SLOTS.forEach(slot => {
                                if (m[slot] && m[slot].anisotropy !== maxAniso) {
                                    m[slot].anisotropy = maxAniso;
                                    m[slot].needsUpdate = true;
                                }
                            });
                        });
                    }

                    if (child.isLight) {
                        lightCount++;

                        if (child.isDirectionalLight) {
                            configureLightShadow(child, 2048);
                            child.shadow.camera.near = 0.5;
                            child.shadow.camera.far = 50;
                            child.shadow.camera.left = -20;
                            child.shadow.camera.right = 20;
                            child.shadow.camera.top = 20;
                            child.shadow.camera.bottom = -20;
                        } else if (child.isPointLight || child.isSpotLight) {
                            configureLightShadow(child);
                        }
                    }
                });

                // Visibility/intensity of these is owned by the registry (world.fileLights*).
                registry.registerFileLights(gltf.scene);
                if (lightCount > 0) {
                    console.log(`Scene file contains ${lightCount} light(s), on: ${registry.world.fileLightsEnabled}`);
                }

                if (gltf.cameras && gltf.cameras.length > 0 && liveCamera) {
                    const blenderCamera = gltf.cameras[0];
                    liveCamera.position.copy(blenderCamera.position);
                    liveCamera.rotation.copy(blenderCamera.rotation);
                    console.log('Using camera from Blender scene for liveCamera');
                }

                state.dummyModels = findDummyModels(gltf.scene);
                state.dummyTransforms = getTransformsFromDummies(state.dummyModels);
                state.characterPositions = cloneTransforms(state.dummyTransforms);
                hideDummyModels(state.dummyModels);

                state.gltfRoot = gltf.scene;
                state.gltfAnimations = Array.isArray(gltf.animations) ? gltf.animations : [];
                if (state.gltfAnimations.length > 0) {
                    console.log(`Scene ships with ${state.gltfAnimations.length} built-in animation clip(s)`);
                }

                state.sceneLoaded = true;
                resolve();
            },
            (progress) => {
                if (progress.total) {
                    const percent = (progress.loaded / progress.total) * 100;
                    console.log(`Loading: ${percent.toFixed(1)}%`);
                }
            },
            (error) => {
                console.error('Failed to load Blender scene:', error);
                reject(error);
            }
        );
    });
}

// Layers registry slot overrides over dummy defaults and nudges loaded models to match.
export function applyRegistrySlotsToCharacterPositions(registry) {
    const fromRegistry = registry.resolveCharacterPositions();
    const updates = { hunter: null, survivors: [null, null, null, null] };

    if (fromRegistry.hunter) {
        state.characterPositions.hunter = fromRegistry.hunter;
        updates.hunter = fromRegistry.hunter;
    } else if (state.dummyTransforms.hunter) {
        state.characterPositions.hunter = state.dummyTransforms.hunter;
    }
    for (let i = 0; i < 4; i++) {
        if (fromRegistry.survivors[i]) {
            state.characterPositions.survivors[i] = fromRegistry.survivors[i];
            updates.survivors[i] = fromRegistry.survivors[i];
        } else if (state.dummyTransforms.survivors[i]) {
            state.characterPositions.survivors[i] = state.dummyTransforms.survivors[i];
        }
    }

    const applyLive = (model, t) => applySlotTransform(model, t);
    const hunterChar = characterState.loadedCharacters.hunter;
    if (hunterChar?.model && updates.hunter) applyLive(hunterChar.model, updates.hunter);
    for (let i = 0; i < 4; i++) {
        const char = characterState.loadedCharacters.survivors[i];
        if (char?.model && updates.survivors[i]) applyLive(char.model, updates.survivors[i]);
    }
}

export function createMinimalFallbackScene(scene) {
    console.log('Creating minimal fallback scene');

    const groundGeometry = new THREE.PlaneGeometry(20, 20);
    const groundMaterial = new THREE.MeshStandardMaterial({
        color: 0x333333,
        roughness: 0.8,
        metalness: 0.1
    });
    const ground = new THREE.Mesh(groundGeometry, groundMaterial);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);

    state.dummyTransforms = {
        hunter: {
            position: DEFAULT_POSITIONS.hunter.clone(),
            rotation: new THREE.Euler(0, 0, 0),
            scale: new THREE.Vector3(1, 1, 1)
        },
        survivors: DEFAULT_POSITIONS.survivors.map(p => ({
            position: p.clone(),
            rotation: new THREE.Euler(0, 0, 0),
            scale: new THREE.Vector3(1, 1, 1)
        }))
    };
    state.characterPositions = state.dummyTransforms;
    state.sceneLoaded = true;
    console.log('Fallback scene created');
}
