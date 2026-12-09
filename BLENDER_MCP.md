# Making scenes and assets for 3DViewerIDV with Blender (MCP)

Instructions for an AI (or a person) building stages and props in Blender, usually through the **Blender MCP** (`execute_blender_code`, `get_scene_info`, `get_object_info`, `get_viewport_screenshot`, asset-library tools), for the 3DViewerIDV plugin. See [CLAUDE.md](CLAUDE.md) for how the plugin works.

**The one rule:** the viewer only sees what survives **glTF 2.0 export**. A scene that looks great in Blender's Cycles/Eevee can arrive as white boxes. Design for glTF from the start, and check the exported file in the viewer, not in Blender.

---

## 1. Working with the Blender MCP safely

- `execute_blender_code` runs Python **in the user's open Blender session**. Treat it as their workspace:
  - Build in a **new scene** (`bpy.data.scenes.new('name')`, set `bpy.context.window.scene`), and switch back to their scene when done.
  - Never delete their objects/scenes, never `bpy.ops.wm.save_*` or open files unless asked, never `read_homefile`.
  - Clean up temporary scenes, meshes, materials and images you created.
  - Baking sets `scene.render.engine = 'CYCLES'`; only do that on your own scene.
- Send **small chunks** of code (one step per call). Long scripts time out and an error halfway leaves a half-built scene.
- `print()` what you need. The tool returns stdout. Verify with `get_viewport_screenshot` after visual steps.
- If the MCP reports *"Could not connect to Blender"*, the add-on isn't running. Ask the user to start it.
- Blender version in use here: **5.0**. Exporter options below are verified against it.

## 2. What survives export (and what doesn't)

| Blender feature | In the viewer |
|---|---|
| Principled BSDF with **image textures** (Base Color, Roughness, Metallic, Normal via Normal Map node, Emission, Alpha) | ✅ works |
| Plain colours / values on Principled BSDF | ✅ works |
| Emission (colour + strength) | ✅ works |
| Alpha (Blend/Clip) | ✅ works, keep it rare (sorting cost) |
| Object/armature/shape-key animation (actions) | ✅ becomes a "built-in clip" the user can trigger |
| Many objects animated together (e.g. floating particles) | ✅ as **one** clip: push each object's action into an NLA track with the **same track name** and export with `export_animation_mode='NLA_TRACKS'`. Otherwise every object becomes its own clip |
| Rest pose with NLA export | ⚠️ `NLA_TRACKS` export writes each animated object's **first animation frame** as its rest pose (the exported frame is ignored). For a "rises from the ground" clip that means the objects sit underground in the editor and before the clip plays. Patch the node `translation`/`rotation`/`scale` in the .glb JSON to the final pose afterwards |
| Draco mesh compression | ✅ supported (decoder bundled) |
| **Procedural textures** (Noise, Voronoi, Wave, Musgrave/…), **Color Ramp**, **Bump** node, Math chains | ❌ dropped, material becomes **flat white/grey**. **Bake them** (§5) |
| **Mix Shader**, Glass/Translucent/Toon BSDF, Shader to RGB | ❌ falls back to a default material |
| **Volumes** (Principled Volume, Volume Scatter: fog, haze, god-rays) | ❌ exports as a **solid opaque box** that hides the scene. Delete it; use the viewer's **Fog** setting instead |
| **World shader** (sky, HDRI, sun gradient) | ❌ not exported. Render it to a 2:1 panorama and use it as the viewer's skybox (§6) |
| Geometry Nodes, modifiers | ⚠️ only exported if applied: use `export_apply=True` or apply them |
| Particles / hair / curves (not converted to mesh) | ❌ not exported. For floating motes, use small emissive mesh objects with keyframed motion (whole sine cycles over the frame range so the loop is seamless) |
| Lights | ⚠️ exported in physical units and **off by default** in the viewer. Light the stage in the viewer's editor instead |
| Cameras | ⚠️ the first camera is used as the live camera only when the scene has no saved settings yet |

## 3. Scale, orientation, layout

- **1 Blender unit = 1 viewer unit.** Characters are normalized to **2.5 units tall**. Build the stage to match: a plaza of ~20–40 units, doorways 4+ units high.
- Up axis: Blender Z-up is converted to glTF Y-up by the exporter (`export_yup=True`, the default). Don't rotate the scene to compensate.
- **Facing:** characters face the viewer's −Z, which is **Blender +Y**. Put the camera on the **+Y** side looking towards −Y, and the backdrop on the −Y side. (Viewer z = −Blender y, so a hunter marker behind the survivors sits at a more negative Blender y.)
- Keep the area where the 5 characters stand (hunter + 4 survivors) open and flat. Character positions are set in the viewer's **Characters** tab; you don't need to place them.
- **Optional legacy markers:** empties named `_HUNTER`, `_SURVIVOR_1` … `_SURVIVOR_4` set the initial slot positions for a scene with no saved settings.
- Origin at stage centre, floor at Z = 0.

## 4. Budgets (it's a live broadcast overlay, often running twice: plugin window + OBS)

- Triangles: aim **< 300k** for the whole stage (characters add ~10–50k each). Use Decimate on dense AI/scan meshes.
- Textures: **≤ 2048 px** (1024 for small props), JPEG for colour (`export_image_format='JPEG'`), keep the texture count low. Reuse materials across objects.
- Per material, **≤ 6 image maps**. Each shadow-casting light in the viewer uses one more texture unit per material, and WebGL allows ~16. Too many maps means fewer possible shadows.
- Prefer **one material per surface type** (marble, stone, gold…) shared by many objects over unique materials per object.
- Object count: hundreds is fine; thousands of tiny objects cost draw calls. Join static decoration (`bpy.ops.object.join`) when it shares a material.

