# Configuration

Latentry reads `.env.local` in its folder (the install script copies it from
`.env.example`). The [Settings](../guide/settings.md) page can set backends,
gallery folders, the tagger and profile defaults too; what it saves
(`latentry.settings.json`) takes precedence, and anything it leaves alone
falls back to `.env.local`. Restart Latentry after editing `.env.local`.

| Variable | Default | What it does |
|---|---|---|
| `GEN_BACKENDS` | — | Backends: <code>id&#124;kind&#124;url&#124;profile</code>, separated by `;` |
| `GEN_TOKEN_<ID>` | — | A backend's token, by its id in upper case |
| `GEN_MODEL_<ID>` | first listed | A `comfyui` backend's checkpoint, as ComfyUI lists it |
| `GEN_CONTROLNET_<ID>` | — | A `comfyui` or `a1111` backend's Pose ControlNet, as ComfyUI or the web UI's ControlNet extension lists it; unset: no pose |
| `GEN_CONTROL_CANNY_<ID>`, `GEN_CONTROL_DEPTH_<ID>`, `GEN_CONTROL_LINEART_<ID>` | — | A `comfyui` or `a1111` backend's ControlNet for that kind of control picture, as listed there; unset: that kind is not offered |
| `GEN_IPADAPTER_<ID>`, `GEN_CLIPVISION_<ID>` | — | A `comfyui` backend's IP-Adapter and CLIP vision files for a reference picture (IPAdapter_plus), as ComfyUI lists them; without both, no reference is offered |
| `GALLERY_SAVE_DIR` | `./output` | Where finished pictures are saved; unset: not saved |
| `GALLERY_DIRS` | — | Other folders to browse read-only, separated by `;` |
| `GALLERY_AUTO_TAG` | off | `1`: tag each saved picture with WD14 as it arrives |
| `WD14_MODEL_DIR` | — | Folder of the built-in WD14 tagger (`model.onnx`, `selected_tags.csv`) |
| `WD14_THRESHOLD`, `WD14_CHARACTER_THRESHOLD` | `0.35`, `0.85` | How sure a tag must be |
| `TAGGER_BACKEND` | automatic | `builtin`, or a backend id |
| `A1111_TAGGER_MODEL` | first "wd" model | The A1111 tagger extension's model |
| `LATENTRY_HOST` | `127.0.0.1` | `0.0.0.0` to use Latentry from other devices |
| `SETTINGS_EDIT` | `local` | Who may change settings: `local`, `lan` or `off` |
| `LATENTRY_SETTINGS_FILE` | `./latentry.settings.json` | Where the Settings page saves. Model info (`latentry.models.json`) and the gallery's stars (`latentry.ratings.json`) go in the same folder |
| `LATENTRY_ALLOW_UNC` | off | `1`: let the Settings page use network folders (`\\server\share`) |
| `ALLOWED_HOSTS` | — | Extra hostnames `/api` answers for (behind a reverse proxy) |
| `REQUEST_BUDGET_*` | see below | Per-device request limits; `REQUEST_BUDGET=off` turns them off |
| `LATENTRY_MODE` | from Settings, else `full` | `gallery`: [gallery-only mode](../guide/gallery-only.md), with generating, the engine and backends off and their API closed. Wins over the switch on Settings |
| `LATENTRY_ENGINE` | on | `off`: do not start the built-in engine with Latentry |
| `LATENTRY_RUNTIME_DIR` | `./.runtime` | Where the engine (uv, Python, PyTorch) is installed |
| `HF_TOKEN` | — | Only for models that need a Hugging Face login |
| `PORT` | `3000` | The install scripts' port |

The engine also reads `LATENTRY_DEVICE`, `LATENTRY_DTYPE`, `LATENTRY_OFFLOAD`,
`LATENTRY_MAX_BATCH` and `LATENTRY_VRAM_FRACTION` to override its GPU plan
(see [Setup and the engine](../guide/engine.md)), and `LATENTRY_LORA_KEEP`:
how many LoRAs stay in the loaded model between runs, switched off, so
calling one again is quick (default 4; `0` takes each out after its run).

The variables on this page, and the ones in `.env.example` and the guide,
keep their names and meaning between releases; see
[Compatibility](compatibility.md#environment-variables).

## `.env.example`

Every variable, with its explanation:

```bash
--8<-- ".env.example"
```
