<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.png">
  <img alt="Latentry: private, local image generation. Every picture remembered." src="docs/assets/banner-light.png">
</picture>

# Latentry

**Manual: https://33rd-kk.github.io/latentry/**

**Private, local image generation. Every picture remembered.**

Latentry is a web UI that runs on your own computer, in front of the image
models you already run, its own engine, or both. Your prompts, pictures,
settings and tokens stay on your machine: nothing is sent anywhere you did
not set up, and nothing is reported back. Every picture is saved with how it
was made, and the gallery finds it again by what it shows or how it was
made, then sends those settings back to the form to make it again.

## What it does

- **Generate.** Text-to-image, img2img (variation, or a picture as a pose
  reference) and inpainting with a painted mask. Hires fix redraws a new
  picture at a larger size, and Upscale does the same to one already in the
  gallery, and Extend grows a picture's canvas and draws the new area. Fix
  faces finds the faces in a picture on this computer and redraws each one
  larger. Control pictures (edges, depth, line art) made on this computer
  from a reference, and a reference picture's look (IP-Adapter), guide a
  run beside a pose. `__wildcards__` in a prompt take a line from a folder of text or
  YAML files, and `{red|blue}` picks one choice per run. Runs
  live on the server, so a reload or a second tab picks up a run in progress,
  and more runs queue behind the one going. An X/Y grid draws a run again
  for each value of one or two settings, to compare them side by side, or
  with each of ComfyUI's checkpoints.
