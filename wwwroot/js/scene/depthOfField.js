import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

// Depth of field. Reads the scene depth that PostFxPipeline attaches to the composer's render
// targets, so it must run straight after the RenderPass (the pipeline orders it first).
// Auto focus (focusDistance 0) measures the depth at a point in the frame and eases toward it
// in a 1x1 feedback target, so focus pulls smoothly instead of jumping between objects.

const FULLSCREEN_VERTEX = /* glsl */`
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

const DEPTH_HELPERS = /* glsl */`
    #include <packing>
    uniform sampler2D tDepth;
    uniform float uNear;
    uniform float uFar;
    float linearDepth(vec2 uv) {
        return -perspectiveDepthToViewZ(texture2D(tDepth, uv).x, uNear, uFar);
    }`;

// Writes the eased focus distance into a 1x1 target.
const FOCUS_FRAGMENT = /* glsl */`
    ${DEPTH_HELPERS}
    uniform sampler2D tPrevFocus;
    uniform float uFocusPointY;
    uniform float uTargetFocus;    // > 0: focus distance from the lens (fixed / follow); 0: auto
    uniform float uBlend;          // 1 = take the new value outright
    varying vec2 vUv;
    void main() {
        vec2 p = vec2(0.5, uFocusPointY);
        // Nearest of a small cross of samples: a gap (open sky, a hole in an object) next to the
        // focus point must not pull focus to the far background.
        float d = linearDepth(p);
        d = min(d, linearDepth(p + vec2(0.02, 0.0)));
        d = min(d, linearDepth(p - vec2(0.02, 0.0)));
        d = min(d, linearDepth(p + vec2(0.0, 0.03)));
        d = min(d, linearDepth(p - vec2(0.0, 0.03)));
        d = min(d, 60.0);
        if (uTargetFocus > 0.0) d = uTargetFocus;
        float prev = texture2D(tPrevFocus, vec2(0.5)).r;
        gl_FragColor = vec4(mix(prev, d, uBlend), 0.0, 0.0, 1.0);
    }`;

const DOF_FRAGMENT = /* glsl */`
    ${DEPTH_HELPERS}
    uniform sampler2D tDiffuse;
    uniform sampler2D tFocus;
    uniform vec2 uResolution;
    uniform float uBlur;            // max blur radius in pixels
    uniform float uFocusRange;      // fully sharp band around the focus distance
    varying vec2 vUv;
    float focusDist() { return texture2D(tFocus, vec2(0.5)).r; }
    float coc(float dist, float focus) {
        float transition = max(focus * 0.5, 1.5);
        return smoothstep(uFocusRange, uFocusRange + transition, abs(dist - focus)) * uBlur;
    }
    void main() {
        float focus = focusDist();
        vec4 centre = texture2D(tDiffuse, vUv);
        float c0 = coc(linearDepth(vUv), focus);
        if (c0 < 0.5) { gl_FragColor = centre; return; }
        vec3 sum = centre.rgb;
        float wsum = 1.0;
        const int N = 40;
        const float GOLDEN = 2.39996323;
        for (int i = 1; i < N; i++) {
            float r = sqrt(float(i) / float(N)) * c0;
            float a = float(i) * GOLDEN;
            vec2 uv = vUv + vec2(cos(a), sin(a)) * r / uResolution;
            float cs = coc(linearDepth(uv), focus);
            // A sample only spreads as far as its own blur: sharp foreground stays sharp
            // instead of bleeding into the blurred background behind it.
            float w = clamp(cs - r + 1.0, 0.0, 1.0);
            sum += texture2D(tDiffuse, uv).rgb * w;
            wsum += w;
        }
        gl_FragColor = vec4(sum / wsum, centre.a);
    }`;

export class DepthOfFieldPass extends Pass {
    constructor(camera) {
        super();
        this.camera = camera;
        this.isDepthOfFieldPass = true;
        this.uniforms = {
            tDiffuse: { value: null }, tDepth: { value: null }, tFocus: { value: null },
            uNear: { value: 0.1 }, uFar: { value: 1000 },
            uResolution: { value: new THREE.Vector2(1, 1) },
            uBlur: { value: 0 }, uFocusRange: { value: 2 },
            uFocusPointY: { value: 0.5 }
        };
        this.material = new THREE.ShaderMaterial({
            uniforms: this.uniforms, vertexShader: FULLSCREEN_VERTEX, fragmentShader: DOF_FRAGMENT,
            depthTest: false, depthWrite: false
        });
        this.fsQuad = new FullScreenQuad(this.material);

        const opts = { type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false };
        this._focusTargets = [new THREE.WebGLRenderTarget(1, 1, opts), new THREE.WebGLRenderTarget(1, 1, opts)];
        this.focusUniforms = {
            tDepth: { value: null }, tPrevFocus: { value: null }, uNear: this.uniforms.uNear, uFar: this.uniforms.uFar,
            uFocusPointY: this.uniforms.uFocusPointY, uTargetFocus: { value: 0 }, uBlend: { value: 1 }
        };
        this.lens = null;          // { blur, focus, key } from registry.lensFor(); null = no blur
        this._lensKey = null;
        this._pullUntil = 0;
        this._clock = 0;
        this._camPos = new THREE.Vector3();
        this._lastCamPos = new THREE.Vector3();
        this._hasPos = false;
        this._focusQuad = new FullScreenQuad(new THREE.ShaderMaterial({
            uniforms: this.focusUniforms, vertexShader: FULLSCREEN_VERTEX, fragmentShader: FOCUS_FRAGMENT,
            depthTest: false, depthWrite: false
        }));
        this._first = true;
    }

    render(renderer, writeBuffer, readBuffer, deltaTime) {
        if (!readBuffer.depthTexture) return;   // no scene depth available: pass through unchanged
        const u = this.uniforms;
        u.uNear.value = this.camera.near;
        u.uFar.value = this.camera.far;
        u.tDepth.value = readBuffer.depthTexture;

        const dt = deltaTime || 1 / 60;
        this._clock += dt;
        const lens = this.lens;
        u.uBlur.value = lens ? lens.blur : 0;
        this.focusUniforms.uTargetFocus.value = lens ? lens.focus : 0;
        // A change of focus subject/mode becomes a ~0.3 s focus pull; auto focus eases over
        // 0.25 s; a fixed or followed distance otherwise tracks exactly (keyframes stay precise).
        if (lens && lens.key !== this._lensKey) {
            if (this._lensKey !== null) this._pullUntil = this._clock + 0.9;
            this._lensKey = lens.key;
        }
        // A camera cut (big jump in one frame) snaps focus instead of pulling it over from the
        // previous shot.
        const pos = this.camera.getWorldPosition(this._camPos);
        const cut = this._hasPos && pos.distanceTo(this._lastCamPos) > 2.5;
        this._lastCamPos.copy(pos); this._hasPos = true;
        if (cut) this._pullUntil = 0;
        let tau = 0;
        if (cut) tau = 0;
        else if (this._clock < this._pullUntil) tau = 0.3;
        else if (!lens || lens.focus <= 0) tau = 0.25;

        const [prev, next] = this._focusTargets;
        this.focusUniforms.tDepth.value = readBuffer.depthTexture;
        this.focusUniforms.tPrevFocus.value = prev.texture;
        this.focusUniforms.uBlend.value = (this._first || tau === 0) ? 1 : 1 - Math.exp(-dt / tau);
        this._first = false;
        renderer.setRenderTarget(next);
        this._focusQuad.render(renderer);
        this._focusTargets.reverse();
        u.tFocus.value = next.texture;

        u.tDiffuse.value = readBuffer.texture;
        renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
        this.fsQuad.render(renderer);
    }

    dispose() {
        this.material.dispose();
        this.fsQuad.dispose();
        this._focusQuad.material.dispose();
        this._focusQuad.dispose();
        this._focusTargets.forEach(t => t.dispose());
    }
}
