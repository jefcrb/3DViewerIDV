import * as THREE from 'three';

// Character rim light: a fresnel glow along the silhouette, added as emission so it reads in
// dark scenes and against coloured fog. Patched into character materials at load; all of them
// share these uniforms, so World-tab changes apply live without recompiling shaders.

const uniforms = {
    rimColor: { value: new THREE.Color('#ffffff') },
    rimIntensity: { value: 0 },
    rimPower: { value: 3 }
};

export function setRimLight(world) {
    uniforms.rimColor.value.set(world.rimLightColor || '#ffffff');
    uniforms.rimIntensity.value = world.rimLightEnabled ? (world.rimLightIntensity ?? 0.6) : 0;
    uniforms.rimPower.value = world.rimLightSharpness ?? 3;
}

function onBeforeCompile(shader) {
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
uniform vec3 rimColor;
uniform float rimIntensity;
uniform float rimPower;`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
if (rimIntensity > 0.0) {
    float rimFacing = 1.0 - saturate(dot(normal, normalize(vViewPosition)));
    totalEmissiveRadiance += rimColor * rimIntensity * pow(rimFacing, rimPower);
}`);
}

// Lit (standard/physical) materials only; unlit ones have no normal/view inputs to work with.
export function applyRimLight(model) {
    model.traverse((obj) => {
        if (!obj.isMesh || !obj.material) return;
        for (const m of Array.isArray(obj.material) ? obj.material : [obj.material]) {
            if (!m.isMeshStandardMaterial || m.userData.rimLight) continue;
            m.userData.rimLight = true;
            m.onBeforeCompile = onBeforeCompile;
            m.needsUpdate = true;
        }
    });
}