## 5. Baking procedural materials (required for any procedural look)

Tested in Blender 5.0. It bakes the material's colour into an image and rewires it, so the pattern survives export.

```python
import bpy

def bake_base_color(obj, size=1024):
    """Bake each material's colour to an image texture and connect it to Base Color."""
    bpy.context.view_layer.objects.active = obj
    for o in bpy.context.view_layer.objects:
        o.select_set(o == obj)
    if not obj.data.uv_layers:                       # baking needs UVs
        bpy.ops.object.mode_set(mode='EDIT')
        bpy.ops.mesh.select_all(action='SELECT')
        bpy.ops.uv.smart_project(angle_limit=1.15, island_margin=0.02)
        bpy.ops.object.mode_set(mode='OBJECT')
    sc = bpy.context.scene                           # use YOUR scene, not the user's
    sc.render.engine = 'CYCLES'
    sc.cycles.samples = 4                            # colour pass needs few samples
    for slot in obj.material_slots:
        mat = slot.material
        nt = mat.node_tree
        img = bpy.data.images.new(f'{mat.name}_color', size, size)
        tex = nt.nodes.new('ShaderNodeTexImage')
        tex.image = img
        nt.nodes.active = tex                        # the active image node is the bake target
        bpy.ops.object.bake(type='DIFFUSE', pass_filter={'COLOR'}, margin=4)
        img.pack()                                   # so it is embedded in the .glb
        bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
        for link in list(bsdf.inputs['Base Color'].links):
            nt.links.remove(link)
        nt.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
```

Notes:
- A material shared by many objects bakes per object (UV space). For big scenes either give each object its own baked material, or prefer tileable **image textures** (e.g. Poly Haven via the MCP) from the start, which needs no baking.
- Bump/height detail: bake `type='NORMAL'` into a second image (Non-Color), connect it via a **Normal Map** node to the BSDF Normal input, and remove the Bump node.
- Don't bake lighting into colour (`pass_filter={'COLOR'}` only); the viewer lights the scene itself.
- Bakes of many objects are slow. Do them one object per MCP call and report progress.

## 6. Sky, fog and lighting belong in the viewer

- **Sky:** render the World to an equirectangular 2:1 image (Cycles, Panoramic camera, Equirectangular, e.g. 4096×2048), save it, and tell the user to upload it in **World → Skybox → Upload image**, then set **Environment lighting → Skybox image** so it also lights/reflects.
- **Fog/haze:** no volume objects. The viewer's **World → Fog** has Distance (start/end) or Exponential (density) fog. Set the skybox colour to the fog colour.
- **Lights:** add them in the viewer's **Lights** tab (they're animatable and support team colours). If you do export Blender lights, they arrive switched off.
- **Metals** need environment lighting (World → Environment lighting = Studio or Skybox image), or they render black.

## 7. Exporting

```python
import bpy, os
out_dir = os.path.join(os.environ['APPDATA'], 'neo-bpsys-wpf', 'Plugins', '3DViewerIDV',
                       'wwwroot', 'scenes', 'my-scene')        # new scene id: [A-Za-z0-9._-]
os.makedirs(out_dir, exist_ok=True)
bpy.ops.export_scene.gltf(
    filepath=os.path.join(out_dir, 'scene.glb'),
    export_format='GLB',
    use_active_scene=True,          # only the scene you built
    use_visible=True,               # skip hidden helpers (e.g. a volume you hid)
    export_apply=True,              # apply modifiers / geometry nodes
    export_lights=False,            # light it in the viewer instead
    export_cameras=True,
    export_image_format='JPEG',     # smaller; use 'AUTO' when you need alpha (PNG)
    export_draco_mesh_compression_enable=True,
    export_draco_mesh_compression_level=6,
)
```

- **Stage** → `wwwroot/scenes/<id>/scene.glb` (or the user uploads it in the plugin's settings page). Don't overwrite an existing scene's `scene.glb` without asking; use a new id.
- **Props** (things the user positions/animates separately) → export a separate `.glb`; the user adds it in the editor's **Assets → Upload asset**.
- Never write `settings.json`; that file is the user's editor work.

## 8. Verify before handing over

1. Inspect the .glb from a shell. Every textured material should have a texture, and nothing should be volume-sized:

   ```bash
   node -e "const b=require('fs').readFileSync(process.argv[1]);const j=JSON.parse(b.slice(20,20+b.readUInt32LE(12)));
   console.log('required ext:',j.extensionsRequired,'images:',(j.images||[]).length);
   for(const m of j.materials||[]){const p=m.pbrMetallicRoughness||{};console.log(m.name,'tex:',!!p.baseColorTexture,'metal:',p.metallicFactor??1)}" scene.glb
   ```

   A material with `tex: false` that was meant to be patterned was not baked. `metal: 1` with no texture usually means a material the exporter couldn't read (default metallic). It renders black/chrome.
2. Open `http://localhost:9090/scene.html?scene=<id>&dev=true` (neo-bpsys-wpf must be running) and check the browser console: no `Failed to load Blender scene`, no shader errors.
3. Screenshot the live view (`?scene=<id>` without `dev`) and compare with your intent.

## 9. Pre-export checklist

- [ ] Built in its own scene; the user's scene and file are untouched.
- [ ] No procedural nodes left on exported materials (baked or replaced by image textures).
- [ ] No Volume / Mix Shader / Glass materials; no fog boxes.
- [ ] Modifiers applied (or `export_apply=True`), no unconverted particles/curves.
- [ ] Scale: characters (2.5 units) fit the stage; front faces Blender −Y.
- [ ] Triangles and textures within budget; materials shared.
- [ ] Exported to a **new** scene id; `.glb` inspected; viewer console clean.
- [ ] Told the user what to set in the viewer: skybox image, environment lighting, fog, lights.
