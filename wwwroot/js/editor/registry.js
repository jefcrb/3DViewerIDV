import * as THREE from 'three';
import { createGLTFLoader } from '../scene/gltfLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { DEV, SCENE_ID } from '../config.js';
import { getTeamColor, onTeamColorsChange } from '../state/teamColors.js';
import { setRimLight } from '../scene/rimLight.js';
import { Atmosphere } from '../scene/atmosphere.js';

// Single source of truth for editable scene objects. Mutations emit change events.

const DEFAULT_SLOT_IDS = ['hunter', 'survivor_1', 'survivor_2', 'survivor_3', 'survivor_4'];
const DEFAULT_SLOT_ROLES = {
    hunter: 'hunter',
    survivor_1: 'survivor_1',
    survivor_2: 'survivor_2',
    survivor_3: 'survivor_3',
    survivor_4: 'survivor_4'
};
export const VALID_SLOT_ROLES = ['hunter', 'survivor_1', 'survivor_2', 'survivor_3', 'survivor_4'];

const SHADOW_DEFAULTS = {
    mapSize: 1024,
    near: 0.5,
    far: 50,
    bias: -0.0001,
    normalBias: 0.02,
    radius: 4,
    cameraBounds: 15
};

export const SHADOW_MAP_TYPES = {
    Basic: 0,
    PCF: 1,
    VSM: 3
};

export const SKYBOX_MAPPINGS = {
    Equirectangular: THREE.EquirectangularReflectionMapping,
    UV: THREE.UVMapping
};

// Image-based lighting source for PBR materials. Without one, metallic surfaces have
// nothing to reflect and render black. 'Skybox' reuses an equirectangular skybox image;
// it falls back to 'Studio' when no usable skybox is set.
export const ENVIRONMENT_MODES = ['None', 'Studio', 'Skybox', 'Scene'];

// Lights baked into the scene .glb or uploaded assets. Blender exports physical units
// (lux / candela, ~683x Blender's watts), orders of magnitude above the editor's lights, so
// they're off by default and fileLightsIntensity is relative to Blender's own strength values.
const LUMENS_PER_WATT = 683;
// Pre-0.11 builds always showed them at raw x 0.3; scenes saved back then keep that look.
const LEGACY_FILE_LIGHTS_INTENSITY = 0.3 * LUMENS_PER_WATT;
export const FILE_LIGHTS_INTENSITY_RANGE = [0.01, 300];

export const TONE_MAPPING_TYPES = {
    None: THREE.NoToneMapping,
    Linear: THREE.LinearToneMapping,
    Reinhard: THREE.ReinhardToneMapping,
    Cineon: THREE.CineonToneMapping,
    ACESFilmic: THREE.ACESFilmicToneMapping,
    AgX: THREE.AgXToneMapping ?? 6,
    Neutral: THREE.NeutralToneMapping ?? 7
};

const WORLD_DEFAULTS = {
    backgroundColor: '#1a1a2e',
    backgroundColorBinding: 'static',
    // Optional user-uploaded panorama as a data URL. When set, replaces backgroundColor
    // as the scene background.
    skyboxImage: null,
    // Blend factor: 0 = image invisible (color only), 1 = image fully opaque covers color.
    skyboxImageOpacity: 1.0,
    // 'Equirectangular' wraps a 2:1 panorama around the scene; 'UV' flat-maps the image.
    skyboxMapping: 'Equirectangular',
    // When true, both color and image are ignored; scene.background = null so the
    // canvas renders transparent (for OBS browser sources).
    transparentBackground: false,
    shadowsEnabled: true,
    shadowMapType: 'PCF',
    shadowMapSize: SHADOW_DEFAULTS.mapSize,
    shadowBias: SHADOW_DEFAULTS.bias,
    shadowNormalBias: SHADOW_DEFAULTS.normalBias,
    shadowRadius: SHADOW_DEFAULTS.radius,
    // Directional-light shadow frustum: bigger bounds cover more area but lose sharpness.
    directionalShadowBounds: SHADOW_DEFAULTS.cameraBounds,
    directionalShadowFar: SHADOW_DEFAULTS.far,
    toneMapping: 'ACESFilmic',
    toneMappingExposure: 1.0,
    // New scenes get studio reflections so metallic materials don't render black.
    environment: 'Studio',
    environmentIntensity: 0.4,
    // 'Scene' environment: captures of the stage around the characters per second (0 = once).
    environmentRefreshRate: 2,
    // Fresnel edge glow on characters (scene/rimLight.js).
    rimLightEnabled: false,
    rimLightColor: '#ffffff',
    rimLightIntensity: 0.6,
    rimLightSharpness: 3,
    // Drifting glowing dust (scene/atmosphere.js). Off by default.
    atmosphereEnabled: false,
    atmosphereCount: 600,
    atmosphereColor: '#9fd8ff',
    atmosphereSize: 0.1,
    atmosphereOpacity: 0.7,
    atmosphereSpeed: 1,
    // Distance fog (glTF can't carry Blender volumes/haze). 'Linear' = three.Fog (near/far),
    // 'Exponential' = three.FogExp2 (density). Off by default so existing scenes are unchanged.
    fogEnabled: false,
    fogType: 'Linear',
    fogColor: '#b9b4c4',
    fogMatchSkybox: true, // use the skybox colour so fogged geometry blends into the sky
    fogNear: 20,
    fogFar: 150,
    fogDensity: 0.01,
    fileLightsEnabled: false,
    fileLightsIntensity: 1.0,
    // Ordered post-processing filter stack; each: { type, enabled, ...params }.
    // Passes are applied top-to-bottom between the scene RenderPass and OutputPass.
    postFx: [],
    // Character intro/outro transitions. Delays are in ms; fadeDuration applies to both
    // fade-in and fade-out when fade is enabled.
    characterFadeEnabled: true,
    characterFadeDuration: 400,
    characterIntroDelay: 0,
    characterOutroDelay: 0
};

export const LENS_DEFAULTS = { dofBlur: 6, dofMode: 'auto', dofFocus: 10, dofTarget: 'characters' };
export const LENS_MODES = ['auto', 'fixed', 'follow'];

