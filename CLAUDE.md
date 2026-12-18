# 3DViewerIDV

A plugin for **[neo-bpsys-wpf](https://github.com/PLFJY/neo-bpsys-wpf)** (a WPF host app for Identity V tournament/broadcast tooling).
Renders a 3D scene of the hunter + 4 survivors in a WebView2 panel (and in OBS browser sources), driven by picks from the host app. It has a built-in 3D editor for lights, character slots, camera, assets and keyframe animations.

Plugin API v3 (`apiVersion: "3.0.0.0"`), targeting `net10.0-windows`. Frontend: three.js **r187**, vendored locally.

For generating scenes/assets in Blender (incl. via the Blender MCP), read **[BLENDER_MCP.md](BLENDER_MCP.md)**.

## Repos

Two GitHub repos, one plugin:

| Purpose | Repo |
|---|---|
| **C# source** | <https://github.com/jefcrb/3DViewerIDVPlugin> |
| **Release / dist** (what users install, **this directory**) | <https://github.com/jefcrb/3DViewerIDV> |

This directory is the release repo *and* a live install (`%APPDATA%\neo-bpsys-wpf\Plugins\3DViewerIDV\`). Frontend edits (`wwwroot/`) happen here and are live on the next page load; no build step. Switching git branches here changes what the installed plugin runs.

The C# source repo has `Plugin.cs`, `Services/`, `ViewModels/`, `Views/`, the csproj, and the authoritative `characters_catalog.json` used at build time. It does **not** carry the frontend.

## Plugin API v3 essentials

- **`FrontedWindowBase`**: window classes must inherit this (not raw `Window`). The base ctor sets `WindowStyle=None`, `ResizeMode=NoResize`, `WindowStartupLocation=CenterScreen`; `OnClosing` hides instead of closing (the host uses `RequestServiceClose()` for actual quit).
- **`[FrontedWindowInfo(id, name)]`**: the `canvas[]` overload is `[Obsolete]` and ignored. Use a GUID for `id`.
- **`OnContentChanged` auto-wraps in a Viewbox**, which breaks WebView2 (see below).
- **`AddFrontedWindow<TView, TVM>`, `AddBackendPage<TView, TVM>`, `PluginBase.Initialize`, `ConfigureFileHelper`, `PluginConfigFolder`**: unchanged from v2.
- Not used here: `AddFrontedV3LayoutWindow`, `AddFrontedV3Control` (not applicable to a WebView2 full-window plugin). Removed in v3 and never used: `IFrontedControlPluginContributor`, `FrontedPluginControlDescriptor`, `AddFrontedPluginControlContributor<T>`.

### The WebView2 / Viewbox gotcha (important)

`FrontedWindowBase.OnContentChanged` wraps `Content` in a scaling Viewbox. WebView2 is an `HwndHost` (native HWND, "airspace" problem), so under a Viewbox it renders as a **blank white rectangle**. `Views/StatsViewerWindow.xaml.cs` overrides `OnContentChanged` and intentionally does **not** call base. **Do not remove that override** unless the plugin stops using WebView2.

## Runtime flow

1. Host loads `neo-bpsys-wpf.3DViewerIDV.dll` per `manifest.yml`.
2. `WebServer` (C#, `HttpListener`) serves `wwwroot/` plus a small JSON API on the configured port (default 9090).
   - It first tries `http://+:{port}/` (needs admin or `netsh http add urlacl url=http://+:9090/ user=Everyone`), then falls back to `localhost` + `127.0.0.1`. `WebServer.ListensOnNetwork` says which.
   - **Non-GET requests are only accepted from the local machine** (403 otherwise), so LAN viewers can watch but not edit.
3. `scene.html?scene=<id>` loads in the WebView2 window, OBS, or a browser. **`&dev=true` adds the editor**; without it the page is the clean live/OBS view.
4. Picks: the page **polls `GET /api/characters` every second** (there is no websocket). Payload: `{ hunter, survivors[4], teams, events? }`; each character has `name, modelPath, modelFile, hasModel, isPicking`.
5. Character models load from `./hunters|survivors/<folder>/<folder>.gltf`. The folder is the catalog's `zy` field with wrapping quotes stripped (see `CharacterDownloadService.DownloadCharacterAsync`, which handles ASCII `"'` and fullwidth quotes).

### API endpoints (WebServer.cs)

| Endpoint | Purpose |
|---|---|
| `GET /api/characters` | current picks (+ optional `events`, see Triggers) |
| `GET/POST /api/settings?scene=<id>` | per-scene editor settings (`GET` returns `{}` when missing) |
| `GET/POST /api/scenes`, `DELETE /api/scenes/<id>` | scene list / create / delete |
| `POST /api/scenes/<id>/scene.glb` | replace the scene .glb |
| `POST /api/scenes/<id>/assets`, `DELETE /api/scenes/<id>/assets/<file>` | uploaded asset .glb files |
| `GET/POST /api/scenes/<id>/bundle` | zip export/import |

### Scene folders

`wwwroot/scenes/<id>/`: `scene.glb` (the stage, exported from Blender), `settings.json` (everything set in the editor), `assets/*.glb` (props uploaded in the editor's Assets tab). The live page reads `settings.json` once at load, so editor changes reach OBS only after a reload.

## The catalog → download → wwwroot pipeline

`characters_catalog.json` (next to the DLL, read via `Assembly.Location`) lists every hunter/survivor with a `modelUrl` on NetEase's CDN. It is read fresh on every `DownloadAllCharactersAsync()`, so editing it needs no rebuild. "Download All" fetches each `.gltf`/GLB plus buffers/textures into `wwwroot/hunters/<zy>/` and `wwwroot/survivors/<zy>/` (10 concurrent, cancellable; totals computed from the catalog).

**To add a new character:** add an entry to `characters_catalog.json` in the source repo, restart the host, click "Download All".

Per-character fixes live in `wwwroot/custom_scales.json`: a number (scale) or `{ scale, yOffset, rotationY }`. Models are normalized to `TARGET_HEIGHT` (2.5 units, `config.js`); these offsets are layered on top by `applySlotTransform` (`characters/loader.js`), including during slot animations.

## Frontend architecture (`wwwroot/js`)

- `main.js`: boot order (settings → renderer/scene → registry → scene .glb → slots → sequences/clips → editor in dev mode), render loop (60 fps cap; animation update wrapped in try/catch so a bad keyframe can't stop rendering).
- `editor/registry.js`: **single source of truth** for lights, slots, assets, live camera and world settings. Live specs plus **static mirrors** (`static*`) that only user commits write; `serialize()` reads the static mirrors, so animation playback/preview never leaks into saved settings. `restore()` applies a serialized state in place (undo/redo); `hydrate()` rebuilds from scratch (load).
- `editor/editorMode.js`: editor/live toggle, gizmo (`TransformControls`; since r169 add `getHelper()` to the scene, not the controls), autosave (only writes when the serialized state differs from what was loaded/saved), save icon states, **undo/redo** (`editor/history.js`, 100 snapshot steps, Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z, Ctrl+S). Switching to live replays `scene_loaded` + current picks; switching to editor restores the rest pose.
- `editor/*Panel.js`: one file per tab. `worldPanel.js` covers skybox, shadows, tone mapping, environment lighting, fog, character transitions, filters, and the editor-preview options.
- `animation/sequencer.js`: keyframe sequences (per-property tracks). **Per object, the latest-started sequence wins**; a loop interrupted by a one-shot pauses and resumes (`onInterrupt: 'resume'|'stop'`, `blendBack` seconds, default 0). Stop triggers work on one-shots too.
- `animation/clips.js`: baked .glb animations (scene + assets). Configs keyed `asset:<id>/<clip>` (survives asset renames); `hold` keeps the last frame.
- `animation/triggers.js`: **trigger catalog** and `fire()`. Character triggers are generated `<subject>_<event>`: subjects `hunter, survivor_1..4, survivor_any`; events `selected` (empty → character), `changed` (character → another), `deselected`, `picking_started`, `picking_ended`. Plus `scene_loaded` and any registered triggers.
- `characters/api.js`: polling, pick diffing → triggers, stale-load cancellation (a superseded model load is dropped), host-defined events, dev-page preview merge.
- `scene/loader.js`: loads `scene.glb`, legacy `_HUNTER` / `_SURVIVOR_1..4` marker empties, anisotropic filtering. `scene/gltfLoader.js`: shared GLTFLoader with **Draco, KTX2 and Meshopt** decoders. `scene/postFx.js`: filter passes.
- `state/editorPreview.js`: dev-page-only options (show default characters, receive picks from neo-bpsys). Stored in browser storage, never in the scene, never applied to the live page.
- `storage/settingsStorage.js`: load/save via `/api/settings?scene=`.
- `i18n.js`: English + Chinese; every UI string needs both.

### Host-defined triggers (C# → viewer)

The host can add triggers without frontend changes by adding to the `/api/characters` JSON:

```json
"events": [{ "id": "ban_phase_started", "label": "Ban phase started", "group": "Match", "count": 3 }]
```

Each entry is registered (it appears in the editor's trigger picker under its group) and **fires whenever `count` increases**. The first poll only records counts, so a page opened mid-match doesn't replay old events. Ids: `[A-Za-z0-9_.:-]{1,64}`.

### Rendering notes / gotchas

- **Texture-unit limit (~16 per shader).** Each shadow-casting light costs every lit material one unit; textured PBR materials already use 6-7. Over the limit, objects silently stop rendering. `registry._onShaderError` catches that error and drops shadows one light at a time (scene-file lights first) and the Lights tab says which. Typical PBR: about 10 shadow-casting lights max.
- **Lights inside .glb files** are in physical units (hundreds to thousands) and are **off by default**; the Lights tab has a toggle + log-scale intensity (1 = Blender strength). Scenes saved before this keep the legacy ×0.3 look.
- **Environment lighting** (World tab: None / Studio / Skybox image / Scene (live)) uses `scene.environmentIntensity` (since r163 `material.envMapIntensity` does not scale `scene.environment`). New scenes default to Studio 0.4; old saves keep None. Without it, metallic materials render black.
  - **Scene (live)** renders the stage from the middle of the character slots into a cube map (`registry.tickEnvironment`, refresh rate per second, 0 = once) so characters pick up the colours around them. Characters (`userData.isCharacter`) and editor helpers (`userData.editorOnly`) are hidden during the capture; tag new editor-only scene objects the same way. About 1-2 ms per capture.
- **Depth of field**: the World filter (`scene/depthOfField.js`) is the on/off switch plus quality (in-focus range, auto-focus point height); it always runs first because it reads the RenderPass depth (`PostFxPipeline` attaches a `DepthTexture` to the composer targets). Blur and focus are a **lens on the live camera** (`dofBlur`, `dofMode` auto/fixed/follow, `dofFocus`, `dofTarget` characters/slot:/light:/asset:), stored on the spec and on `camera.userData.lens`, keyframable like fov (`dofMode`/`dofTarget` are step tracks). `registry.lensFor(camera)` resolves it each frame; subject/mode changes become a ~0.3 s focus pull. The editor camera never blurs.
- **Glow flares** (Lights tab > Glow flare, `light.extras.flare*`): screen-space core/halo/streak at a light's projected position (`scene/flares.js`). `FlareOcclusionPass` sits right after the RenderPass (reads the scene depth, writes per-flare visibility into an 8x1 target, needsSwap false); `FlareCompositePass` runs after the OutputPass so colours are display-referred (no tone-mapping hue shift). Brightness = flareStrength × light intensity / 10, so light animations drive it. Max 8 on screen; both passes are disabled when there are none. Filters are inserted from composer index 2.
- **Character rim light** (World tab): fresnel edge glow patched into character materials (`scene/rimLight.js`, shared uniforms, so changes apply without recompiling). Off unless enabled.
- **Fog** (World tab): `THREE.Fog` (start/end) or `FogExp2` (density). It does not affect the sky, so match the skybox colour.
- `PCFSoftShadowMap` no longer exists; saved `PCFSoft` maps to PCF + radius.
- Emission from Blender is kept (it used to be zeroed on load).
- **Backward compatibility rule:** new world/sequence settings must default to the old behaviour when the key is missing from a saved `settings.json` (see the fallbacks in `registry.hydrate`).

### Vendored three.js

`wwwroot/vendor/three/` holds r187 `build/three.module.js` + `three.core.js`, only the add-ons in use (plus their relative imports), and the Draco/Basis decoder files. The import map in `scene.html` points there; there is no CDN dependency. To upgrade, re-copy the same file set from the npm package, check the console for deprecation warnings, and re-run the stress test below.

## Testing in a real browser

Use Playwright (Python) with `--use-angle=d3d11 --enable-gpu --ignore-gpu-blocklist` to get real GPU WebGL headless. The host must be running so the server is up.

- Use your own test scenes (`wwwroot/scenes/claude-*`), not the user's. Opening the editor never writes `settings.json` unless something changed, but your edits autosave.
- Load with `?scene=<id>&dev=true`; module state is reachable from page JS via `await import('/js/editor/registry.js')` etc.
- In Playwright's sync API use `page.wait_for_timeout()` instead of `time.sleep()`, or routed requests (e.g. a faked `/api/characters`) stall.
- Take before/after screenshots for visible changes.

## Build & deploy (C#)

```powershell
dotnet build -c Release
```

Output: `bin/Release/net10.0-windows/neo-bpsys-wpf.3DViewerIDV.dll`. Copy just the DLL into the install dir (don't clobber `Settings.json` or downloaded models):

```powershell
Copy-Item 'bin/Release/net10.0-windows/neo-bpsys-wpf.3DViewerIDV.dll' `
  "$env:APPDATA/neo-bpsys-wpf/Plugins/3DViewerIDV/" -Force
```

**Cannot hot-swap:** `neo-bpsys-wpf.exe` locks the DLL while running. Close it first.

The csproj marks `characters_catalog.json` and `manifest.yml` as `CopyToOutputDirectory=Always`. `wwwroot/` is not part of the C# project.

### Plugin SDK reference

The csproj uses a `<ProjectReference>` to `neo-bpsys-wpf.PluginSdk.csproj` in a locally cloned host source tree plus an `<Import>` of `neo-bpsys-wpf.PluginSdk.targets`. Both paths are absolute; update them for your machine or switch to the NuGet package (`neo-bpsys-wpf.PluginSdk` v3.x, `ExcludeAssets="runtime"`).

## Build warnings that can be ignored

- `NU1603: Microsoft.Web.WebView2 X.X was not found; Y was resolved instead`: NuGet floor-vs-actual mismatch.
- `CS9057: Analyzer assembly ... references version '5.6.0.0' of the compiler`: only matters with `[FrontedV3Control]`, which this plugin doesn't use.
- Hundreds of `CS1591: Missing XML comment` on `neo-bpsys-wpf.Core` types: not plugin code.

## Dead / stale files (do not update these)

- `wwwroot/hunters_list.txt`: referenced nowhere.
- `wwwroot/js/config.js` `AVAILABLE_HUNTERS` / `AVAILABLE_SURVIVORS`: stale hardcoded lists. Runtime picks are by folder name.
- `wwwroot/js/config.js` `DEV_DATA`: the sample cast for the dev page (used, not dead).
- `wwwroot/scenes/<id>/keyframe_animations.json`, `/api/theatre`: legacy, unused by the current frontend.

## Key source files (C#)

- `Plugin.cs`: entry point, host DI wiring.
- `Services/WebServer.cs`: HTTP server, API above, listener fallback, local-only writes.
- `Services/CharacterDownloadService.cs`: catalog parsing, model downloading, folder-name sanitization.
- `ViewModels/SettingsPageViewModel.cs`: settings tab (port, scenes, viewer settings import/export, character download).
- `ViewModels/StatsViewerWindowViewModel.cs`: pick state serialized for `/api/characters`.
- `Views/SettingsPage.xaml`: has an implicit TextBlock style (`TextFillColorPrimaryBrush`) so text isn't black on dark themes.
- `Views/StatsViewerWindow.xaml(.cs)`: WebView2 host; root is `<controls:FrontedWindowBase>`; the `OnContentChanged` override.

## Reference

- **Plugin dev guide**: <https://docs.bpsys.plfjy.top/dev/plugin/plugin-development.html>
- **Docs hub**: <https://docs.bpsys.plfjy.top/dev/>
- **API reference**: <https://docs.bpsys.plfjy.top/api/api/index.html>
- **Host repo**: <https://github.com/PLFJY/neo-bpsys-wpf> (`neo-bpsys-wpf.ExamplePlugin/` is a working v3 example)
