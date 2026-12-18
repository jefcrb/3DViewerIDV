import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { DepthOfFieldPass } from './depthOfField.js';
import { FlareOcclusionPass, FlareCompositePass, updateFlareUniforms } from './flares.js';

// Screen-space post-processing pipeline. World settings drive an ordered list of enabled
// filter passes that sit between the scene render and the sRGB output pass.

const PIXELATE_SHADER = {
    uniforms: {
        tDiffuse: { value: null },
        uResolution: { value: new THREE.Vector2(1, 1) },
        uPixelSize: { value: 4 }
    },
    vertexShader: /* glsl */`
        varying vec2 vUv;
        void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
    fragmentShader: /* glsl */`
        uniform sampler2D tDiffuse;
        uniform vec2 uResolution;
        uniform float uPixelSize;
        varying vec2 vUv;
        void main() {
            vec2 cells = max(uResolution / max(uPixelSize, 1.0), vec2(1.0));
            vec2 uv = (floor(vUv * cells) + 0.5) / cells;
            gl_FragColor = texture2D(tDiffuse, uv);
        }`
};

const SCANLINES_SHADER = {
    uniforms: {
        tDiffuse: { value: null },
        uResolution: { value: new THREE.Vector2(1, 1) },
        uThickness: { value: 2.0 },
        uIntensity: { value: 0.3 }
    },
    vertexShader: /* glsl */`
        varying vec2 vUv;
        void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
    fragmentShader: /* glsl */`
        uniform sampler2D tDiffuse;
        uniform vec2 uResolution;
        uniform float uThickness;
        uniform float uIntensity;
        varying vec2 vUv;
        void main() {
            vec4 c = texture2D(tDiffuse, vUv);
            // Alternating bright/dark rows every uThickness screen pixels.
            float row = floor(vUv.y * uResolution.y / max(uThickness, 1.0));
            float scan = 1.0 - uIntensity * mod(row, 2.0);
            gl_FragColor = vec4(c.rgb * scan, c.a);
        }`
};

