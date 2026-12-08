// Your own ComfyUI workflows: API-format JSON files in a folder set for a
// comfyui backend, picked on the Generate page by file name and filled in
// here with the form's values. The browser only ever names a file; the
// graph is read and filled on this server.

import { open, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { comfyGraphRoles, type ComfyRoles, type ComfySlot, type LoraUse } from '@/lib/image-meta'
import { WORKFLOW_NAME, type GenerateRequest } from './types'

export { WORKFLOW_NAME }

/** At most this many workflows are listed from one folder. */
export const MAX_WORKFLOWS = 200
/** A workflow file larger than this is not read. */
export const MAX_WORKFLOW_BYTES = 1024 * 1024

type GraphNode = { class_type: string; inputs: Record<string, unknown>; _meta?: { title?: unknown } }
export type ComfyGraph = Record<string, GraphNode>

/** What the Generate page is told about a workflow: what it could not find, or why it cannot run. */
export interface WorkflowInfo {
  name: string
  missing: ('negative' | 'seed' | 'size' | 'steps' | 'cfg' | 'sampler')[]
  problem?: string
  /** It has a LoadImage marked `latentry:pose`, so it can follow a skeleton. */
  pose?: true
}

/** How a skeleton is drawn for a workflow. */
export type SkeletonStyle = 'openpose' | 'dwpose'

/** `latentry:pose` as a word of its own: not the start of `latentry:pose_strength`. */
const POSE_MARKER = /latentry:pose(?![\w-])/
const POSE_STRENGTH_MARKER = /latentry:pose_strength(?![\w-])/

/**
 * Where a workflow takes the skeleton: the first LoadImage whose title has
 * `latentry:pose`, drawn the way its title says ("openpose"), else
 * "dwpose" (what Anima's pose adapter was trained on). Also the node marked
 * `latentry:pose_strength`, whose `strength` takes the pose strength.
 */
export function poseSlots(graph: ComfyGraph): { image: string; style: SkeletonStyle; strength?: string } | null {
  const titled = (id: string) => (typeof graph[id]?._meta?.title === 'string' ? (graph[id]._meta!.title as string) : '')
  const ids = Object.keys(graph).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  const image = ids.find((id) => graph[id].class_type === 'LoadImage' && POSE_MARKER.test(titled(id)))
  if (!image) return null
  const strength = ids.find((id) => POSE_STRENGTH_MARKER.test(titled(id)) && typeof graph[id].inputs?.strength === 'number')
  return { image, style: /openpose/i.test(titled(image).replace(POSE_MARKER, '')) ? 'openpose' : 'dwpose', ...(strength ? { strength } : {}) }
}

/** A workflow's JSON as a graph to run, or why it is not one. */
export function asApiGraph(json: unknown): { graph: ComfyGraph } | { error: string } {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return { error: 'Not a ComfyUI workflow' }
  if (Array.isArray((json as { nodes?: unknown }).nodes)) {
    return { error: 'This is the editor format. In ComfyUI, save it with Export (API).' }
  }
  const nodes = Object.values(json as Record<string, unknown>)
  if (!nodes.length || !nodes.every((node) => node && typeof node === 'object' && typeof (node as GraphNode).class_type === 'string')) {
    return { error: 'Not a ComfyUI workflow in API format' }
  }
  return { graph: json as ComfyGraph }
}

/** What a workflow lacks for Latentry to fill it, or why it cannot run at all. */
export function describe(name: string, graph: ComfyGraph): WorkflowInfo {
  const roles = comfyGraphRoles(graph)
  const missing: WorkflowInfo['missing'] = []
  if (!roles.negative) missing.push('negative')
  if (!roles.seed) missing.push('seed')
  if (!roles.width || !roles.height) missing.push('size')
  if (!roles.steps) missing.push('steps')
  if (!roles.cfg) missing.push('cfg')
  if (!roles.samplerName) missing.push('sampler')
  const problem = !roles.positive ? 'No prompt found (mark its node latentry:prompt)' : !roles.outputs.length ? 'No SaveImage or PreviewImage node' : undefined
  return { name, missing, ...(problem ? { problem } : {}), ...(poseSlots(graph) ? { pose: true as const } : {}) }
}

/** The folder's real path, and a file's inside it, or null when the name or the file would leave it. */
async function insideFolder(dir: string, name: string): Promise<string | null> {
  if (!WORKFLOW_NAME.test(name)) return null
  try {
    const root = await realpath(dir)
    const file = await realpath(path.join(root, `${name}.json`))
    return path.dirname(file) === root ? file : null
  } catch {
    return null
  }
}

/** A file read whole, if it is a file of at most `max` bytes. */
async function readCapped(file: string, max: number): Promise<string | null> {
  const handle = await open(file, 'r')
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > max) return null
    return (await handle.readFile()).toString('utf8')
  } finally {
    await handle.close()
  }
}

