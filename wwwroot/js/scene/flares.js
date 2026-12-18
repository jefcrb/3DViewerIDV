import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

// Glow flares anchored to lights (Lights tab > Glow flare). A light's glow is drawn as screen-space
// layers (hot core, soft halo, horizontal streak) at its projected position, AFTER tone mapping so
// saturated colours stay saturated. Occlusion comes from the scene depth: FlareOcclusionPass runs
// straight after the RenderPass and writes how visible each flare is into a tiny texture, which
// FlareCompositePass (after the OutputPass) multiplies in. Brightness follows the light's
// intensity, so light animations (pulses, an ignition swell) drive the flare as well.

export const MAX_FLARES = 8;

const FULLSCREEN_VERTEX = /* glsl */`
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

// One output texel per flare: fraction of a 5x5 sample grid around the flare where the scene is
// not in front of the light. Eased over time so a passing tower dims the flare smoothly.
const OCCLUSION_FRAGMENT = /* glsl */`
    uniform sampler2D tDepth;
    uniform sampler2D tPrev;
    uniform vec4 uFlarePos[${MAX_FLARES}];   // xy: uv, z: depth-buffer value of the light, w: radius in uv-y units
    uniform vec2 uAspect;                     // (height/width, 1)
    uniform float uBlend;
    varying vec2 vUv;
    void main() {
        int idx = int(floor(vUv.x * float(${MAX_FLARES})));
        vec4 f = vec4(0.0);
        for (int i = 0; i < ${MAX_FLARES}; i++) if (i == idx) f = uFlarePos[i];
        float vis = 0.0;
        for (int y = -2; y <= 2; y++) {
            for (int x = -2; x <= 2; x++) {
                vec2 uv = f.xy + vec2(float(x), float(y)) * f.w * 0.25 * uAspect;
                float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
                float sceneDepth = texture2D(tDepth, clamp(uv, 0.0, 1.0)).x;
                vis += inside * step(f.z - 0.0005, sceneDepth);
            }
        }
        vis /= 25.0;
        float prev = texture2D(tPrev, vec2(vUv.x, 0.5)).r;
        gl_FragColor = vec4(mix(prev, vis, uBlend), 0.0, 0.0, 1.0);
    }`;

const COMPOSITE_FRAGMENT = /* glsl */`
    uniform sampler2D tDiffuse;
    uniform sampler2D tVisibility;
    uniform int uCount;
    uniform vec4 uFlarePos[${MAX_FLARES}];    // xy: uv, w: size (fraction of frame height)
    uniform vec4 uFlareColor[${MAX_FLARES}];  // rgb: display colour, a: strength
    uniform float uFlareStreak[${MAX_FLARES}];
    uniform vec2 uResolution;
    varying vec2 vUv;
    void main() {
        vec4 base = texture2D(tDiffuse, vUv);
        vec3 glow = vec3(0.0);
        float aspect = uResolution.x / uResolution.y;
        for (int i = 0; i < ${MAX_FLARES}; i++) {
            if (i >= uCount) break;
            vec4 f = uFlarePos[i];
            vec4 c = uFlareColor[i];
            float vis = texture2D(tVisibility, vec2((float(i) + 0.5) / float(${MAX_FLARES}), 0.5)).r;
            float k = c.a * vis;
            if (k <= 0.001) continue;
            vec2 d = (vUv - f.xy) * vec2(aspect, 1.0);
            float r = length(d) / max(f.w, 1e-4);
            float core = exp(-r * r * 18.0);
            float halo = exp(-r * 2.6) * 0.55 + exp(-r * 0.9) * 0.12;
            float streak = exp(-abs(d.y) / (f.w * 0.022)) * exp(-abs(d.x) / (f.w * max(uFlareStreak[i], 0.001))) * step(0.001, uFlareStreak[i]);
            vec3 hot = mix(c.rgb, vec3(1.0, 0.78, 0.86), 0.4);
            glow += (hot * core * 1.1 + c.rgb * (halo + streak * 1.5)) * k;
        }
        // Screen blend: adds light without clipping straight to flat white.
        vec3 col = 1.0 - (1.0 - base.rgb) * (1.0 - clamp(glow, 0.0, 1.0)) + max(glow - 1.0, 0.0) * 0.25;
        gl_FragColor = vec4(col, base.a);
    }`;

// Runs straight after the RenderPass: needsSwap is false and it only writes its own tiny target.
export class FlareOcclusionPass extends Pass {
    constructor() {
        super();
        this.needsSwap = false;
        this.uniforms = {
            tDepth: { value: null }, tPrev: { value: null }, uBlend: { value: 1 },
            uFlarePos: { value: Array.from({ length: MAX_FLARES }, () => new THREE.Vector4()) },
            uAspect: { value: new THREE.Vector2(1, 1) }
        };
        this.quad = new FullScreenQuad(new THREE.ShaderMaterial({
            uniforms: this.uniforms, vertexShader: FULLSCREEN_VERTEX, fragmentShader: OCCLUSION_FRAGMENT,
            depthTest: false, depthWrite: false
        }));
        const opts = { type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false };
        this.targets = [new THREE.WebGLRenderTarget(MAX_FLARES, 1, opts), new THREE.WebGLRenderTarget(MAX_FLARES, 1, opts)];
        this._first = true;
    }

    get visibilityTexture() { return this.targets[0].texture; }

    render(renderer, writeBuffer, readBuffer, deltaTime) {
        if (!readBuffer.depthTexture) return;
        const [prev, next] = this.targets;
        this.uniforms.tDepth.value = readBuffer.depthTexture;
        this.uniforms.tPrev.value = prev.texture;
        this.uniforms.uAspect.value.set(readBuffer.height / Math.max(readBuffer.width, 1), 1);
        this.uniforms.uBlend.value = this._first ? 1 : 1 - Math.exp(-(deltaTime || 1 / 60) / 0.08);
        this._first = false;
        const old = renderer.getRenderTarget();
        renderer.setRenderTarget(next);
        this.quad.render(renderer);
        renderer.setRenderTarget(old);
        this.targets.reverse();               // targets[0] is now the newest
    }

    dispose() {
        this.quad.material.dispose(); this.quad.dispose();
        this.targets.forEach(t => t.dispose());
    }
}

// Runs after the OutputPass (display-referred colours).
export class FlareCompositePass extends Pass {
    constructor(occlusion) {
        super();
        this.occlusion = occlusion;
        this.uniforms = {
            tDiffuse: { value: null }, tVisibility: { value: null }, uCount: { value: 0 },
            uFlarePos: { value: Array.from({ length: MAX_FLARES }, () => new THREE.Vector4()) },
            uFlareColor: { value: Array.from({ length: MAX_FLARES }, () => new THREE.Vector4()) },
            uFlareStreak: { value: new Array(MAX_FLARES).fill(0) },
            uResolution: { value: new THREE.Vector2(1, 1) }
        };
        this.quad = new FullScreenQuad(new THREE.ShaderMaterial({
            uniforms: this.uniforms, vertexShader: FULLSCREEN_VERTEX, fragmentShader: COMPOSITE_FRAGMENT,
            depthTest: false, depthWrite: false
        }));
    }

    render(renderer, writeBuffer, readBuffer) {
        this.uniforms.tDiffuse.value = readBuffer.texture;
        this.uniforms.tVisibility.value = this.occlusion.visibilityTexture;
        this.uniforms.uResolution.value.set(readBuffer.width, readBuffer.height);
        renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
        this.quad.render(renderer);
    }

    dispose() { this.quad.material.dispose(); this.quad.dispose(); }
}

const _v = new THREE.Vector3();
const _c = new THREE.Color();

// Projects the flare list (from registry.listFlares()) for `camera` and pushes it into both passes.
// Returns the number of flares on screen.
export function updateFlareUniforms(flares, camera, occlusion, composite) {
    let n = 0;
    camera.updateMatrixWorld();
    for (const f of flares) {
        if (n >= MAX_FLARES) break;
        _v.copy(f.position).project(camera);
        if (_v.z < -1 || _v.z > 1) continue;                       // behind the camera / past far
        const uv = [_v.x * 0.5 + 0.5, _v.y * 0.5 + 0.5];
        if (uv[0] < -0.5 || uv[0] > 1.5 || uv[1] < -0.5 || uv[1] > 1.5) continue;
        const depth = _v.z * 0.5 + 0.5;
        occlusion.uniforms.uFlarePos.value[n].set(uv[0], uv[1], depth, f.size);
        _c.copy(f.color).convertLinearToSRGB();
        composite.uniforms.uFlarePos.value[n].set(uv[0], uv[1], depth, f.size);
        composite.uniforms.uFlareColor.value[n].set(_c.r, _c.g, _c.b, f.strength);
        composite.uniforms.uFlareStreak.value[n] = f.streak;
        n++;
    }
    for (let i = n; i < MAX_FLARES; i++) occlusion.uniforms.uFlarePos.value[i].set(-10, -10, 0, 0);
    composite.uniforms.uCount.value = n;
    return n;
}