- **Poses from group pictures, turned in 3D.** Drop in any picture, pick
  which of the people in it to follow (one, several or everyone), turn the
  pose in 3D, drag a joint and frame it, then generate along that skeleton.
  Works on the built-in engine (SDXL family and Anima), on ComfyUI and on
  A1111 / Forge with a ControlNet, and on servers that offer pose control;
  detection and turning come from
  [poseorbit](https://github.com/33rd-kk/poseorbit).
- **A gallery that knows how every picture was made.** Every finished image
  is saved with its settings embedded (readable by A1111's PNG Info too).
  Other folders, such as ComfyUI or web UI outputs, are browsed read-only,
  and their settings are read from PNG, JPEG and WebP alike, including
  those saved by ComfyUI with custom samplers, by stable-diffusion.cpp and
  by NovelAI. A folder of hundreds of thousands of pictures stays quick:
  once read, it is searched from memory, and nothing is written to disk.
  - Search prompts and tags, or one setting: `model:`, `seed:`,
    `steps:>=30`, `w:1024`; leave pictures out with `-tag`. The search box
    suggests tags, settings and how to write a search. Save a search by
    name, kept in this browser only.
  - Rate pictures with 1–5 stars, kept beside the settings file and never
    in the picture, then filter or order by them.
  - Order by date, name, size, date made or pixel count; filter by shape,
    file type, age, resolution, model and more.
  - Stack pictures that share a prompt or seed, and compare two side by side
    or with a slider, with what differs between them. An X/Y grid opens as
    the grid it was asked for.
  - Send a picture's settings, tags or the picture itself back to the form,
    or show it in your file manager. Save a picture, or a selection as one
    ZIP, without its settings when you share it.
- **Tags.** Extract WD14 tags from a source image and carry a character's
  look into the prompt by group (hair, eyes, outfit…). Show tags under every
  gallery card, tag one picture or a whole selection at once, and keep the
  tags in the file. Tagging runs inside Latentry (on the CPU, with a WD14
  model you download), or on a backend that has a tagger.
- **Several backends, several model families.** Each backend keeps its own
  form. A *profile* (Anima, SDXL, Illustrious / NoobAI, Pony, generic) sets
  sizes, steps, CFG, negative prompt, artist notation and quality tags. Change
  it any time. Keep a model's link and the settings its page recommends, and
  put them on the form with one click.
- Light and dark. The UI is in English and Japanese, and other languages
  can be added (see [Translations](#translations)).

### Screenshots

![The generate page: the engine with Illustrious XL, the prompt, a reference's pose with a hand raised and turned in the 3D view, and the two pictures generated from it](docs/assets/screenshot-generate.webp)

![The gallery: every saved picture, newest first, with search and filters](docs/assets/screenshot-gallery.webp)

![The viewer's side panel: the settings a picture was made with, its prompt as tags, and WD14 tags read from the image](docs/assets/screenshot-viewer.webp)

<sub>The pictures were generated with Anima through Latentry, from original
prompts (no named characters or artists).</sub>

## Privacy

Latentry is built to leave as little behind as it can, and to send nothing
anywhere you did not choose. In short:

- **Nothing leaves your machine** except requests to the backends you set
  up, and downloads you start: installing and building (packages, and the
  UI's font, fetched once at build time), and the engine, models and tagger
  from the Setup page. No telemetry: the anonymous usage reports of Next.js
  and Hugging Face are turned off.
- **Closed by default.** It listens on 127.0.0.1, settings can only be
  changed from this computer, and a backend's token is only ever sent to that
  backend.
- **The browser keeps little.** The gallery's search, order and filters are
  not stored, and its index of a folder is kept in memory only. **Secret
  mode** keeps what you type out of browser storage and blurs the gallery.
- **Your files are yours.** Latentry writes pictures, and tags you ask for,
  into its own save folder only, and never deletes, moves or renames a
  picture.

The manual's [Privacy](https://33rd-kk.github.io/latentry/guide/privacy/)
page lists what is kept where.

Latentry is the reference implementation of the
[Local Image Generation Security Profile (LIGSP)](https://github.com/33rd-kk/local-image-gen-security),
which says what a local image-generation setup must do to be secure by
default. It conforms to LIGSP 0.1, level 2; its
[conformance table](https://33rd-kk.github.io/latentry/reference/ligsp/)
says how. Check your own setup, backends included, with
`uvx local-image-gen-security check http://127.0.0.1:3000`.

## Backends

| Kind | What | Notes |
|---|---|---|
| Latentry's engine | Installed and run by Latentry itself, one per NVIDIA GPU ([engine/](engine/README.md)) | Stock diffusers. SDXL family: img2img, inpaint, pose, control pictures, IP-Adapter. Anima: img2img, inpaint, pose (v1.0). Hires fix and Upscale with Lanczos. 3D pose turning. |
| `diffusers` | Any server speaking the small HTTP API in [docs/backend-api.md](docs/backend-api.md) | img2img, inpaint, pose, hires fix, Upscale (each if the server offers it), precise cancel |
| `a1111` | AUTOMATIC1111, Forge or Forge Neo started with `--api` | img2img, inpaint, hires fix and Upscale with the web UI's upscalers. Pose (the skeleton drawn by Latentry's engine) and edges, depth and line art through its ControlNet extension, with ControlNets chosen on Settings. |
| `comfyui` | A ComfyUI server | txt2img, img2img and inpaint with LoRAs, from a graph Latentry builds; the checkpoint is chosen on Settings. Hires fix and Upscale with Lanczos or an upscale model. Pose with a ControlNet chosen there, the skeleton drawn by Latentry's engine; edges, depth and line art with ControlNets chosen per kind; a reference picture (IP-Adapter) with the IPAdapter_plus nodes. Precise cancel. |
| `sdcpp` | A [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) `sd-server`: no Python; Vulkan, Metal, CUDA or CPU; GGUF models | txt2img, img2img, inpaint, hires fix and Upscale as far as its loaded model can, with LoRAs. No pose control. Precise cancel. |

Use the built-in engine, the servers you already run, or both.

## Getting started

With Docker (Docker Desktop on Windows, Docker Engine on Linux). The
manual's [Support](https://33rd-kk.github.io/latentry/reference/support/)
page lists the systems, GPUs and browsers that are checked.

```bash
git clone https://github.com/33rd-kk/latentry.git
cd latentry
docker compose -f compose.yaml -f compose.gpu.yaml up -d   # with an NVIDIA GPU
docker compose up -d                                       # without
docker compose exec latentry npm run owner-code
```

The last command prints a one-time code. Open **http://localhost:3000**,
type the code on **Pair this device**, and your browser becomes the
**owner device**: it may change Settings and Setup. In a container no
address is trusted as "this computer", so every browser pairs, yours
included ([why](https://33rd-kk.github.io/latentry/install/docker/#why-your-browser-has-to-pair)).

The first page then asks what you want to do with Latentry (nothing needs reinstalling to switch later):

- **Browse only**: look through the folders you already have, read-only,
  with no GPU ([gallery-only mode](https://33rd-kk.github.io/latentry/guide/gallery-only/)).
  Mount them into the container first
  ([how](https://33rd-kk.github.io/latentry/install/docker/#your-own-picture-folders)),
  then add them on **Settings > Gallery folders**.
- **Set up generating**: the engine, or servers you already run. On
  **Setup**:

1. **Install the engine.** Latentry looks at your GPU and installs Python
   3.12, the matching PyTorch build (CUDA 13.0 / 12.8 / 12.6 by driver, or
   CPU), stock diffusers and its engine into the data volume. About 3–4 GB,
   a few minutes.
2. **Download a model.** Each is fetched from its publisher on Hugging Face
   after you accept its license, which the page shows first (some are
   non-commercial).
3. **Download a tagger** for reading tags from pictures (WD14, Apache-2.0).

Then **Generate**. Everything Latentry keeps (settings, pictures, engine,
models) is in the `latentry-data` volume; `docker compose down -v` removes
it all. Latentry is published on this computer only; to use it from a
phone, see the manual's
[Docker](https://33rd-kk.github.io/latentry/install/docker/#other-devices)
page.

**Without Docker** (on a Mac, where a container cannot use the GPU, or to
run it directly), with Node.js 22.19 or newer:

```bash
./install.sh                                         # Linux, macOS
powershell -ExecutionPolicy Bypass -File install.ps1 # Windows
```

When it says Ready, open **http://localhost:3000/setup**; a browser on this
computer needs no pairing. Start it again later with `npm start`. See
[Without Docker](https://33rd-kk.github.io/latentry/install/native/).

### Using servers you already run

In Docker, add them under **Settings**. A server on this computer is
`http://host.docker.internal:<port>` from inside the container (see
[Backends on this computer](https://33rd-kk.github.io/latentry/install/docker/#backends-on-this-computer)).
The engine is not installed until you install it on Setup.

Without Docker, to use only those, install with `./install.sh --no-engine` (Windows:
`install.ps1 -NoEngine`): Latentry then skips the engine and points you to
**Settings** instead of the Setup page.

List them in `.env.local` (copied from [.env.example](.env.example)) or add
them under **Settings**. A minimal `.env.local`:

```bash
GEN_BACKENDS=sdxl|a1111|http://localhost:7860|illustrious
GALLERY_SAVE_DIR=./output
```

Two backends, one of them protected:

```bash
GEN_BACKENDS=anima|diffusers|http://localhost:7865|anima;sdxl|a1111|http://localhost:7860|illustrious
GEN_TOKEN_SDXL=user:password
GALLERY_SAVE_DIR=D:\pictures\latentry
GALLERY_DIRS=D:\ComfyUI\output
```

Every variable is described in [.env.example](.env.example). For development,
`npm ci && npm run dev` works as before.

You can also configure everything from **Settings** in the app: backends
(with a connection test), the save folder and other gallery folders, the
WD14 tagger, and each model profile's default size, steps, CFG, negative
prompt, quality tags and artist notation. Changes are saved to
`latentry.settings.json` and apply immediately; anything not set there falls
back to `.env.local`.

## Things to know

- **The gallery reads folders on the machine running Latentry.** Backends can
  live elsewhere on the network, but `GALLERY_SAVE_DIR` and `GALLERY_DIRS`
  must be local (or a mounted share). Folders are set in `.env.local` or on
  the Settings page, which only this computer can change.
- **Images are saved twice** if your backend also saves its own copy.
  Latentry's copy is the one with the settings embedded. Turn the backend's
  saving off if you do not want both.
- **One run per backend at a time.** More wait in a queue and start in turn.
  Different backends run in parallel; with two GPUs, Latentry runs an engine
  on each.
- **Models are never part of Latentry.** The Setup page downloads only what
  you pick, after showing its license. NoobAI XL, for one, is non-commercial.
- **Settings can only be changed on the machine running Latentry**
  (`http://localhost`, without Docker), or from an owner device: run
  `npm run owner-code` in a terminal there (in Docker,
  `docker compose exec latentry npm run owner-code`) and type the code into
  your browser ([Owner device](https://33rd-kk.github.io/latentry/guide/owner-device/)).
  Other devices see the app but not the settings page. `SETTINGS_EDIT=lan`
  allows every device on the network instead, `SETTINGS_EDIT=off` turns it
  off. Since settings choose which folders are read and written, only open
  this up on a network you trust.
- **It is meant for your own machine or LAN.** It listens on 127.0.0.1
  unless `LATENTRY_HOST` says otherwise. `/api` only answers for
  `localhost` and private-network addresses (add others with
  `ALLOWED_HOSTS`), refuses cross-site requests, and rate-limits per IP.
  There are no accounts: this computer can always use it, and other devices
  must be paired with a code first. To expose it further, put an
  authenticating reverse proxy in front of it, on this computer, one that
  overwrites `X-Forwarded-For`.
- **Pairing protects Latentry, not your backends.** A ComfyUI, A1111 /
  Forge or sd.cpp server on another computer listens on the network, and
  anyone who reaches it can use it (ComfyUI and sd-server have no login).
  Keep backends on this computer where you can; otherwise use `--api-auth`
  for A1111 / Forge and an authenticating proxy for ComfyUI and sd-server. Settings warns about one reached over the
  network without a token, and about a ComfyUI that SwarmUI shares (keep
  SwarmUI on localhost or turn on its login).

## Translations

The UI is in English and Japanese. English (`locales/en.json`) is the
source for every other catalog. The Japanese one (`locales/ja.json`) was
written directly, without sending the strings to a translation service. To add a
language, write its translations into a file and read them in with the
`file` provider, or connect a machine translation service or an LLM as a
provider in `scripts/translators/` (a few lines; see
[its README](scripts/translators/README.md)). A service gets every English
UI string, so prefer one that runs on your own computer:

```bash
I18N_FILE=de.json TRANSLATOR=file npm run i18n:translate -- de --all   # writes locales/de.json
npm run i18n:check                                                      # missing / stale / broken keys
```

Placeholders such as `{count}` are protected from the translator, only new or
changed English strings are sent on later runs, and a key missing from a
catalog shows in English. Browsers whose language has a catalog get it
automatically, and a language menu appears in the header once there is more
than one.

## Development

To report a problem or send a change, see [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
npm run typecheck
npm run lint
npm test          # verify scripts in __tests__/, several at a time, no test framework needed
npm test -- gallery   # just the ones whose name contains "gallery"
VERIFY_JOBS=1 npm test   # one at a time
npm run coverage  # the same with a coverage report in coverage/ (stays on this machine)
npm run i18n:check
ruff check engine # the version in .github/requirements-lint.txt
npm run test:e2e  # browser tests in e2e/ (see below)
npm run engine:lock -- --check   # engine/locks/ match engine/pyproject.toml (needs the pinned uv)
```

CI runs these on every pull request (Ubuntu and Windows on Node.js 22,
Ubuntu on Node.js 24 and 26), plus a production build and the engine's tests.
macOS runs after each merge to main and once a week.

The browser tests run against mock backends: they generate a picture on a
mock A1111 web UI and find it in the gallery, draw with a workflow on a mock
ComfyUI, pick whose pose to follow on mock diffusers-compatible servers, and
draw and cancel on a mock stable-diffusion.cpp sd-server.
They build Latentry into `.next-e2e/` and serve it on port 3137 (the mocks on
3138–3142), with settings and a save folder in a temp
folder that is deleted afterwards, so your own settings, backends and
pictures are never used. The page may not reach any other host. Install a
browser once with `npx playwright install chromium`, or use one you have:
`E2E_CHANNEL=msedge npm run test:e2e`. `E2E_KEEP=1` keeps the temp folder,
with the traces of failed tests in it. The `docs-*` tests check what the
guide says against the app. `a11y.spec.ts` runs axe-core on each page, in
the light and the dark theme, against WCAG 2.1 A and AA: a serious or
critical finding fails it. `mobile.spec.ts` opens each page on a 360px wide
touch screen, in English and in Japanese, and fails if a page is wider than
the screen or a button or label reaches past a card that cuts it off; it
prints text cut off by its own box and controls smaller than 24×24px.

`npm run docs:screenshots` retakes the guide's `docs/assets/manual-*.webp`
the same way (`e2e/screenshots/docs.shots.ts`). Its gallery is made from
[poseorbit](https://github.com/33rd-kk/poseorbit)'s example pictures (a
checkout next to this one, or `POSEORBIT_EXAMPLES`) and drawn stand-ins.
Every `/api` answer has its paths and addresses replaced, and a shot that
still shows this computer's user name, host name, folders or ports fails.
`DOCS_SHOTS_ONLY=manual-viewer` retakes just one. With `DOCS_ENGINE_MODELS`
(and the other `DOCS_ENGINE_*` settings described in
`scripts/docs-screenshots.mjs`), the engine draws a fresh gallery into the
temp folder instead, and the README's gallery and viewer shots, the 3D view,
Setup and a ComfyUI workflow are taken from it (`e2e/screenshots/engine.shots.ts`).
Stop your own engine first.

Layout:

- `lib/backends/`: adapters (`diffusers.ts`, `a1111.ts`, `comfyui.ts`, `sdcpp.ts`) behind one interface
- `lib/profiles/`: model profiles and prompt composition
- `lib/diffusion/job-store.ts`: one live run per backend
- `lib/gallery/`: PNG metadata, saving, folder access
- `lib/settings/`: the settings file, its validation, and who may edit it
- `lib/tagger/`: the built-in WD14 tagger and the choice between it and a backend's
- `app/api/gen/*`, `app/api/gallery/*`: the routes the page talks to
- `components/generate/`, `components/gallery/`: the two pages
- `components/pose3d/`: the 3D pose viewer (three.js only)
- `engine/`: the bundled generation server
- `engine/locks/`: its Python packages pinned per machine and PyTorch build, with hashes;
  made by `npm run engine:lock` (`-- --upgrade` after moving `LOCKED_ON` in
  `lib/engine/locks.ts`; a workflow proposes that monthly)
- The engine's pose detection is [poseorbit](https://github.com/33rd-kk/poseorbit)
  (on PyPI), which finds people, turns their pose in 3D and draws skeletons.
- `locales/`, `scripts/i18n-translate.mjs`: UI text and the translation tool

## License

[MIT](LICENSE); see [NOTICE](NOTICE) for the third-party work it builds on.
The engine's [poseorbit](https://github.com/33rd-kk/poseorbit) is
Apache-2.0. Models downloaded at run time keep their licences; the
Anima pose adapter in particular is non-commercial (see [engine/](engine/README.md)).
