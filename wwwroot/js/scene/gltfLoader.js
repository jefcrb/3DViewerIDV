import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

// One GLTFLoader setup for scenes, assets and characters, with the decoders for compressed
// exports (Blender's "Compression" option = Draco; KTX2 textures; Meshopt). Decoder instances
// are shared so their workers/WASM are only spun up once.
const DECODERS = './vendor/three/addons/libs/';
let draco = null;
let ktx2 = null;

export function createGLTFLoader(renderer = null) {
    const loader = new GLTFLoader();
    if (!draco) draco = new DRACOLoader().setDecoderPath(`${DECODERS}draco/gltf/`);
    loader.setDRACOLoader(draco);
    // KTX2 needs the renderer to pick a supported GPU texture format.
    if (renderer && !ktx2) ktx2 = new KTX2Loader().setTranscoderPath(`${DECODERS}basis/`).detectSupport(renderer);
    if (ktx2) loader.setKTX2Loader(ktx2);
    loader.setMeshoptDecoder(MeshoptDecoder);
    return loader;
}
