// `npm run test:e2e`: the browser tests in e2e/, against a production build of
// Latentry, a mock A1111 web UI, a mock ComfyUI, two mock diffusers servers
// with pose and a mock stable-diffusion.cpp sd-server (see playwright.config.ts). This makes a
// temp folder for the run's settings, saved pictures and traces, runs
// Playwright, and deletes the folder again, so a run leaves nothing behind.
// Arguments go on to `playwright test`.
//
//   E2E_CHANNEL=msedge   use an installed browser instead of Playwright's Chromium
//   E2E_KEEP=1           keep the temp folder (traces of failed tests) afterwards
//   E2E_PORT, E2E_MOCK_PORT, E2E_COMFY_PORT, E2E_POSE_PORT, E2E_POSE_SINGLE_PORT, E2E_SDCPP_PORT
//                        the ports (3137–3142)
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const port = process.env.E2E_PORT || '3137'
const mockPort = process.env.E2E_MOCK_PORT || '3138'
const comfyPort = process.env.E2E_COMFY_PORT || '3139'
const posePort = process.env.E2E_POSE_PORT || '3140'
const poseSinglePort = process.env.E2E_POSE_SINGLE_PORT || '3141'
const sdcppPort = process.env.E2E_SDCPP_PORT || '3142'
const root = mkdtempSync(path.join(tmpdir(), 'latentry-e2e-'))
mkdirSync(path.join(root, 'out'))
// One workflow, as ComfyUI's Export (API) writes it, for the ComfyUI backend's folder.
mkdirSync(path.join(root, 'workflows'))
writeFileSync(
  path.join(root, 'workflows', 'portrait.json'),
  JSON.stringify({
    4: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'base.safetensors' } },
    6: { class_type: 'CLIPTextEncode', inputs: { text: '', clip: ['4', 1] } },
    7: { class_type: 'CLIPTextEncode', inputs: { text: '', clip: ['4', 1] } },
    5: { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512, batch_size: 1 } },
    3: {
      class_type: 'KSampler',
      inputs: { seed: 1, steps: 20, cfg: 7, sampler_name: 'euler', scheduler: 'normal', denoise: 1, model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] },
    },
    8: { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
    9: { class_type: 'SaveImage', inputs: { filename_prefix: 'ComfyUI', images: ['8', 0] } },
  })
)
// The same with one of ComfyUI's partner nodes, which the list shows as one that cannot run.
const portrait = JSON.parse(readFileSync(path.join(root, 'workflows', 'portrait.json'), 'utf8'))
writeFileSync(
  path.join(root, 'workflows', 'online.json'),
  JSON.stringify({ ...portrait, 20: { class_type: 'GeminiImageNode', inputs: { prompt: ['6', 0] } }, 21: { class_type: 'PreviewImage', inputs: { images: ['20', 0] } } })
)
// Wildcards with one line each, so a test knows what a run's prompt becomes.
mkdirSync(path.join(root, 'wildcards', 'places'), { recursive: true })
writeFileSync(path.join(root, 'wildcards', 'weather.txt'), '# one choice per line\nlight rain\n')
writeFileSync(path.join(root, 'wildcards', 'places', 'coast.txt'), 'rocky coast\n')
// A YAML file's keys are wildcards too, without the file's name: __sky__.
writeFileSync(path.join(root, 'wildcards', 'more.yaml'), 'sky:\n  - clear sky\n')
writeFileSync(
  path.join(root, 'settings.json'),
  JSON.stringify({
    version: 1,
    // A backends list replaces GEN_BACKENDS and the rest of .env.local's.
    backends: [
      { id: 'mock', kind: 'a1111', url: `http://127.0.0.1:${mockPort}/`, profile: 'generic' },
      // The two files the mock ComfyUI lists for a reference picture (IPAdapter_plus).
      {
        id: 'comfy',
        kind: 'comfyui',
        url: `http://127.0.0.1:${comfyPort}/`,
        profile: 'sdxl',
        workflowsDir: path.join(root, 'workflows'),
        ipAdapter: 'ip-adapter-plus_sdxl_vit-h.safetensors',
        clipVision: 'private-folder/vit-h.safetensors',
      },
      { id: 'pose', kind: 'diffusers', url: `http://127.0.0.1:${posePort}/`, profile: 'sdxl' },
      { id: 'pose-single', kind: 'diffusers', url: `http://127.0.0.1:${poseSinglePort}/`, profile: 'sdxl' },
      { id: 'cpp', kind: 'sdcpp', url: `http://127.0.0.1:${sdcppPort}/`, profile: 'generic' },
      // The same mock web UI with a ControlNet set for edges pictures, through its ControlNet extension.
      { id: 'forge', kind: 'a1111', url: `http://127.0.0.1:${mockPort}/`, profile: 'generic', controlnets: { canny: 'mock-union [0123abcd]' } },
    ],
    gallery: { saveDir: path.join(root, 'out'), dirs: [], autoTag: false },
    engine: { autoStart: false },
    wildcards: { dir: path.join(root, 'wildcards') },
  })
)

let status = 1
try {
  const result = spawnSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, E2E_ROOT: root, E2E_PORT: port, E2E_MOCK_PORT: mockPort, E2E_COMFY_PORT: comfyPort, E2E_POSE_PORT: posePort, E2E_POSE_SINGLE_PORT: poseSinglePort, E2E_SDCPP_PORT: sdcppPort },
  })
  status = result.status ?? 1
} finally {
  if (process.env.E2E_KEEP === '1') console.log(`Kept ${root}`)
  else rmSync(root, { recursive: true, force: true })
}
process.exit(status)