/**
 * The workflows in a folder, by name, with what each lacks. Read-only; no
 * subfolders. `check`, when given, may name a further reason one cannot run
 * (its partner nodes, say); it is asked only about workflows that could.
 */
export async function listWorkflows(dir: string, check?: (graph: ComfyGraph) => Promise<string | undefined>): Promise<WorkflowInfo[]> {
  let entries: string[]
  try {
    entries = (await readdir(dir, { withFileTypes: true })).filter((entry) => entry.isFile() && /\.json$/i.test(entry.name)).map((entry) => entry.name)
  } catch {
    return []
  }
  const names = entries
    .map((file) => file.slice(0, -'.json'.length))
    .filter((name) => WORKFLOW_NAME.test(name))
    .sort((a, b) => a.localeCompare(b))
    .slice(0, MAX_WORKFLOWS)
  const infos: WorkflowInfo[] = []
  for (const name of names) {
    const read = await readWorkflow(dir, name)
    if ('error' in read) {
      infos.push({ name, missing: [], problem: read.error })
      continue
    }
    const info = describe(name, read.graph)
    const problem = !info.problem && check ? await check(read.graph) : undefined
    infos.push(problem ? { ...info, problem } : info)
  }
  return infos
}

/** One workflow's graph, by name, from inside the folder only. */
export async function readWorkflow(dir: string, name: string): Promise<{ graph: ComfyGraph } | { error: string }> {
  const file = await insideFolder(dir, name)
  if (!file) return { error: 'No such workflow' }
  let text: string | null
  try {
    text = await readCapped(file, MAX_WORKFLOW_BYTES)
  } catch {
    return { error: 'Could not read the workflow' }
  }
  if (text === null) return { error: `A workflow is at most ${MAX_WORKFLOW_BYTES / 1024 / 1024} MB` }
  try {
    return asApiGraph(JSON.parse(text))
  } catch {
    return { error: 'The workflow is not valid JSON' }
  }
}

/** The loaders whose output 0 is the diffusion model alone: ComfyUI's own, and ComfyUI-GGUF's. */
const UNET_LOADERS = new Set(['UNETLoader', 'UnetLoaderGGUF', 'UnetLoaderGGUFAdvanced'])

/**
 * Where a workflow's LoRAs go: after its checkpoint loader (model and clip),
 * else after its one UNET loader (model only). With two UNET loaders, which
 * one a LoRA is for cannot be told, so it is refused.
 */
function loraAnchor(graph: ComfyGraph, roles: ComfyRoles): { loader: string; modelOnly: boolean } | { error: string } {
  if (roles.checkpointLoader) return { loader: roles.checkpointLoader, modelOnly: false }
  const unets = Object.keys(graph).filter((id) => UNET_LOADERS.has(graph[id].class_type))
  if (unets.length === 1) return { loader: unets[0], modelOnly: true }
  if (unets.length > 1) return { error: 'LoRAs cannot go into a workflow with more than one UNET loader' }
  return { error: 'LoRAs need a checkpoint or UNET loader in the workflow' }
}

/**
 * A copy of the workflow with the form's values put in, ready to queue:
 * - the prompt (without its LoRA calls) and negative, the seed, size (batch
 *   of one), steps and cfg where they were found; sampler and scheduler when
 *   not "Default"; `checkpoint`, if given, into the checkpoint loader
 * - one LoraLoader per call, after the checkpoint loader, with everything
 *   that used the loader's model and clip moved onto the last LoRA; with no
 *   checkpoint loader, one LoraLoaderModelOnly per call after the UNET
 *   loader, for the model only (its text encoder is loaded apart)
 * - SaveImage swapped for PreviewImage, so nothing lands in ComfyUI's output
 *   folder; the picture is read from the first output
 * - with a pose run, the uploaded skeleton's name into the `latentry:pose`
 *   LoadImage, and the pose strength into a `latentry:pose_strength` node
 */