function newId(prefix) {
    if (crypto && crypto.randomUUID) return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
    return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

function hexToInt(hex) {
    if (typeof hex === 'number') return hex;
    if (typeof hex !== 'string') return 0xffffff;
    return parseInt(hex.replace('#', '0x'));
}

function resolveColor(hex, binding) {
    if (binding && binding !== 'static') {
        const bound = getTeamColor(binding);
        if (bound) return bound;
    }
    return hex;
}

function intToHex(n) {
    return '#' + n.toString(16).padStart(6, '0');
}

// Volumetric spot-cone shader — fresnel makes silhouette edges pick up more density
// (mimicking longer view-ray travel through the illuminated volume), length falloff
// keeps it brightest near the emitter, tip-soft avoids a hard point at the source.
const SPOT_CONE_VERTEX = /* glsl */`
varying vec3 vLocalPos;
varying vec3 vWorldNormal;
varying vec3 vViewDir;
void main() {
    vLocalPos = position;
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vViewDir = normalize(cameraPosition - worldPos.xyz);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
}`;
const SPOT_CONE_FRAGMENT = /* glsl */`
uniform vec3 uColor;
uniform float uOpacity;
uniform float uLength;
uniform float uMaxRadius;
varying vec3 vLocalPos;
varying vec3 vWorldNormal;
varying vec3 vViewDir;
void main() {
    float heightT = clamp(-vLocalPos.y / uLength, 0.0, 1.0);
    float lengthFalloff = pow(1.0 - heightT, 1.5);
    float tipSoft = smoothstep(0.0, 0.03, heightT);
    float NdotV = abs(dot(normalize(vWorldNormal), normalize(vViewDir)));
    float fresnel = pow(1.0 - NdotV, 2.5);
    float coneR = max(uMaxRadius * heightT, 1e-4);
    float radial = clamp(length(vLocalPos.xz) / coneR, 0.0, 1.0);
    float coreGlow = pow(1.0 - radial, 3.0);
    float alpha = uOpacity * lengthFalloff * tipSoft * (fresnel + 0.35 * coreGlow);
    gl_FragColor = vec4(uColor, alpha);
}`;

function vecToArr(v) {
    if (Array.isArray(v)) return [v[0] || 0, v[1] || 0, v[2] || 0];
    if (v && typeof v === 'object') return [v.x || 0, v.y || 0, v.z || 0];
    return [0, 0, 0];
}

function configureShadow(light, extras = {}, world = WORLD_DEFAULTS) {
    const mapSize = extras.shadowMapSize ?? world.shadowMapSize ?? SHADOW_DEFAULTS.mapSize;
    light.shadow.mapSize.width = mapSize;
    light.shadow.mapSize.height = mapSize;
    light.shadow.camera.near = SHADOW_DEFAULTS.near;
    light.shadow.camera.far = extras.shadowFar
        ?? world.directionalShadowFar
        ?? SHADOW_DEFAULTS.far;
    light.shadow.bias = world.shadowBias ?? SHADOW_DEFAULTS.bias;
    light.shadow.normalBias = world.shadowNormalBias ?? SHADOW_DEFAULTS.normalBias;
    light.shadow.radius = world.shadowRadius ?? SHADOW_DEFAULTS.radius;
    if (light.shadow.map) {
        light.shadow.map.dispose();
        light.shadow.map = null;
    }
    if (light.isDirectionalLight) {
        const b = extras.shadowBounds
            ?? world.directionalShadowBounds
            ?? SHADOW_DEFAULTS.cameraBounds;
        light.shadow.camera.left = -b;
        light.shadow.camera.right = b;
        light.shadow.camera.top = b;
        light.shadow.camera.bottom = -b;
    }
    // Must update AFTER bounds/far are set, or the new frustum won't take effect.
    if (light.shadow.camera.updateProjectionMatrix) {
        light.shadow.camera.updateProjectionMatrix();
    }
}

class Registry extends EventTarget {
    constructor() {
        super();
        this.scene = null;
        this.liveCameraRef = null;
        this.rendererRef = null;
        this.lights = new Map();
        this.slots = new Map();
        this.assets = new Map();
        this.fileLights = [];
        // Lights whose shadow was switched off because the GPU ran out of texture units.
        this.shadowLimited = new Set();
        this.liveCamera = {
            position: [8, 6, 8],
            rotation: [0, 0, 0],
            fov: 50,
            // Lens / depth of field (used when the Depth of field filter is on). Animatable.
            // dofMode: 'auto' (focus on what is in frame), 'fixed' (dofFocus distance) or
            // 'follow' (keep dofTarget in focus: 'characters', 'slot:<id>', 'light:<id>', 'asset:<id>').
            ...LENS_DEFAULTS
        };
        // Static "committed" mirrors — only mutated by explicit user commits, never by
        // animation. serialize() reads these so playback/scrub can never leak into the
        // saved static state. staticLight/Slot/Asset maps mirror the spec, keyed by id.
        this.staticLiveCamera = {
            ...this.liveCamera,
            position: [...this.liveCamera.position],
            rotation: [...this.liveCamera.rotation]
        };
        this.staticLights = new Map();
        this.staticSlots = new Map();
        this.staticAssets = new Map();
        this.world = { ...WORLD_DEFAULTS };
        this.staticWorld = { ...this.world };
        onTeamColorsChange(() => this.reapplyBoundColors());
    }

    reapplyBoundColors() {
        for (const [id, entry] of this.lights) {
            const usesBinding = (entry.spec.colorBinding && entry.spec.colorBinding !== 'static')
                || (entry.spec.groundColorBinding && entry.spec.groundColorBinding !== 'static');
            if (!usesBinding) continue;
            this._applyLightSpec(entry.threeObject, entry.spec);
            this._syncSpotCone(entry);
            this.emit('lights:update', { id, spec: entry.spec, threeObject: entry.threeObject });
        }
        if (this.world.backgroundColorBinding && this.world.backgroundColorBinding !== 'static') {
            this._applyWorldSpec();
            this.emit('world:update', { spec: { ...this.world } });
        }
    }

    init(scene, liveCamera, renderer = null) {
        this.scene = scene;
        this.liveCameraRef = liveCamera;
        this.rendererRef = renderer;
        if (renderer?.debug) renderer.debug.onShaderError = (gl, program, vs, fs) => this._onShaderError(gl, program, vs, fs);
        this.liveCamera.position = vecToArr(liveCamera.position);
        this.liveCamera.rotation = [liveCamera.rotation.x, liveCamera.rotation.y, liveCamera.rotation.z];
        this.liveCamera.fov = liveCamera.fov;
        this._applyLens();
        if (scene?.background?.getHexString) {
            this.world.backgroundColor = '#' + scene.background.getHexString();
        }
        if (renderer?.shadowMap) {
            this.world.shadowsEnabled = !!renderer.shadowMap.enabled;
            const t = renderer.shadowMap.type;
            for (const [name, val] of Object.entries(SHADOW_MAP_TYPES)) {
                if (val === t) { this.world.shadowMapType = name; break; }
            }
        }
        if (renderer) {
            const tm = renderer.toneMapping;
            for (const [name, val] of Object.entries(TONE_MAPPING_TYPES)) {
                if (val === tm) { this.world.toneMapping = name; break; }
            }
            if (typeof renderer.toneMappingExposure === 'number') {
                this.world.toneMappingExposure = renderer.toneMappingExposure;
            }
        }
        // Scenes without saved settings never hydrate, so apply the default environment here.
        this._applyEnvironment();
        this._commitStatic();
    }

    // Snapshot the current registry state into the static mirrors. Called after init/hydrate
    // so the mirrors start in sync, and after any user commit via updateXxx.
    _commitStatic() {
        this.staticLiveCamera = { ...this.liveCamera, position: [...this.liveCamera.position], rotation: [...this.liveCamera.rotation] };
        this.staticWorld = { ...this.world };
        this.staticLights.clear();
        for (const [id, entry] of this.lights) this.staticLights.set(id, this._cloneLightSpec(entry.spec));
        this.staticSlots.clear();
        for (const [id, spec] of this.slots) this.staticSlots.set(id, this._cloneSlotSpec(spec));
        this.staticAssets.clear();
        for (const [id, entry] of this.assets) this.staticAssets.set(id, this._cloneAssetSpec(entry.spec));
    }

    _cloneLightSpec(spec) {
        return {
            ...spec,
            position: [...(spec.position || [])],
            target: [...(spec.target || [])],
            extras: { ...(spec.extras || {}) }
        };
    }
    _cloneSlotSpec(spec) {
        return {
            ...spec,
            position: [...(spec.position || [])],
            rotation: [...(spec.rotation || [])],
            scale: [...(spec.scale || [])]
        };
    }
    _cloneAssetSpec(spec) {
        return {
            ...spec,
            position: [...(spec.position || [])],
            rotation: [...(spec.rotation || [])],
            scale: [...(spec.scale || [])]
        };
    }

    emit(type, detail) {
        this.dispatchEvent(new CustomEvent(type, { detail }));
        this.dispatchEvent(new CustomEvent('change', { detail: { type, ...detail } }));
    }

    addLight(spec) {
        const id = spec.id || newId('light');
        const normalized = this._normalizeLightSpec({ ...spec, id });
        const threeObject = this._createThreeLight(normalized);
        const entry = { spec: normalized, threeObject, coneMesh: null };
        this.lights.set(id, entry);
        this.staticLights.set(id, this._cloneLightSpec(normalized));
        this.scene.add(threeObject);
        if (threeObject.target && threeObject.target.parent !== this.scene) {
            this.scene.add(threeObject.target);
        }
        this._syncSpotCone(entry);
        this.emit('lights:add', { id, spec: normalized, threeObject });
        return id;
    }

    removeLight(id) {
        const entry = this.lights.get(id);
        if (!entry) return;
        this.scene.remove(entry.threeObject);
        if (entry.threeObject.target && entry.threeObject.target.parent === this.scene) {
            this.scene.remove(entry.threeObject.target);
        }
        if (entry.threeObject.dispose) entry.threeObject.dispose();
        this._disposeSpotCone(entry);
        this.lights.delete(id);
        this.staticLights.delete(id);
        this.emit('lights:remove', { id });
    }

    updateLight(id, partial, opts = {}) {
        const entry = this.lights.get(id);
        if (!entry) return;
        // Spot tracking: when only position moves, slide the target with it so the cone
        // keeps its aim. Y is held so vertical moves don't shift the floor-spot.
        if (opts.trackSpotTarget && entry.spec.type === 'Spot' && partial.position) {
            const newPos = vecToArr(partial.position);
            const oldPos = entry.spec.position;
            const oldTgt = entry.spec.target;
            const targetSupplied = Array.isArray(partial.target) || (partial.target && typeof partial.target === 'object');
            const targetUnchanged = !targetSupplied || (() => {
                const t = vecToArr(partial.target);
                return Math.abs(t[0] - oldTgt[0]) < 1e-6
                    && Math.abs(t[1] - oldTgt[1]) < 1e-6
                    && Math.abs(t[2] - oldTgt[2]) < 1e-6;
            })();
            if (targetUnchanged) {
                const dx = newPos[0] - oldPos[0];
                const dz = newPos[2] - oldPos[2];
                partial = {
                    ...partial,
                    target: [oldTgt[0] + dx, oldTgt[1], oldTgt[2] + dz]
                };
            }
        }
        const newSpec = { ...entry.spec, ...partial };
        if (partial.type && partial.type !== entry.spec.type) {
            this.removeLight(id);
            return this.addLight(newSpec);
        }
        entry.spec = newSpec;
        this.staticLights.set(id, this._cloneLightSpec(newSpec));
        this._applyLightSpec(entry.threeObject, newSpec);
        this._syncSpotCone(entry);
        this.emit('lights:update', { id, spec: newSpec, threeObject: entry.threeObject, partial });
    }

    getLight(id) {
        return this.lights.get(id);
    }

    listLights() {
        return Array.from(this.lights.values()).map(e => e.spec);
    }

    _normalizeLightSpec(spec) {
        return {
            id: spec.id,
            name: spec.name || spec.id,
            type: spec.type || 'Directional',
            color: spec.color ?? '#ffffff',
            colorBinding: spec.colorBinding ?? 'static',
            groundColor: spec.groundColor ?? '#444444',
            groundColorBinding: spec.groundColorBinding ?? 'static',
            intensity: spec.intensity ?? 1.0,
            position: vecToArr(spec.position ?? [0, 5, 0]),
            target: vecToArr(spec.target ?? [0, 0, 0]),
            castShadow: spec.castShadow ?? false,
            extras: { ...(spec.extras || {}) }
        };
    }

    _createThreeLight(spec) {
        const colorInt = hexToInt(resolveColor(spec.color, spec.colorBinding));
        let light;
        switch (spec.type) {
            case 'Ambient':
                light = new THREE.AmbientLight(colorInt, spec.intensity);
                break;
            case 'Hemisphere':
                light = new THREE.HemisphereLight(colorInt, hexToInt(resolveColor(spec.groundColor, spec.groundColorBinding)), spec.intensity);
                light.position.set(...spec.position);
                break;
            case 'Point':
                light = new THREE.PointLight(
                    colorInt,
                    spec.intensity,
                    spec.extras.distance ?? 0,
                    spec.extras.decay ?? 2
                );
                light.position.set(...spec.position);
                break;
            case 'Spot':
                light = new THREE.SpotLight(
                    colorInt,
                    spec.intensity,
                    spec.extras.distance ?? 0,
                    spec.extras.angle ?? Math.PI / 6,
                    spec.extras.penumbra ?? 0.1,
                    spec.extras.decay ?? 2
                );
                light.position.set(...spec.position);
                light.target.position.set(...spec.target);
                break;
            case 'Directional':
            default:
                light = new THREE.DirectionalLight(colorInt, spec.intensity);
                light.position.set(...spec.position);
                light.target.position.set(...spec.target);
                break;
        }
        if (spec.castShadow && !this.shadowLimited.has(spec.id) && (light.isDirectionalLight || light.isPointLight || light.isSpotLight)) {
            light.castShadow = true;
            configureShadow(light, spec.extras, this.world);
        }
        light.userData.registryId = spec.id;
        return light;
    }

    _applyLightSpec(light, spec) {
        const colorInt = hexToInt(resolveColor(spec.color, spec.colorBinding));
        if (light.color) light.color.setHex(colorInt);
        if (light.isHemisphereLight && spec.groundColor) {
            light.groundColor.setHex(hexToInt(resolveColor(spec.groundColor, spec.groundColorBinding)));
        }
        light.intensity = spec.intensity;
        if (light.position && !light.isAmbientLight) {
            light.position.set(...spec.position);
        }
        if (light.target && (light.isDirectionalLight || light.isSpotLight)) {
            light.target.position.set(...spec.target);
        }
        if (light.isPointLight || light.isSpotLight) {
            if (spec.extras.distance != null) light.distance = spec.extras.distance;
            if (spec.extras.decay != null) light.decay = spec.extras.decay;
        }
        if (light.isSpotLight) {
            if (spec.extras.angle != null) light.angle = spec.extras.angle;
            if (spec.extras.penumbra != null) light.penumbra = spec.extras.penumbra;
        }
        const wantShadow = !!spec.castShadow && !this.shadowLimited.has(spec.id);
        if (wantShadow !== light.castShadow) {
            light.castShadow = wantShadow;
            if (light.castShadow) configureShadow(light, spec.extras, this.world);
        }
    }

    _syncSpotCone(entry) {
        const spec = entry.spec;
        const wantsCone = spec.type === 'Spot' && !!spec.extras?.visibleCone;
        if (!wantsCone) { this._disposeSpotCone(entry); return; }

        const angle = spec.extras?.angle ?? Math.PI / 6;
        // SpotLight distance of 0 = infinite; fall back to the distance from light to target.
        const specDist = spec.extras?.distance ?? 0;
        const fallback = new THREE.Vector3(...spec.position).distanceTo(new THREE.Vector3(...spec.target)) || 10;
        const length = specDist > 0 ? specDist : fallback;
        const radius = Math.max(0.001, length * Math.tan(angle));
        const color = new THREE.Color(hexToInt(resolveColor(spec.color, spec.colorBinding)));
        const opacity = Math.max(0, Math.min(1, spec.extras?.coneOpacity ?? 0.2));

        // Cheap path: same geometry size, just update uniforms + orientation.
        const cur = entry.coneMesh;
        if (cur && cur.userData.length === length && cur.userData.radius === radius) {
            cur.material.uniforms.uColor.value.copy(color);
            cur.material.uniforms.uOpacity.value = opacity;
            this._orientSpotCone(cur, spec);
            return;
        }

        this._disposeSpotCone(entry);
        const geom = new THREE.ConeGeometry(radius, length, 48, 1, true);
        // ConeGeometry has tip at +Y; shift so tip sits at origin pointing -Y.
        geom.translate(0, -length / 2, 0);
        const material = new THREE.ShaderMaterial({
            uniforms: {
                uColor: { value: color },
                uOpacity: { value: opacity },
                uLength: { value: length },
                uMaxRadius: { value: radius }
            },
            vertexShader: SPOT_CONE_VERTEX,
            fragmentShader: SPOT_CONE_FRAGMENT,
            transparent: true,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
            side: THREE.DoubleSide
        });
        const mesh = new THREE.Mesh(geom, material);
        mesh.userData.length = length;
        mesh.userData.radius = radius;
        mesh.renderOrder = 1;
        this._orientSpotCone(mesh, spec);
        this.scene.add(mesh);
        entry.coneMesh = mesh;
    }

    _orientSpotCone(mesh, spec) {
        const from = new THREE.Vector3(...spec.position);
        const to = new THREE.Vector3(...spec.target);
        const dir = to.sub(from);
        if (dir.lengthSq() === 0) dir.set(0, -1, 0);
        dir.normalize();
        // Align cone's -Y axis (its downward direction) with the light-to-target vector.
        const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir);
        mesh.position.set(...spec.position);
        mesh.quaternion.copy(q);
    }

    _disposeSpotCone(entry) {
        if (!entry.coneMesh) return;
        this.scene.remove(entry.coneMesh);
        entry.coneMesh.geometry.dispose();
        entry.coneMesh.material.dispose();
        entry.coneMesh = null;
    }

    // Sync cone color and orientation from the live three.js light — used by the sequencer,
    // which mutates the light object directly and bypasses spec (and thus _syncSpotCone).
    // Doesn't rebuild geometry (angle/distance size drift is not handled — would need per-frame
    // geometry rebuilds during animation, which is prohibitively expensive).
    syncSpotConeLive(id) {
        const entry = this.lights.get(id);
        if (!entry?.coneMesh) return;
        const light = entry.threeObject;
        if (!light.isSpotLight) return;
        const cone = entry.coneMesh;
        cone.material.uniforms.uColor.value.copy(light.color);
        const from = light.position;
        const to = light.target?.position ?? from;
        const dir = new THREE.Vector3().subVectors(to, from);
        if (dir.lengthSq() === 0) dir.set(0, -1, 0);
        dir.normalize();
        const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir);
        cone.position.copy(from);
        cone.quaternion.copy(q);
    }

    addSlot(spec) {
        const role = spec.role || spec.id;
        if (!VALID_SLOT_ROLES.includes(role)) {
            console.warn(`Rejected slot with invalid role: ${role}`);
            return null;
        }
        if (this.slots.has(role)) {
            console.warn(`Slot with role "${role}" already exists`);
            return null;
        }
        const id = role; // identity is the role itself
        const normalized = this._normalizeSlotSpec({ ...spec, id, role });
        this.slots.set(id, normalized);
        this.staticSlots.set(id, this._cloneSlotSpec(normalized));
        this.emit('slots:add', { id, spec: normalized });
        return id;
    }

    availableRoles() {
        return VALID_SLOT_ROLES.filter(r => !this.slots.has(r));
    }

    removeSlot(id) {
        if (!this.slots.has(id)) return;
        this.slots.delete(id);
        this.staticSlots.delete(id);
        this.emit('slots:remove', { id });
    }

    updateSlot(id, partial) {
        const cur = this.slots.get(id);
        if (!cur) return;
        const newSpec = this._normalizeSlotSpec({ ...cur, ...partial });
        this.slots.set(id, newSpec);
        this.staticSlots.set(id, this._cloneSlotSpec(newSpec));
        this.emit('slots:update', { id, spec: newSpec, partial });
    }

    getSlot(id) {
        return this.slots.get(id);
    }

    listSlots() {
        return Array.from(this.slots.values());
    }

    _normalizeSlotSpec(spec) {
        const role = spec.role || DEFAULT_SLOT_ROLES[spec.id] || spec.id;
        // Slots scale uniformly; max keeps legacy non-uniform saves from shrinking.
        const s = vecToArr(spec.scale ?? [1, 1, 1]);
        const u = Math.max(s[0], s[1], s[2]) || 1;
        return {
            id: spec.id,
            role,
            label: spec.label || role,
            position: vecToArr(spec.position ?? [0, 0, 0]),
            rotation: vecToArr(spec.rotation ?? [0, 0, 0]),
            scale: [u, u, u],
            pickDelay: Math.max(0, Number(spec.pickDelay) || 0)
        };
    }

    seedDefaultSlots(dummyTransforms) {
        DEFAULT_SLOT_IDS.forEach((id) => {
            if (this.slots.has(id)) return;
            let t;
            if (id === 'hunter' && dummyTransforms && dummyTransforms.hunter) {
                t = dummyTransforms.hunter;
            } else if (id.startsWith('survivor_') && dummyTransforms) {
                const idx = parseInt(id.split('_')[1]) - 1;
                t = dummyTransforms.survivors[idx];
            }
            const spec = {
                id,
                role: DEFAULT_SLOT_ROLES[id],
                label: id,
                position: t ? vecToArr(t.position) : [0, 0, 0],
                rotation: t ? [t.rotation.x, t.rotation.y, t.rotation.z] : [0, 0, 0],
                scale: t ? vecToArr(t.scale) : [1, 1, 1]
            };
            this.addSlot(spec);
        });
    }

    resolveCharacterPositions() {
        const result = { hunter: null, survivors: [null, null, null, null] };
        for (const slot of this.slots.values()) {
            const transform = {
                position: new THREE.Vector3(...slot.position),
                rotation: new THREE.Euler(...slot.rotation),
                scale: new THREE.Vector3(...slot.scale)
            };
            if (slot.role === 'hunter') {
                result.hunter = transform;
            } else if (slot.role && slot.role.startsWith('survivor_')) {
                const idx = parseInt(slot.role.split('_')[1]) - 1;
                if (idx >= 0 && idx < 4) result.survivors[idx] = transform;
            }
        }
        return result;
    }

    updateLiveCamera(partial) {
        // Legacy saves stored target instead of rotation; convert via lookAt.
        if (partial.target && !partial.rotation && this.liveCameraRef) {
            const t = vecToArr(partial.target);
            const tmpPos = partial.position
                ? vecToArr(partial.position)
                : [...this.liveCamera.position];
            const cam = this.liveCameraRef;
            const savedPos = cam.position.clone();
            const savedRot = cam.rotation.clone();
            cam.position.set(...tmpPos);
            cam.lookAt(t[0], t[1], t[2]);
            partial.rotation = [cam.rotation.x, cam.rotation.y, cam.rotation.z];
            cam.position.copy(savedPos);
            cam.rotation.copy(savedRot);
            delete partial.target;
        }

        Object.assign(this.liveCamera, partial);
        // Mirror into the static committed state — user commit.
        this.staticLiveCamera = {
            ...this.liveCamera,
            position: [...this.liveCamera.position],
            rotation: [...this.liveCamera.rotation]
        };

        if (this.liveCameraRef) {
            if (partial.position) this.liveCameraRef.position.set(...vecToArr(partial.position));
            if (partial.rotation) {
                this.liveCameraRef.rotation.set(
                    partial.rotation[0],
                    partial.rotation[1],
                    partial.rotation[2]
                );
            }
            if (partial.fov != null) {
                this.liveCameraRef.fov = partial.fov;
                this.liveCameraRef.updateProjectionMatrix();
            }
            this._applyLens();
        }
        this.emit('liveCamera:update', { spec: this.liveCamera, partial });
    }

    updateWorld(partial) {
        Object.assign(this.world, partial);
        this.staticWorld = { ...this.world };
        this._applyWorldSpec();
        this.emit('world:update', { spec: { ...this.world } });
    }

    _applyWorldSpec() {
        // Editor gets a checkerboard so transparency is legible; OBS/browser stays truly transparent.
        if (typeof document !== 'undefined') {
            const on = !!this.world.transparentBackground;
            document.documentElement.classList.toggle('transparent-bg', on && !DEV);
            document.documentElement.classList.toggle('transparent-bg-editor', on && DEV);
        }
        if (this.scene) {
            if (this.world.transparentBackground) {
                this._disposeSkyboxTexture();
                this.scene.background = null;
            } else if (this.world.skyboxImage) {
                this._applySkyboxImage(this.world.skyboxImage);
            } else {
                this._disposeSkyboxTexture();
                const effective = resolveColor(this.world.backgroundColor, this.world.backgroundColorBinding);
                if (effective) {
                    const colorInt = hexToInt(effective);
                    if (this.scene.background?.isColor) {
                        this.scene.background.setHex(colorInt);
                    } else {
                        this.scene.background = new THREE.Color(colorInt);
                    }
                }
            }
        }
        if (this.rendererRef?.shadowMap) {
            this.rendererRef.shadowMap.enabled = !!this.world.shadowsEnabled;
            const typeVal = SHADOW_MAP_TYPES[this.world.shadowMapType];
            if (typeVal != null && this.rendererRef.shadowMap.type !== typeVal) {
                this.rendererRef.shadowMap.type = typeVal;
                this.rendererRef.shadowMap.needsUpdate = true;
                // Material recompile needed: shadow map sampler is baked into the shader.
                this.scene?.traverse(obj => {
                    if (obj.material) {
                        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
                        mats.forEach(m => { m.needsUpdate = true; });
                    }
                });
            }
        }
        if (this.rendererRef) {
            const tmVal = TONE_MAPPING_TYPES[this.world.toneMapping];
            if (tmVal != null && this.rendererRef.toneMapping !== tmVal) {
                this.rendererRef.toneMapping = tmVal;
                // Material recompile needed: tone mapping is baked into the shader via #define.
                this.scene?.traverse(obj => {
                    if (obj.material) {
                        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
                        mats.forEach(m => { m.needsUpdate = true; });
                    }
                });
            }
            if (typeof this.world.toneMappingExposure === 'number') {
                this.rendererRef.toneMappingExposure = this.world.toneMappingExposure;
            }
        }
        this._applyEnvironment();
        this._applyFog();
        this._applyFileLights();
        setRimLight(this.world);
        if (!this._atmosphere && this.scene && this.rendererRef) this._atmosphere = new Atmosphere(this.scene, this.rendererRef);
        this._atmosphere?.apply(this.world);
        for (const entry of this.lights.values()) {
            if (entry.threeObject.castShadow) {
                configureShadow(entry.threeObject, entry.spec.extras, this.world);
            }
        }
    }

    // Composites the skybox as color-fill + image drawn at world.skyboxImageOpacity into a
    // canvas texture, so the color shows through wherever the image is transparent OR when
    // the opacity slider is < 1. Static images and GIFs use the same pipeline; GIFs additionally
    // spin a rAF loop to snapshot the animated <img> each frame.
    _applySkyboxImage(dataUrl) {
        const mapping = SKYBOX_MAPPINGS[this.world.skyboxMapping] ?? THREE.EquirectangularReflectionMapping;
        if (this._skyboxImgSource === dataUrl && this._skyboxImg && this._skyboxCanvas) {
            this._composeSkybox();
            this._rebindSkyboxTexture(mapping);
            return;
        }

        this._disposeSkyboxTexture();
        const isGif = dataUrl.startsWith('data:image/gif');
        const img = document.createElement('img');
        img.onload = () => {
            // Race: user cleared/replaced the image while this was loading.
            if (this.world.skyboxImage !== dataUrl) return;
            this._skyboxImg = img;
            this._skyboxImgSource = dataUrl;
            const canvas = document.createElement('canvas');
            canvas.width = img.naturalWidth;
            canvas.height = img.naturalHeight;
            this._skyboxCanvas = canvas;
            this._skyboxCanvasCtx = canvas.getContext('2d');
            this._composeSkybox();
            this._rebindSkyboxTexture(mapping);
            if (isGif) {
                this._skyboxGif = { rafId: 0 };
                this._gifTick();
            }
        };
        img.onerror = () => console.error('Failed to load skybox image');
        img.src = dataUrl;
    }

    // Dispose the old texture and bind a fresh CanvasTexture over the same canvas.
    // Reassigning scene.background is the reliable path — CanvasTexture.needsUpdate alone
    // has been observed not to re-upload for scene.background in the current three.js build.
    _rebindSkyboxTexture(mapping) {
        if (!this._skyboxCanvas) return;
        if (this._skyboxTexture) this._skyboxTexture.dispose();
        const tex = new THREE.CanvasTexture(this._skyboxCanvas);
        tex.mapping = mapping;
        tex.colorSpace = THREE.SRGBColorSpace;
        if (this.rendererRef?.capabilities?.getMaxAnisotropy) {
            tex.anisotropy = this.rendererRef.capabilities.getMaxAnisotropy();
        }
        this._skyboxTexture = tex;
        if (this.scene) this.scene.background = tex;
        this._applyEnvironment();
    }

    // Re-applies the saved (rest) state of lights, assets and the live camera to the scene,
    // undoing whatever a sequence left behind. Slots are re-posed by the caller.
    restoreRestPose() {
        for (const entry of this.lights.values()) {
            this._applyLightSpec(entry.threeObject, entry.spec);
            this._syncSpotCone(entry);
        }
        for (const entry of this.assets.values()) {
            if (entry.root) this._applyAssetSpec(entry, entry.spec);
        }
        const cam = this.liveCameraRef;
        if (cam) {
            cam.position.set(...this.liveCamera.position);
            cam.rotation.set(...this.liveCamera.rotation);
            if (cam.fov !== this.liveCamera.fov) {
                cam.fov = this.liveCamera.fov;
                cam.updateProjectionMatrix();
            }
            this._applyLens();
        }
    }

    // The live camera's lens lives on the three.js camera (userData.lens) so animation playback
    // (which writes the camera directly) and the static spec drive it the same way.
    _applyLens() {
        const cam = this.liveCameraRef;
        if (!cam) return;
        const s = this.liveCamera;
        cam.userData.lens = { dofBlur: s.dofBlur, dofMode: s.dofMode, dofFocus: s.dofFocus, dofTarget: s.dofTarget };
    }

    // Resolved lens for rendering: { blur, focus } where focus is a view-space depth, or 0 for
    // auto focus. `key` changes whenever the focus subject changes (the filter eases those).
    lensFor(camera) {
        const lens = camera?.userData?.lens;
        if (!lens) return null;
        const blur = Number.isFinite(lens.dofBlur) ? lens.dofBlur : LENS_DEFAULTS.dofBlur;
        if (lens.dofMode === 'fixed') return { blur, focus: Math.max(0.1, lens.dofFocus || 0.1), key: 'fixed' };
        if (lens.dofMode === 'follow') {
            const p = this._focusPoint(lens.dofTarget);
            if (p) {
                camera.updateMatrixWorld();
                const depth = -p.applyMatrix4(camera.matrixWorldInverse).z;
                return { blur, focus: Math.max(0.1, depth), key: 'follow:' + lens.dofTarget };
            }
        }
        return { blur, focus: 0, key: 'auto' };
    }

    // Lights with a glow flare (extras.flare), resolved for `camera`: live position, colour and
    // intensity, so light animations drive the flare. Intensity 10 = the flare's set strength.
    listFlares(camera) {
        const out = [];
        if (!camera) return out;
        const camPos = camera.getWorldPosition(new THREE.Vector3());
        for (const entry of this.lights.values()) {
            const x = entry.spec.extras || {};
            if (!(x.flare > 0) || !entry.threeObject.visible) continue;
            const position = entry.threeObject.getWorldPosition(new THREE.Vector3());
            const dist = Math.max(position.distanceTo(camPos), 0.5);
            const strength = (x.flareStrength ?? 1) * Math.min(Math.max(entry.threeObject.intensity / 10, 0), 4) * x.flare;
            if (strength <= 0.001) continue;
            out.push({
                position,
                color: entry.threeObject.color,
                strength,
                size: (x.flareSize ?? 0.12) * Math.min(Math.max(15 / dist, 0.4), 2.5),
                streak: x.flareStreak ?? 0.6
            });
        }
        return out;
    }

    _focusPoint(target) {
        const v = new THREE.Vector3();
        if (!target || target === 'characters') {
            const slots = this.listSlots();
            if (!slots.length) return null;
            for (const s of slots) v.add(new THREE.Vector3(...s.position));
            return v.divideScalar(slots.length).add(new THREE.Vector3(0, 1.25, 0));
        }
        if (target.startsWith('slot:')) {
            const s = this.slots.get(target.slice(5));
            return s ? v.set(...s.position).add(new THREE.Vector3(0, 1.25, 0)) : null;
        }
        if (target.startsWith('light:')) {
            const e = this.lights.get(target.slice(6));
            return e ? e.threeObject.getWorldPosition(v) : null;
        }
        if (target.startsWith('asset:')) {
            const e = this.assets.get(target.slice(6));
            return e?.root ? e.root.getWorldPosition(v) : null;
        }
        return null;
    }

    // ---------- Shadow budget ----------

    // Every shadow-casting light costs the shaders one texture unit; WebGL allows ~16 per shader
    // and textured PBR materials already use 6-7. Past that, objects silently stop rendering.
    // When that exact error shows up, drop one shadow (scene-file lights first, then the most
    // recently added light) and let three.js recompile; repeats until shaders fit.
    _onShaderError(gl, program, vs, fs) {
        const log = `${gl.getProgramInfoLog(program) || ''}\n${gl.getShaderInfoLog(fs) || ''}`;
        if (/texture image units/i.test(log) && this._dropOneShadow()) return;
        console.error('THREE.WebGLProgram: shader error', log, gl.getShaderInfoLog(vs) || '');
    }

    _dropOneShadow() {
        const fileLight = this.listFileLights().find(l => l.visible && l.castShadow);
        if (fileLight) {
            fileLight.castShadow = false;
            console.warn(`Shadow disabled on scene-file light "${fileLight.name}": GPU texture limit reached`);
            this.emit('lights:shadowLimit', { id: null });
            return true;
        }
        const entries = [...this.lights.values()].reverse();
        const entry = entries.find(e => e.threeObject.castShadow);
        if (!entry) return false;
        this.shadowLimited.add(entry.spec.id);
        entry.threeObject.castShadow = false;
        console.warn(`Shadow disabled on light "${entry.spec.name}": GPU texture limit reached`);
        this.emit('lights:shadowLimit', { id: entry.spec.id });
        return true;
    }

    // ---------- Lights shipped inside .glb files ----------

    registerFileLights(root) {
        root.traverse(o => {
            if (!o.isLight || o.userData.fileLight) return;
            o.userData.fileLight = { rawIntensity: o.intensity };
            this.fileLights.push(o);
        });
        this._applyFileLights();
    }

    // Drops lights whose asset has since been removed from the scene.
    listFileLights() {
        this.fileLights = this.fileLights.filter(l => {
            let p = l;
            while (p.parent) p = p.parent;
            return p === this.scene;
        });
        return this.fileLights;
    }

    _applyFileLights() {
        const on = !!this.world.fileLightsEnabled;
        const scale = (this.world.fileLightsIntensity ?? 1) / LUMENS_PER_WATT;
        for (const l of this.listFileLights()) {
            l.visible = on;
            l.intensity = l.userData.fileLight.rawIntensity * scale;
        }
    }

    _applyFog() {
        if (!this.scene) return;
        const w = this.world;
        if (!w.fogEnabled) {
            this.scene.fog = null;
            return;
        }
        const color = hexToInt(w.fogMatchSkybox
            ? (resolveColor(w.backgroundColor, w.backgroundColorBinding) || w.fogColor)
            : w.fogColor);
        if (w.fogType === 'Exponential') {
            // Reuse the fog object while its type stays the same: swapping it recompiles shaders.
            if (!this.scene.fog?.isFogExp2) this.scene.fog = new THREE.FogExp2(color, w.fogDensity);
            this.scene.fog.color.setHex(color);
            this.scene.fog.density = w.fogDensity;
        } else {
            if (!this.scene.fog?.isFog) this.scene.fog = new THREE.Fog(color, w.fogNear, w.fogFar);
            this.scene.fog.color.setHex(color);
            this.scene.fog.near = w.fogNear;
            this.scene.fog.far = Math.max(w.fogFar, w.fogNear + 0.1);
        }
    }

    _studioEnvironment() {
        if (!this._studioEnvTexture && this.rendererRef && !this.rendererRef.isWebGPURenderer) {
            const pmrem = new THREE.PMREMGenerator(this.rendererRef);
            const room = new RoomEnvironment(this.rendererRef);
            this._studioEnvTexture = pmrem.fromScene(room, 0.04).texture;
            room.dispose?.();
            pmrem.dispose();
        }
        return this._studioEnvTexture ?? null;
    }

    _applyEnvironment() {
        if (!this.scene) return;
        const mode = this.world.environment;
        let env = null;
        if (mode === 'Skybox' && this._skyboxTexture
            && this._skyboxTexture.mapping === THREE.EquirectangularReflectionMapping) {
            env = this._skyboxTexture;
        } else if (mode === 'Skybox' || mode === 'Studio') {
            env = this._studioEnvironment();
        } else if (mode === 'Scene') {
            // Studio until the first capture is ready (see tickEnvironment).
            env = this._sceneEnvTarget?.texture ?? this._studioEnvironment();
            const rate = this.world.environmentRefreshRate ?? 2;
            if (this._sceneEnvMode !== mode || this._sceneEnvRate !== rate) this._sceneEnvDirty = true;
            this._sceneEnvRate = rate;
        }
        this._sceneEnvMode = mode;
        this.scene.environment = env;
        // Since three r163 material.envMapIntensity no longer scales scene.environment.
        this.scene.environmentIntensity = typeof this.world.environmentIntensity === 'number' ? this.world.environmentIntensity : 1;
    }

    // 'Scene' environment: renders the stage from the characters' position into a cube map and
    // uses it (prefiltered) as scene.environment, so characters pick up the colours and glow
    // around them. Called every frame from the render loop; captures at the refresh rate.
    tickEnvironment(nowSeconds) {
        if (this.world.environment !== 'Scene' || !this.rendererRef || !this.scene) return;
        const rate = this.world.environmentRefreshRate ?? 2;
        const due = rate > 0 && nowSeconds - (this._sceneEnvLast ?? -Infinity) >= 1 / rate;
        if (!this._sceneEnvDirty && !due) return;
        this._sceneEnvDirty = false;
        this._sceneEnvLast = nowSeconds;
        this._captureSceneEnvironment();
    }

    // Recapture on the next frame (scene .glb or assets loaded, "Capture now").
    markEnvironmentDirty() {
        this._sceneEnvDirty = true;
        this._atmosphere?.invalidateBounds();   // stage content changed: refit the dust volume
    }

    tickAtmosphere(nowSeconds) {
        this._atmosphere?.update(nowSeconds);
    }

    _captureSceneEnvironment() {
        const renderer = this.rendererRef;
        if (!this._sceneCubeTarget) {
            this._sceneCubeTarget = new THREE.WebGLCubeRenderTarget(128, { type: THREE.HalfFloatType });
            this._sceneCubeCamera = new THREE.CubeCamera(0.05, 500, this._sceneCubeTarget);
            this._scenePmrem = new THREE.PMREMGenerator(renderer);
        }
        // Capture point: the middle of the character slots, at chest height.
        const slots = this.listSlots();
        const pos = new THREE.Vector3();
        for (const s of slots) pos.add(new THREE.Vector3(...s.position));
        if (slots.length) pos.divideScalar(slots.length);
        pos.y += 1.25;
        this._sceneCubeCamera.position.copy(pos);

        // Leave out the characters (the camera sits among them) and editor-only helpers.
        const hidden = [];
        for (const obj of this.scene.children) {
            if (obj.visible && (obj.userData.isCharacter || obj.userData.editorOnly)) {
                obj.visible = false;
                hidden.push(obj);
            }
        }
        // No environment during the capture, so it can't feed back into itself frame after
        // frame; reuse this frame's shadow maps instead of re-rendering them six times.
        const prevEnv = this.scene.environment;
        const prevAutoUpdate = renderer.shadowMap.autoUpdate;
        this.scene.environment = null;
        renderer.shadowMap.autoUpdate = false;
        try {
            this._sceneCubeCamera.update(renderer, this.scene);
        } finally {
            renderer.shadowMap.autoUpdate = prevAutoUpdate;
            this.scene.environment = prevEnv;
            hidden.forEach(obj => { obj.visible = true; });
        }
        this._sceneEnvTarget = this._scenePmrem.fromCubemap(this._sceneCubeTarget.texture, this._sceneEnvTarget);
        if (this.world.environment === 'Scene') this.scene.environment = this._sceneEnvTarget.texture;
    }

    _composeSkybox() {
        if (!this._skyboxCanvas || !this._skyboxImg) return;
        const ctx = this._skyboxCanvasCtx;
        const canvas = this._skyboxCanvas;
        const opacity = Math.max(0, Math.min(1, this.world.skyboxImageOpacity ?? 1));
        const bg = resolveColor(this.world.backgroundColor, this.world.backgroundColorBinding) || '#000000';
        ctx.globalAlpha = 1;
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        if (opacity > 0) {
            ctx.globalAlpha = opacity;
            ctx.drawImage(this._skyboxImg, 0, 0);
            ctx.globalAlpha = 1;
        }
    }

    _gifTick() {
        const g = this._skyboxGif;
        if (!g) return;
        g.rafId = requestAnimationFrame(() => this._gifTick());
        this._composeSkybox();
        if (this._skyboxTexture) this._skyboxTexture.needsUpdate = true;
    }

    _disposeSkyboxTexture() {
        if (this._skyboxGif) {
            cancelAnimationFrame(this._skyboxGif.rafId);
            this._skyboxGif = null;
        }
        if (this._skyboxTexture) {
            this._skyboxTexture.dispose();
            this._skyboxTexture = null;
        }
        this._skyboxImg = null;
        this._skyboxImgSource = null;
        this._skyboxCanvas = null;
        this._skyboxCanvasCtx = null;
    }

    // ---------- Assets (user-uploaded GLB/GLTF props) ----------

    _normalizeAssetSpec(spec) {
        return {
            id: spec.id,
            name: spec.name || spec.filename || spec.id,
            filename: spec.filename,
            position: vecToArr(spec.position ?? [0, 0, 0]),
            rotation: vecToArr(spec.rotation ?? [0, 0, 0]),
            scale: vecToArr(spec.scale ?? [1, 1, 1]),
            opacity: typeof spec.opacity === 'number' ? Math.max(0, Math.min(1, spec.opacity)) : 1
        };
    }

    addAsset(spec) {
        const id = spec.id || newId('asset');
        const normalized = this._normalizeAssetSpec({ ...spec, id });
        const entry = { spec: normalized, root: null, animations: [], loading: true };
        this.assets.set(id, entry);
        this.staticAssets.set(id, this._cloneAssetSpec(normalized));
        this.emit('assets:add', { id, spec: normalized });
        this._loadAssetGltf(entry);
        return id;
    }

    _loadAssetGltf(entry) {
        const url = `./scenes/${SCENE_ID}/assets/${entry.spec.filename}`;
        createGLTFLoader(this.rendererRef).load(url, (gltf) => {
            if (!this.assets.has(entry.spec.id)) return; // removed while loading
            const root = gltf.scene;
            root.userData.assetId = entry.spec.id;
            root.traverse(o => {
                if (o.isMesh) {
                    o.castShadow = true;
                    o.receiveShadow = true;
                    if (o.material) {
                        // Clone so opacity edits don't mutate cached materials from shared gltfs.
                        o.material = Array.isArray(o.material) ? o.material.map(m => m.clone()) : o.material.clone();
                    }
                }
            });
            entry.root = root;
            entry.animations = Array.isArray(gltf.animations) ? gltf.animations : [];
            entry.loading = false;
            this._applyAssetSpec(entry, entry.spec);
            this.scene.add(root);
            this.registerFileLights(root);
            this.markEnvironmentDirty();
            this.emit('assets:loaded', { id: entry.spec.id, spec: entry.spec, root, animations: entry.animations });
        }, undefined, (err) => {
            console.error(`Failed to load asset ${entry.spec.filename}:`, err);
            entry.loading = false;
        });
    }

    _applyAssetSpec(entry, spec) {
        const root = entry.root;
        if (!root) return;
        root.position.set(...spec.position);
        root.rotation.set(...spec.rotation);
        root.scale.set(...spec.scale);
        this._applyAssetOpacity(root, spec.opacity);
    }

    _applyAssetOpacity(root, opacity) {
        const o = Math.max(0, Math.min(1, opacity));
        root.userData.opacity = o; // read back when keying what's on screen
        root.traverse(node => {
            if (!node.material) return;
            const mats = Array.isArray(node.material) ? node.material : [node.material];
            mats.forEach(m => {
                m.transparent = o < 1;
                m.opacity = o;
                m.depthWrite = o >= 1;
                m.needsUpdate = true;
            });
        });
    }

    removeAsset(id) {
        const entry = this.assets.get(id);
        if (!entry) return;
        if (entry.root) {
            this.scene.remove(entry.root);
            entry.root.traverse(node => {
                if (node.geometry) node.geometry.dispose();
                if (node.material) {
                    const mats = Array.isArray(node.material) ? node.material : [node.material];
                    mats.forEach(m => m.dispose && m.dispose());
                }
            });
        }
        this.assets.delete(id);
        this.staticAssets.delete(id);
        this.emit('assets:remove', { id, filename: entry.spec.filename });
    }

    updateAsset(id, partial) {
        const entry = this.assets.get(id);
        if (!entry) return;
        entry.spec = this._normalizeAssetSpec({ ...entry.spec, ...partial });
        this.staticAssets.set(id, this._cloneAssetSpec(entry.spec));
        this._applyAssetSpec(entry, entry.spec);
        this.emit('assets:update', { id, spec: entry.spec, root: entry.root, partial });
    }

    getAsset(id) {
        return this.assets.get(id);
    }

    listAssets() {
        return Array.from(this.assets.values()).map(e => e.spec);
    }

    // Save reads from the static committed mirrors, never from the live specs — animation
    // and preview can freely mutate the live spec without the change ever reaching disk.
    serialize() {
        return {
            lights: Array.from(this.staticLights.values()),
            slots: Array.from(this.staticSlots.values()),
            assets: Array.from(this.staticAssets.values()),
            liveCamera: { ...this.staticLiveCamera, position: [...this.staticLiveCamera.position], rotation: [...this.staticLiveCamera.rotation] },
            world: { ...this.staticWorld }
        };
    }

    // Applies a serialized state in place (undo/redo): objects that still exist are updated, not
    // recreated, so assets aren't re-downloaded and selections/helpers stay attached.
    restore(data) {
        if (!data) return;
        if (data.world) {
            this.world = { ...WORLD_DEFAULTS, ...data.world };
            this.staticWorld = { ...this.world };
            this._applyWorldSpec();
            this.emit('world:update', { spec: { ...this.world } });
        }
        const sync = (current, specs, add, update, remove) => {
            const list = Array.isArray(specs) ? specs : [];
            const keep = new Set(list.map(s => s.id));
            for (const id of Array.from(current.keys())) if (!keep.has(id)) remove(id);
            for (const spec of list) {
                if (current.has(spec.id)) update(spec.id, JSON.parse(JSON.stringify(spec)));
                else add(spec);
            }
        };
        sync(this.lights, data.lights, s => this.addLight(s), (id, s) => this.updateLight(id, s), id => this.removeLight(id));
        sync(this.slots, data.slots, s => this.addSlot(s), (id, s) => this.updateSlot(id, s), id => this.removeSlot(id));
        sync(this.assets, data.assets, s => this.addAsset(s), (id, s) => this.updateAsset(id, s), id => this.removeAsset(id));
        if (data.liveCamera) this.updateLiveCamera({ ...data.liveCamera });
    }

    hydrate(data) {
        if (!data) return;
        for (const id of Array.from(this.lights.keys())) this.removeLight(id);
        for (const id of Array.from(this.slots.keys())) this.removeSlot(id);
        for (const id of Array.from(this.assets.keys())) this.removeAsset(id);

        // World first so shadow settings are live when lights are created.
        if (data.world) {
            this.world = { ...WORLD_DEFAULTS, ...data.world };
            // Scenes saved before file-light handling existed rendered those lights; keep that look.
            // PCFSoft was removed from three.js; PCF + shadow radius is its replacement.
            if (this.world.shadowMapType === 'PCFSoft') this.world.shadowMapType = 'PCF';
            // Scenes saved before environment lighting existed were tuned without it.
            if (!('environment' in data.world)) this.world.environment = 'None';
            if (!('fileLightsEnabled' in data.world)) {
                this.world.fileLightsEnabled = true;
                this.world.fileLightsIntensity = LEGACY_FILE_LIGHTS_INTENSITY;
            }
            this._applyWorldSpec();
            // Emit so subscribers (postFx composer, etc.) see the hydrated state — the
            // updateWorld path emits, so hydrate should too for symmetry.
            this.emit('world:update', { spec: { ...this.world } });
        }
        if (Array.isArray(data.lights)) {
            data.lights.forEach(spec => this.addLight(spec));
        }
        if (Array.isArray(data.slots)) {
            data.slots.forEach(spec => this.addSlot(spec));
        }
        if (Array.isArray(data.assets)) {
            data.assets.forEach(spec => this.addAsset(spec));
        }
        if (data.liveCamera) {
            this.updateLiveCamera(data.liveCamera);
            // Lens settings used to live on the Depth of field filter: carry them over.
            if (!('dofMode' in data.liveCamera)) {
                const f = (this.world.postFx || []).find(x => x?.type === 'depthOfField');
                if (f) this.updateLiveCamera({
                    dofBlur: f.blur ?? LENS_DEFAULTS.dofBlur,
                    dofMode: f.focusDistance > 0 ? 'fixed' : 'auto',
                    dofFocus: f.focusDistance > 0 ? f.focusDistance : LENS_DEFAULTS.dofFocus
                });
            }
        }
        this._commitStatic();
    }

}

export const registry = new Registry();
export { DEFAULT_SLOT_IDS, hexToInt, intToHex, vecToArr };
