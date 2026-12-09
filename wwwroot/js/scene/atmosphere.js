import * as THREE from 'three';

// Atmospheric dust: soft, glowing points drifting through the stage. Additive and unlit, so they
// read as out-of-focus motes rather than geometry. All motion runs in the vertex shader, so the
// cost is one draw call however many particles there are.

const VERTEX = /* glsl */`
    uniform float uTime;
    uniform float uSize;
    uniform float uSpeed;
    uniform float uScale;
    uniform vec3 uBoxMin;
    uniform vec3 uBoxSize;
    attribute vec4 aSeed;          // xyz: start position in the box (0..1), w: random phase
    varying float vTwinkle;
    #include <fog_pars_vertex>
    void main() {
        float t = uTime * uSpeed;
        vec3 p = aSeed.xyz;
        p.y = fract(p.y + t * (0.015 + 0.02 * aSeed.w));                        // slow rise, wraps
        p.x += 0.012 * sin(t * 0.7 + aSeed.w * 40.0);                          // lazy sway
        p.z += 0.012 * cos(t * 0.6 + aSeed.w * 31.0);
        vec4 mvPosition = modelViewMatrix * vec4(uBoxMin + p * uBoxSize, 1.0);
        float edge = smoothstep(0.0, 0.08, p.y) * (1.0 - smoothstep(0.85, 1.0, p.y)); // fade at the wrap
        vTwinkle = edge * (0.55 + 0.45 * sin(uTime * (1.0 + 2.0 * aSeed.w) + aSeed.w * 60.0));
        // A few big blurry ones, many small sharp ones.
        float size = uSize * mix(0.6, 2.6, pow(fract(aSeed.w * 7.13), 3.0));
        gl_PointSize = size * uScale / -mvPosition.z;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
    }`;

const FRAGMENT = /* glsl */`
    uniform vec3 uColor;
    uniform float uOpacity;
    varying float vTwinkle;
    #include <fog_pars_fragment>
    void main() {
        float d = length(gl_PointCoord - 0.5) * 2.0;
        float a = exp(-d * d * 4.0) * (1.0 - smoothstep(0.8, 1.0, d));
        gl_FragColor = vec4(uColor * a * uOpacity * vTwinkle, 1.0);
        #include <fog_fragment>
    }`;

export class Atmosphere {
    constructor(scene, renderer) {
        this.scene = scene;
        this.renderer = renderer;
        this.points = null;
        this._count = 0;
        this._bounds = null;
    }

    // Box the dust fills: the loaded stage's bounds (characters and helpers excluded), kept to a
    // sensible height so huge skyboxes or ceilings don't thin it out.
    _computeBounds() {
        const box = new THREE.Box3();
        for (const obj of this.scene.children) {
            if (obj === this.points || obj.isLight || obj.isCamera || obj.userData.isCharacter || obj.userData.editorOnly) continue;
            box.expandByObject(obj);
        }
        if (box.isEmpty()) box.set(new THREE.Vector3(-10, 0, -10), new THREE.Vector3(10, 8, 10));
        box.min.y = Math.max(box.min.y, 0);
        box.max.y = Math.min(box.max.y, box.min.y + 14);
        box.expandByScalar(-0.5);
        return box;
    }

    invalidateBounds() {
        this._bounds = null;
        if (this.points) this._applyBounds();
    }

    _applyBounds() {
        this._bounds = this._computeBounds();
        const u = this.points.material.uniforms;
        u.uBoxMin.value.copy(this._bounds.min);
        u.uBoxSize.value.copy(this._bounds.getSize(new THREE.Vector3()));
    }

    _build(count) {
        this._dispose();
        const seeds = new Float32Array(count * 4);
        for (let i = 0; i < seeds.length; i++) seeds[i] = Math.random();
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
        // Positions are computed in the shader; a dummy attribute keeps three happy.
        geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
        const mat = new THREE.ShaderMaterial({
            uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
                uTime: { value: 0 }, uSize: { value: 0.1 }, uSpeed: { value: 1 }, uScale: { value: 500 },
                uColor: { value: new THREE.Color() }, uOpacity: { value: 0.7 },
                uBoxMin: { value: new THREE.Vector3() }, uBoxSize: { value: new THREE.Vector3(1, 1, 1) }
            }]),
            vertexShader: VERTEX, fragmentShader: FRAGMENT,
            transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: true
        });
        this.points = new THREE.Points(geo, mat);
        this.points.frustumCulled = false;
        this.points.renderOrder = 10;
        this.points.userData.atmosphere = true;
        this.scene.add(this.points);
        this._count = count;
        this._applyBounds();
    }

    _dispose() {
        if (!this.points) return;
        this.scene.remove(this.points);
        this.points.geometry.dispose();
        this.points.material.dispose();
        this.points = null;
    }

    apply(world) {
        const count = Math.round(world.atmosphereCount ?? 0);
        if (!world.atmosphereEnabled || count <= 0) { this._dispose(); this._count = 0; return; }
        if (!this.points || count !== this._count) this._build(count);
        const u = this.points.material.uniforms;
        u.uColor.value.set(world.atmosphereColor || '#9fd8ff');
        u.uOpacity.value = world.atmosphereOpacity ?? 0.7;
        u.uSize.value = world.atmosphereSize ?? 0.1;
        u.uSpeed.value = world.atmosphereSpeed ?? 1;
    }

    update(seconds) {
        if (!this.points) return;
        const u = this.points.material.uniforms;
        u.uTime.value = seconds;
        // Point size is in pixels at distance 1: half the drawing-buffer height.
        u.uScale.value = this.renderer.getDrawingBufferSize(_size).y * 0.5;
    }
}

const _size = new THREE.Vector2();