export function fillWorkflow(
  graph: ComfyGraph,
  request: GenerateRequest,
  options: {
    seed: number
    prompt: string
    sizeMultiple: number
    checkpoint?: string
    loras: { file: string; use: LoraUse }[]
    /** The skeleton as LoadImage names it ("latentry/x.png"); a placeholder for a trial fill. */
    pose?: { image: string; strength: number }
  }
): { graph: ComfyGraph; output: string } | { error: string } {
  const filled = structuredClone(graph)
  const roles: ComfyRoles = comfyGraphRoles(filled)
  if (!roles.positive) return { error: 'The workflow has no prompt Latentry can find (mark its node latentry:prompt)' }
  const output = roles.outputs[0]
  if (!output) return { error: 'The workflow has no SaveImage or PreviewImage node' }
  if (options.pose) {
    const slots = poseSlots(filled)
    if (!slots) return { error: 'This workflow cannot follow a skeleton: mark its pose LoadImage latentry:pose' }
    filled[slots.image].inputs.image = options.pose.image
    if (slots.strength) filled[slots.strength].inputs.strength = options.pose.strength
  }

  const set = (slot: ComfySlot | undefined, value: unknown) => {
    if (slot) filled[slot.node].inputs[slot.input] = value
  }
  const snap = (value: number) => Math.max(options.sizeMultiple, Math.round(value / options.sizeMultiple) * options.sizeMultiple)
  set(roles.positive, options.prompt)
  // The SDXL encoder reads two texts; both get the prompt.
  const positiveNode = filled[roles.positive.node]
  if (roles.positive.input === 'text_g' && typeof positiveNode.inputs.text_l === 'string') positiveNode.inputs.text_l = options.prompt
  set(roles.negative, request.negative_prompt)
  if (roles.negative?.input === 'text_g' && typeof filled[roles.negative.node].inputs.text_l === 'string') filled[roles.negative.node].inputs.text_l = request.negative_prompt
  set(roles.seed, options.seed)
  set(roles.width, snap(request.width))
  set(roles.height, snap(request.height))
  set(roles.batch, 1)
  set(roles.steps, request.num_inference_steps)
  set(roles.cfg, request.guidance_scale)
  if (request.sampler && request.sampler !== 'Default') set(roles.samplerName, request.sampler)
  if (request.scheduler && request.scheduler !== 'Default') set(roles.scheduler, request.scheduler)
  // A checkpoint goes only where a checkpoint is loaded: a UNET (diffusion model) loader keeps its own file.
  if (options.checkpoint && roles.model?.input === 'ckpt_name') set(roles.model, options.checkpoint)

  if (options.loras.length) {
    const anchor = loraAnchor(filled, roles)
    if ('error' in anchor) return { error: `${anchor.error}: ${options.loras.map(({ use }) => use.name).join(', ')}` }
    const { loader, modelOnly } = anchor
    let model: [string, number] = [loader, 0]
    let clip: [string, number] = [loader, 1]
    const added = new Set<string>()
    options.loras.forEach(({ file, use }, index) => {
      const id = `latentry-lora-${index + 1}`
      filled[id] = modelOnly
        ? { class_type: 'LoraLoaderModelOnly', inputs: { model, lora_name: file, strength_model: use.weight } }
        : { class_type: 'LoraLoader', inputs: { model, clip, lora_name: file, strength_model: use.weight, strength_clip: use.weight } }
      added.add(id)
      model = [id, 0]
      if (!modelOnly) clip = [id, 1]
    })
    // Everything that read the loader's MODEL (and a checkpoint's CLIP) reads the last LoRA's.
    for (const [id, node] of Object.entries(filled)) {
      if (added.has(id)) continue
      for (const [key, value] of Object.entries(node.inputs ?? {})) {
        if (Array.isArray(value) && String(value[0]) === loader && (value[1] === 0 || (!modelOnly && value[1] === 1))) {
          node.inputs[key] = value[1] === 0 ? model : clip
        }
      }
    }
  }

  for (const id of roles.outputs) {
    const node = filled[id]
    if (node.class_type === 'SaveImage') filled[id] = { class_type: 'PreviewImage', inputs: { images: node.inputs.images } }
  }
  return { graph: filled, output }
}