const CHROMATIC_ABERRATION_SHADER = {
    uniforms: {
        tDiffuse: { value: null },
        uOffset: { value: 0.003 }
    },
    vertexShader: /* glsl */`
        varying vec2 vUv;
        void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
    fragmentShader: /* glsl */`
        uniform sampler2D tDiffuse;
        uniform float uOffset;
        varying vec2 vUv;
        void main() {
            // Radial offset from center — stronger at edges, none at center.
            vec2 dir = vUv - 0.5;
            float r = texture2D(tDiffuse, vUv - dir * uOffset).r;
            float g = texture2D(tDiffuse, vUv).g;
            float b = texture2D(tDiffuse, vUv + dir * uOffset).b;
            float a = texture2D(tDiffuse, vUv).a;
            gl_FragColor = vec4(r, g, b, a);
        }`
};

const FULLSCREEN_VERTEX = /* glsl */`
    varying vec2 vUv;
    void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`;

// Darkens towards the corners. Distance is 0 at the centre and ~1 in the corners.
const VIGNETTE_SHADER = {
    uniforms: {
        tDiffuse: { value: null },
        uIntensity: { value: 0.5 },
        uSoftness: { value: 0.5 }
    },
    vertexShader: FULLSCREEN_VERTEX,
    fragmentShader: /* glsl */`
        uniform sampler2D tDiffuse;
        uniform float uIntensity;
        uniform float uSoftness;
        varying vec2 vUv;
        void main() {
            vec4 c = texture2D(tDiffuse, vUv);
            float dist = length(vUv - 0.5) * 1.4142;
            float v = smoothstep(0.25, 0.25 + max(uSoftness, 0.02), dist);
            gl_FragColor = vec4(c.rgb * (1.0 - uIntensity * v), c.a);
        }`
};

// Runs before tone mapping (linear light): contrast pivots around mid grey in log space so
// blacks don't clip, warmth shifts red/blue, tint shifts green/magenta.
const COLOR_GRADE_SHADER = {
    uniforms: {
        tDiffuse: { value: null },
        uContrast: { value: 1 },
        uSaturation: { value: 1 },
        uWarmth: { value: 0 },
        uTint: { value: 0 }
    },
    vertexShader: FULLSCREEN_VERTEX,
    fragmentShader: /* glsl */`
        uniform sampler2D tDiffuse;
        uniform float uContrast;
        uniform float uSaturation;
        uniform float uWarmth;
        uniform float uTint;
        varying vec2 vUv;
        void main() {
            vec4 tex = texture2D(tDiffuse, vUv);
            vec3 c = tex.rgb * vec3(1.0 + 0.2 * uWarmth, 1.0 - 0.2 * uTint, 1.0 - 0.2 * uWarmth);
            float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
            c = max(mix(vec3(l), c, uSaturation), 0.0);
            c = 0.18 * pow(c / 0.18 + 1e-6, vec3(uContrast));
            gl_FragColor = vec4(c, tex.a);
        }`
};

// Film grain in linear light (before tone mapping): luminance-weighted, so shadows get a little
// grain and highlights stay clean. uTime is advanced every frame by PostFxPipeline.render.
const FILM_GRAIN_SHADER = {
    uniforms: {
        tDiffuse: { value: null },
        uIntensity: { value: 0.35 },
        uSize: { value: 1.5 },
        uTime: { value: 0 },
        uResolution: { value: new THREE.Vector2(1, 1) }
    },
    vertexShader: FULLSCREEN_VERTEX,
    fragmentShader: /* glsl */`
        uniform sampler2D tDiffuse;
        uniform float uIntensity;
        uniform float uSize;
        uniform float uTime;
        uniform vec2 uResolution;
        varying vec2 vUv;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        void main() {
            vec4 c = texture2D(tDiffuse, vUv);
            vec2 cell = floor(vUv * uResolution / max(uSize, 1.0));
            float n = hash(cell + fract(uTime * 7.31) * 113.0) - 0.5;
            float l = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
            float amount = uIntensity * 0.25 * (0.35 + 0.65 * (1.0 - smoothstep(0.0, 1.0, l)));
            gl_FragColor = vec4(max(c.rgb * (1.0 + n * amount * 2.0) + n * amount * 0.04, 0.0), c.a);
        }`
};

// Metadata for the world panel UI — one entry per user-selectable filter type.
// Shader filters map params onto `u<Param>` uniforms; others provide create()/apply().

export const FILTER_TYPES = {
    pixelate: {
        label: 'Pixelate',
        defaults: { pixelSize: 4 },
        params: [
            { key: 'pixelSize', label: 'Pixel size', min: 1, max: 40, step: 1, precision: 0 }
        ]
    },
    scanlines: {
        label: 'Scanlines',
        defaults: { thickness: 2, intensity: 0.3 },
        params: [
            { key: 'thickness', label: 'Thickness', min: 1, max: 10, step: 1, precision: 0 },
            { key: 'intensity', label: 'Intensity', min: 0, max: 1, step: 0.01, precision: 2 }
        ]
    },
    chromaticAberration: {
        label: 'Chromatic aberration',
        defaults: { offset: 0.003 },
        params: [
            { key: 'offset', label: 'Offset', min: 0, max: 0.02, step: 0.0005, precision: 4 }
        ]
    },
    bloom: {
        label: 'Bloom',
        // Glow around bright/emissive parts. Threshold is in linear light, before tone mapping.
        defaults: { strength: 0.8, radius: 0.4, threshold: 0.6 },
        params: [
            { key: 'strength', min: 0, max: 3, step: 0.01, precision: 2 },
            { key: 'radius', min: 0, max: 1, step: 0.01, precision: 2 },
            { key: 'threshold', min: 0, max: 2, step: 0.01, precision: 2 }
        ],
        create: (ctx) => new UnrealBloomPass(ctx.size.clone(), 0.8, 0.4, 0.6),
        apply: (pass, p) => { pass.strength = p.strength; pass.radius = p.radius; pass.threshold = p.threshold; }
    },
    vignette: {
        label: 'Vignette',
        defaults: { intensity: 0.5, softness: 0.5 },
        params: [
            { key: 'intensity', min: 0, max: 1, step: 0.01, precision: 2 },
            { key: 'softness', min: 0.05, max: 1, step: 0.01, precision: 2 }
        ]
    },
    colorGrade: {
        label: 'Colour grade',
        defaults: { contrast: 1, saturation: 1, warmth: 0, tint: 0 },
        params: [
            { key: 'contrast', min: 0.5, max: 1.5, step: 0.01, precision: 2 },
            { key: 'saturation', min: 0, max: 2, step: 0.01, precision: 2 },
            { key: 'warmth', min: -1, max: 1, step: 0.01, precision: 2 },
            { key: 'tint', min: -1, max: 1, step: 0.01, precision: 2 }
        ]
    },
    filmGrain: {
        label: 'Film grain',
        defaults: { intensity: 0.35, size: 1.5 },
        params: [
            { key: 'intensity', min: 0, max: 1, step: 0.01, precision: 2 },
            { key: 'size', min: 1, max: 4, step: 0.1, precision: 1 }
        ]
    },
    depthOfField: {
        label: 'Depth of field',
        // Always runs first (it needs the scene depth). Blur and focus come from the live
        // camera's lens (Camera tab, animatable); these are the shared quality settings.
        // focusPointY: where auto focus measures, as a fraction of the frame height.
        defaults: { focusRange: 2, focusPointY: 0.5 },
        params: [
            { key: 'focusRange', min: 0, max: 20, step: 0.25, precision: 2 },
            { key: 'focusPointY', min: 0.1, max: 0.9, step: 0.01, precision: 2 }
        ],
        create: (ctx) => new DepthOfFieldPass(ctx.camera)
    },
    ambientOcclusion: {
        label: 'Ambient occlusion',
        // Screen-space AO (GTAO): darkens creases and contact areas, e.g. under characters.
        defaults: { intensity: 1, radius: 0.5 },
        params: [
            { key: 'intensity', min: 0, max: 1, step: 0.01, precision: 2 },
            { key: 'radius', min: 0.05, max: 2, step: 0.01, precision: 2 }
        ],
        create: (ctx) => new GTAOPass(ctx.scene, ctx.camera, ctx.size.x, ctx.size.y),
        apply: (pass, p) => {
            pass.blendIntensity = p.intensity;
            pass.updateGtaoMaterial({ radius: p.radius });
        }
    }
};

function buildPass(type, ctx) {
    if (FILTER_TYPES[type]?.create) return FILTER_TYPES[type].create(ctx);
    switch (type) {
        case 'pixelate':            return new ShaderPass(PIXELATE_SHADER);
        case 'scanlines':           return new ShaderPass(SCANLINES_SHADER);
        case 'chromaticAberration': return new ShaderPass(CHROMATIC_ABERRATION_SHADER);
        case 'vignette':            return new ShaderPass(VIGNETTE_SHADER);
        case 'colorGrade':          return new ShaderPass(COLOR_GRADE_SHADER);
        case 'filmGrain':           return new ShaderPass(FILM_GRAIN_SHADER);
        default: return null;
    }
}

function applyParams(pass, spec) {
    const meta = FILTER_TYPES[spec.type];
    const params = { ...(meta?.defaults || {}), ...spec };
    if (meta?.apply) {
        meta.apply(pass, params);
        return;
    }
    for (const p of meta?.params || []) {
        const uniformKey = 'u' + p.key.charAt(0).toUpperCase() + p.key.slice(1);
        if (pass.uniforms?.[uniformKey]) pass.uniforms[uniformKey].value = params[p.key];
    }
}

// Wraps EffectComposer with the machinery needed to swap cameras per-frame and rebuild the
// filter chain on world changes without leaking passes/render targets.
export class PostFxPipeline {
    constructor(renderer, scene, camera) {
        this.renderer = renderer;
        this.scene = scene;
        this.composer = new EffectComposer(renderer);
        this.renderPass = new RenderPass(scene, camera);
        this.outputPass = new OutputPass();
        this.composer.addPass(this.renderPass);
        // Light glow flares: occlusion straight after the scene render (needs its depth), the
        // glow itself after the OutputPass so colours are display-referred. Off while no flares.
        this.flareOcclusion = new FlareOcclusionPass();
        this.flareComposite = new FlareCompositePass(this.flareOcclusion);
        this.flareOcclusion.enabled = this.flareComposite.enabled = false;
        this.composer.addPass(this.flareOcclusion);
        this.composer.addPass(this.outputPass);
        this.composer.addPass(this.flareComposite);
        // Keep the scene depth with the colour so depth-based filters (depth of field) can read it.
        for (const rt of [this.composer.renderTarget1, this.composer.renderTarget2]) {
            rt.depthTexture = new THREE.DepthTexture(1, 1);
            rt.depthTexture.type = THREE.UnsignedIntType;
        }
        this.filterPasses = [];
        this._structureKey = '';
        // Reused width/height buffer for uResolution uniforms.
        this._size = new THREE.Vector2();
        this.setSize(renderer.domElement.clientWidth, renderer.domElement.clientHeight);
    }

    setSize(width, height) {
        this.composer.setSize(width, height);
        // setPixelRatio matches the renderer so effects sample at native resolution.
        this.composer.setPixelRatio(this.renderer.getPixelRatio());
        this._size.set(width * this.renderer.getPixelRatio(), height * this.renderer.getPixelRatio());
        for (const p of this.filterPasses) {
            if (p.uniforms?.uResolution) p.uniforms.uResolution.value.copy(this._size);
        }
    }

    setCamera(camera) {
        this.renderPass.camera = camera;
        // AO reads depth/normals from its own camera reference.
        for (const p of this.filterPasses) if (p.isGTAOPass || p instanceof GTAOPass || p.isDepthOfFieldPass) p.camera = camera;
    }

    // Rebuild the middle pass chain from a spec array. Base RenderPass and OutputPass are
    // preserved as the first/last passes. Called on world:update whenever postFx changes.
    applyFilters(specs) {
        if (!Array.isArray(specs)) specs = [];
        // Depth of field reads the RenderPass depth, so it always goes first.
        const allEnabled = specs.filter(s => s && s.enabled !== false && FILTER_TYPES[s.type]);
        const enabled = [...allEnabled.filter(s => s.type === 'depthOfField'), ...allEnabled.filter(s => s.type !== 'depthOfField')];
        // Any world change calls this (e.g. dragging the exposure slider). Only rebuild when the
        // list of passes changed; otherwise just push the new parameters (bloom/AO own render
        // targets that are expensive to recreate every frame).
        const key = enabled.map(s => s.type).join('|');
        if (key === this._structureKey && this.filterPasses.length === enabled.length) {
            enabled.forEach((spec, i) => applyParams(this.filterPasses[i], spec));
            return;
        }
        this._structureKey = key;
        for (const p of this.filterPasses) {
            this.composer.removePass(p);
            if (p.dispose) p.dispose();
            else p.material?.dispose?.();
        }
        this.filterPasses = [];
        // Insert enabled passes after RenderPass (0) and the flare occlusion pass (1), before OutputPass.
        let insertAt = 2;
        for (const spec of enabled) {
            const pass = buildPass(spec.type, { scene: this.scene, camera: this.renderPass.camera, size: this._size });
            if (!pass) continue;
            applyParams(pass, spec);
            if (pass.uniforms?.uResolution) pass.uniforms.uResolution.value.copy(this._size);
            this.composer.insertPass(pass, insertAt++);
            this.filterPasses.push(pass);
        }
    }

    // True when any filter pass is active — main can use this to skip composer.render() and
    // fall back to renderer.render() for the cheapest path.
    hasFilters() {
        return this.filterPasses.length > 0;
    }

    // Flares from registry.listFlares(camera) for the camera being rendered.
    setFlares(flares, camera) {
        const n = flares.length ? updateFlareUniforms(flares, camera, this.flareOcclusion, this.flareComposite) : 0;
        this.flareOcclusion.enabled = this.flareComposite.enabled = n > 0;
    }

    // Lens for depth of field: registry.lensFor(camera) for the live camera, null otherwise.
    setLens(lens) {
        for (const p of this.filterPasses) if (p.isDepthOfFieldPass) p.lens = lens;
    }

    render(delta) {
        this._time = (this._time || 0) + delta;
        for (const p of this.filterPasses) if (p.uniforms?.uTime) p.uniforms.uTime.value = this._time;
        this.composer.render(delta);
    }
}
