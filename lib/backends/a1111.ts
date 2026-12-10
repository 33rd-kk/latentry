// Adapter for the AUTOMATIC1111 / Forge web UI API (/sdapi/v1/*), started
// with --api (and --api-auth user:pass if GEN_TOKEN_<ID> is set).
//
// That API is shaped differently from the one the UI speaks: txt2img and
// img2img block until every image is done and answer with all of them at
// once, and progress lives on a separate endpoint. So this adapter keeps the
// request open in the background, polls /sdapi/v1/progress while it waits to
// synthesise "start" and "step", and turns the final answer into one "image"
// per picture. The page cannot tell the difference.
//
// Known limits, compared with the diffusers-compatible API:
// - /sdapi/v1/interrupt stops whatever is running. Cancel only sends it while
//   the run in progress is the one this adapter started (matched by
//   job_timestamp), so it cannot stop someone else's work in the web UI.
// - Pose and control pictures go through the ControlNet extension (built
//   into Forge) with a ControlNet chosen in Settings. Latentry draws each
//   picture (pose with its own engine, which must be running), so the
//   extension runs no preprocessor of its own.
// - No reference picture (IP-Adapter).
// - Tagging needs the WD14 tagger extension (/tagger/v1/*).
//
// Beside it: a1111-transport.ts (the HTTP), a1111-payload.ts (a request in
// the web UI's field names) and a1111-tagger.ts (the tagger's answer).

import { CONTROL_KINDS, type ControlKind } from '@/lib/control/kinds'
import { hiresSteps, LANCZOS } from '@/lib/diffusion/hires'
import { loraCallsInPrompt } from '@/lib/image-meta'
import { getProfile } from '@/lib/profiles'
import { a1111Hints, problemOf } from './hints'
import { errorMessage, isAbortError, stripDataUrl } from './http'
import { controlScripts, DEFAULT, picturesFrom, seedsFromInfo, toA1111Payload, type A1111Payload, type ControlUnit } from './a1111-payload'
import { chooseTaggerModel, parseTaggerCaption } from './a1111-tagger'
import { httpTransport, type A1111Transport, type ProgressState } from './a1111-transport'
import { letterboxedControl, preparedSkeleton } from './images'
import { runningEngine, type PoseReader } from './pose-engine'
import type {
  BackendAdapter,
  BackendConfig,
  BackendEvent,
  BackendProblem,
  BackendStatus,
  GenerateRequest,
  Outcome,
  PoseRequest,
  Preset,
  WdTag,
} from './types'

const POLL_MS = 500
const STATUS_TIMEOUT_MS = 4 * 1000
const STATIC_CACHE_MS = 60 * 1000
const TAG_TIMEOUT_MS = 60 * 1000

interface Inflight {
  /** The web UI's job_timestamp for our run, once a progress poll has seen it. */
  runId: string | null
  cancelRequested: boolean
}

interface StaticInfo {
  at: number
  samplers: string[]
  schedulers: string[]
  upscalers: string[]
  taggerModel: string | null
  /** The ControlNet extension's script name, as /sdapi/v1/scripts lists it for txt2img; null without the extension. */
  controlnetScript: string | null
  /** The ControlNets it lists, "None" left out; empty without the extension. */
  controlnets: string[]
}

// Per backend id, so separate requests (each builds its own adapter) share them.
const globalForA1111 = globalThis as typeof globalThis & {
  __a1111Inflight?: Map<string, Inflight>
  __a1111Static?: Map<string, StaticInfo>
}
const inflightRuns = (globalForA1111.__a1111Inflight ??= new Map())
const staticInfo = (globalForA1111.__a1111Static ??= new Map())

/**
 * The web UI's upscalers that need nothing fetched. "None" is no upscaler (so
 * no hires fix), and one whose model is only a URL would make the web UI
 * download it, a pickled .pth as a rule, on first use.
 */
function localUpscalers(body: unknown): string[] {
  if (!Array.isArray(body)) return []
  return body.flatMap((item) => {
    const { name, model_path: modelPath } = (item ?? {}) as { name?: unknown; model_path?: unknown }
    if (typeof name !== 'string' || !name || name === 'None') return []
    return typeof modelPath === 'string' && /^[a-z][a-z0-9+.-]*:\/\//i.test(modelPath) ? [] : [name]
  })
}

/** The ControlNet extension's script, as a /sdapi/v1/scripts answer names it for txt2img and img2img. */
function controlnetScriptIn(body: unknown): string | null {
  const lists = (body ?? {}) as { txt2img?: unknown; img2img?: unknown }
  const find = (list: unknown) => (Array.isArray(list) ? list.find((name): name is string => typeof name === 'string' && name.toLowerCase() === 'controlnet') : undefined)
  const script = find(lists.txt2img)
  return script && find(lists.img2img) ? script : null
}

/** The ControlNets a /controlnet/model_list answer names, "None" (no model) left out. */
function controlnetModels(body: unknown): string[] {
  const list = (body as { model_list?: unknown } | null)?.model_list
  return Array.isArray(list) ? list.filter((name): name is string => typeof name === 'string' && name.length > 0 && name !== 'None') : []
}

function names(body: unknown, key: 'name' | 'label'): string[] {
  if (!Array.isArray(body)) return []
  return body
    .map((item) => (item && typeof item === 'object' ? (item as Record<string, unknown>)[key] ?? (item as Record<string, unknown>).name : null))
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
}

export class A1111Adapter implements BackendAdapter {
  private readonly http: A1111Transport
  private readonly poseReader: PoseReader

  constructor(
    readonly config: BackendConfig,
    transport?: A1111Transport,
    poseReader?: PoseReader
  ) {
    this.http = transport ?? httpTransport(config)
    this.poseReader = poseReader ?? runningEngine
  }

  /** The web UI's progress, or why it did not answer. */
  private async probe(): Promise<{ state: ProgressState | null; problem: BackendProblem | null }> {
    const answer = await this.http.get('/sdapi/v1/progress?skip_current_image=true', STATUS_TIMEOUT_MS).catch(() => null)
    if (answer?.status === 200) return { state: ((answer.body as { state?: ProgressState })?.state ?? {}) as ProgressState, problem: null }
    return { state: null, problem: problemOf(answer) ?? { reason: 'http', status: answer?.status } }
  }

  private async progress(): Promise<ProgressState | null> {
    return (await this.probe()).state
  }

  private async staticInfo(): Promise<StaticInfo> {
    // By address as well as id: a backend moved to another server lists that server's samplers at once.
    const key = `${this.config.id}|${this.config.url}`
    const cached = staticInfo.get(key)
    if (cached && Date.now() - cached.at < STATIC_CACHE_MS) return cached

    const get = async (path: string) => {
      try {
        const response = await this.http.get(path, STATUS_TIMEOUT_MS)
        return response.status === 200 ? response.body : null
      } catch {
        return null
      }
    }
    const [samplers, schedulers, upscalers, latentModes, interrogators, scripts] = await Promise.all([
      get('/sdapi/v1/samplers'),
      get('/sdapi/v1/schedulers'),
      get('/sdapi/v1/upscalers'),
      get('/sdapi/v1/latent-upscale-modes'),
      get('/tagger/v1/interrogators'),
      get('/sdapi/v1/scripts'),
    ])
    const controlnetScript = controlnetScriptIn(scripts)
    const controlnets = controlnetScript ? controlnetModels(await get('/controlnet/model_list')) : []
    const models = Array.isArray((interrogators as { models?: unknown })?.models)
      ? ((interrogators as { models: unknown[] }).models.filter((m) => typeof m === 'string') as string[])
      : []
    const info: StaticInfo = {
      at: Date.now(),
      samplers: names(samplers, 'name'),
      // The web UI matches a scheduler by its label ("Karras") as well as its id.
      schedulers: names(schedulers, 'label'),
      // Pixel upscalers, then the latent ones.
      upscalers: [...localUpscalers(upscalers), ...names(latentModes, 'name')],
      taggerModel: chooseTaggerModel(models, process.env.A1111_TAGGER_MODEL?.trim()),
      controlnetScript,
      controlnets,
    }
    // Only a complete answer is cached; a web UI still starting up is asked again.
    if (samplers !== null) staticInfo.set(key, info)
    return info
  }

  /**
   * The ControlNets the web UI lists now, for Settings to choose from; null
   * when it does not answer or has no ControlNet extension.
   */
  async controlnets(): Promise<string[] | null> {
    try {
      const scripts = await this.http.get('/sdapi/v1/scripts', STATUS_TIMEOUT_MS)
      if (scripts.status !== 200 || !controlnetScriptIn(scripts.body)) return null
      const list = await this.http.get('/controlnet/model_list', STATUS_TIMEOUT_MS)
      return list.status === 200 ? controlnetModels(list.body) : null
    } catch {
      return null
    }
  }

  /** The control picture kinds it can follow here: those with a ControlNet set that the web UI lists. */
  private controlKinds(info: StaticInfo): ControlKind[] {
    if (!info.controlnetScript) return []
    return CONTROL_KINDS.filter((kind) => {
      const file = this.config.controlnets?.[kind]?.trim()
      return !!file && info.controlnets.includes(file)
    })
  }

  /** Whether the Pose ControlNet set for this backend is one the web UI lists. */
  private poseNetListed(info: StaticInfo): boolean {
    const net = this.config.controlnet?.trim()
    return !!info.controlnetScript && !!net && info.controlnets.includes(net)
  }

  async status(): Promise<BackendStatus> {
    const [{ state: progress, problem }, options, info] = await Promise.all([
      this.probe(),
      this.http.get('/sdapi/v1/options', STATUS_TIMEOUT_MS).catch(() => null),
      this.staticInfo(),
    ])
    const checkpoint = (options?.body as { sd_model_checkpoint?: unknown } | null)?.sd_model_checkpoint
    const alive = progress !== null
    const engine = this.poseReader() !== null
    const kinds = alive ? this.controlKinds(info) : []
    return {
      id: this.config.id,
      kind: this.config.kind,
      profile: this.config.profile,
      alive,
      busy: (progress?.job_count ?? 0) > 0 || inflightRuns.has(this.config.id),
      // The file's name only: A1111 names it by its path under its models
      // folder ("sdxl\anime\x.safetensors [hash]"), and folder names stay here.
      model: typeof checkpoint === 'string' ? (checkpoint.split(/[\\/]/).pop() ?? checkpoint) : null,
      capabilities: {
        img2img: true,
        inpaint: true,
        pose: alive && engine && this.poseNetListed(info),
        control: kinds,
        lora: true,
        tag: info.taggerModel !== null,
        presets: false,
        preciseCancel: false,
        hires: true,
        // Its extras upscale the source, then img2img redraws it.
        upscale: true,
      },
      hints: a1111Hints(alive, { extension: info.controlnetScript !== null, engine, pose: this.poseNetListed(info), kinds: kinds.length }),
      samplers: info.samplers.length ? [DEFAULT, ...info.samplers] : [],
      schedulers: info.schedulers.length ? [DEFAULT, ...info.schedulers] : [],
      // Lanczos is built into the web UI; a list it did not give still has that.
      upscalers: info.upscalers.length ? info.upscalers : [LANCZOS],
      ...(problem ? { problem } : {}),
    }
  }

  async presets(): Promise<{ default: string | null; presets: Preset[] }> {
    return { default: null, presets: [] }
  }

  async start(request: GenerateRequest): Promise<Outcome<AsyncIterable<BackendEvent>>> {
    if (request.pose_image_base64 && !request.pose_is_skeleton) {
      return { ok: false, status: 400, error: 'This backend follows a drawn skeleton only (pose_is_skeleton, from /pose)' }
    }
    if (request.ip_adapter_image_base64) return { ok: false, status: 400, error: 'A reference picture is not available on this backend' }
    if (inflightRuns.has(this.config.id)) {
      return { ok: false, status: 409, error: 'This backend is already generating for Latentry' }
    }

    const before = await this.progress()
    if (before === null) return { ok: false, status: 502, error: 'Could not reach the backend' }
    // The web UI queues a second request behind the first, where its progress
    // would belong to someone else's run. Say it is busy instead.
    if ((before.job_count ?? 0) > 0) {
      return { ok: false, status: 409, error: 'Another client is generating on this backend' }
    }

    const payload = await toA1111Payload(request, getProfile(this.config.profile).sizeMultiple)
    if (!payload) return { ok: false, status: 400, error: 'Could not read the source image' }
    const controls = await this.controlUnits(request, payload)
    if ('error' in controls) return { ok: false, status: 400, error: controls.error }
    if (controls.scripts) payload.body.alwayson_scripts = controls.scripts

    const inflight: Inflight = { runId: null, cancelRequested: false }
    inflightRuns.set(this.config.id, inflight)
    return { ok: true, value: this.run(payload, request, before.job_timestamp ?? null, inflight) }
  }

  /**
   * The ControlNet units for a run's skeleton and control picture, drawn at
   * the size it samples at; none without either. Refused when the web UI has
   * no ControlNet extension or the ControlNet set for it is not listed.
   */
  private async controlUnits(request: GenerateRequest, payload: A1111Payload): Promise<{ scripts?: Record<string, unknown> } | { error: string }> {
    if (!request.pose_image_base64 && !request.control_image_base64) return {}
    const info = await this.staticInfo()
    if (!info.controlnetScript) return { error: 'This web UI does not list the ControlNet extension (Forge has it built in; on A1111, install sd-webui-controlnet)' }
    const width = payload.body.width as number
    const height = payload.body.height as number
    const units: ControlUnit[] = []
    if (request.pose_image_base64) {
      const net = this.config.controlnet?.trim()
      if (!net) return { error: 'Choose a Pose ControlNet for this backend in Settings' }
      if (!info.controlnets.includes(net)) return { error: `The Pose ControlNet set for this backend is not in the web UI's list: ${net}` }
      const png = await preparedSkeleton(request.pose_image_base64, width, height)
      if (!png) return { error: 'Could not read the skeleton image' }
      units.push({ png, model: net, weight: request.pose_strength ?? 1 })
    }
    if (request.control_image_base64) {
      const kind = request.control_kind
      const net = kind ? this.config.controlnets?.[kind]?.trim() : undefined
      if (!kind || !net) return { error: `Choose a ControlNet for ${kind ?? 'these'} pictures for this backend in Settings` }
      if (!info.controlnets.includes(net)) return { error: `The ControlNet set for ${kind} pictures is not in the web UI's list: ${net}` }
      const png = await letterboxedControl(request.control_image_base64, width, height)
      if (!png) return { error: 'Could not read the control picture' }
      units.push({ png, model: net, weight: request.control_strength ?? 0.5 })
    }
    return { scripts: controlScripts(info.controlnetScript, units) }
  }

  /**
   * The people in a picture and the skeleton to follow, from Latentry's own
   * engine: the picture goes there, not to the web UI. Drawn OpenPose-style,
   * as the SDXL OpenPose ControlNets were trained.
   */
  async pose(request: PoseRequest): Promise<Outcome<unknown>> {
    const engine = this.poseReader()
    if (!engine?.pose) return { ok: false, status: 503, error: 'Start the built-in engine to read poses' }
    return engine.pose({ ...request, style: 'openpose' })
  }

  private release(inflight: Inflight): void {
    if (inflightRuns.get(this.config.id) === inflight) inflightRuns.delete(this.config.id)
  }

  /** An upscale's first call, the extras tab enlarging the source, then the run itself. */
  private async *run(payload: A1111Payload, request: GenerateRequest, timestampBefore: string | null, inflight: Inflight): AsyncGenerator<BackendEvent> {
    if (payload.extras) {
      let upscaled: { status: number; body: unknown }
      try {
        upscaled = await this.http.post('/sdapi/v1/extra-single-image', payload.extras, { timeoutMs: null })
      } catch (error) {
        this.release(inflight)
        yield { type: 'error', message: isAbortError(error) ? 'Timed out waiting for the backend' : 'Could not reach the backend' }
        return
      }
      const image = (upscaled.body as { image?: unknown } | null)?.image
      if (upscaled.status !== 200 || typeof image !== 'string' || !image) {
        this.release(inflight)
        yield { type: 'error', message: errorMessage(upscaled.body, `Backend error: ${upscaled.status}`) }
        return
      }
      if (inflight.cancelRequested) {
        this.release(inflight)
        yield { type: 'cancelled' }
        return
      }
      payload = { path: payload.path, body: { ...payload.body, init_images: [stripDataUrl(image)] } }
      // The extras call is a job of its own; the run's is the one after it.
      timestampBefore = (await this.progress())?.job_timestamp ?? timestampBefore
    }
    yield* this.sample(payload, request, timestampBefore, inflight)
  }

  private async *sample(payload: A1111Payload, request: GenerateRequest, timestampBefore: string | null, inflight: Inflight): AsyncGenerator<BackendEvent> {
    const total = payload.body.n_iter as number
    // A holder rather than a `let`: it is written from the promise callbacks,
    // which TypeScript's narrowing inside the loop below cannot see.
    const outcome: { settled: { status: number; body: unknown } | { error: unknown } | null } = { settled: null }
    const call = this.http
      .post(payload.path, payload.body, { timeoutMs: null })
      .then((response) => {
        outcome.settled = response
      })
      .catch((error) => {
        outcome.settled = { error }
      })

    // Hires fix samples each picture twice, and the web UI counts each pass from
    // one: the bar runs on through both, the second pass after the first's steps.
    // An upscale's img2img is a single pass of its own.
    const hiresPass = request.upscale ? 0 : hiresSteps(request)
    let announced = -1
    let announcedSteps = -1
    let passSteps = -1
    let secondPass = false
    let lastStep = -1
    try {
      while (outcome.settled === null) {
        const state = await this.progress()
        // Ours once the timestamp has moved on from the one before we asked.
        if (state && (state.job_count ?? 0) > 0 && state.job_timestamp && state.job_timestamp !== timestampBefore) {
          inflight.runId = state.job_timestamp
          const index = Math.max(0, Math.min(total - 1, state.job_no ?? 0))
          const sampling = state.sampling_steps || request.num_inference_steps
          const step = state.sampling_step ?? 0
          if (index !== announced) secondPass = false
          // The second pass has begun once the first has drawn and then the
          // count changes from the first pass's, or the step starts over.
          else if (
            hiresPass &&
            !secondPass &&
            lastStep > 0 &&
            ((sampling !== passSteps && passSteps === request.num_inference_steps) || (step > 0 && step < lastStep))
          ) {
            secondPass = true
          }
          passSteps = sampling
          const offset = secondPass ? request.num_inference_steps : 0
          const steps = secondPass ? offset + sampling : sampling + hiresPass
          // The web UI sets the step count only when sampling starts, a moment
          // after the job: until then it still holds the previous run's (20
          // from a txt2img while this img2img does 11). Announced again when
          // it changes, so the bar ends where the run does.
          if (index !== announced || steps !== announcedSteps) {
            announced = index
            announcedSteps = steps
            lastStep = -1
            yield { type: 'start', index, total, steps, runId: state.job_timestamp }
          }
          if (step !== lastStep && step > 0) {
            lastStep = step
            yield { type: 'step', index, step: offset + step }
          }
        }
        if (outcome.settled === null) await Promise.race([call, this.http.sleep(POLL_MS)])
      }

      const result = outcome.settled as { status: number; body: unknown } | { error: unknown }
      if ('error' in result) {
        yield {
          type: 'error',
          message: isAbortError(result.error) ? 'Timed out waiting for the backend' : 'Lost the connection to the backend mid-generation.',
        }
        return
      }
      if (result.status !== 200) {
        yield { type: 'error', message: errorMessage(result.body, `Backend error: ${result.status}`) }
        return
      }

      const body = result.body as { images?: unknown; info?: unknown }
      const images = Array.isArray(body?.images) ? body.images.filter((image): image is string => typeof image === 'string') : []
      // A grid can come first, and the ControlNet extension's detected maps after.
      const pictures = picturesFrom(images, body?.info, total)
      const seeds = seedsFromInfo(body?.info)
      const loras = loraCallsInPrompt(request.prompt)
      for (let index = 0; index < pictures.length; index += 1) {
        yield {
          type: 'image',
          index,
          total,
          seed: seeds[index] ?? (request.seed >= 0 ? request.seed + index : -1),
          imageBase64: stripDataUrl(pictures[index]),
          // A1111 applies the prompt's LoRA calls itself.
          ...(loras.length ? { loras } : {}),
        }
      }
      yield inflight.cancelRequested ? { type: 'cancelled' } : { type: 'done' }
    } finally {
      this.release(inflight)
    }
  }

  async cancel(runId: string | null): Promise<Outcome<{ status: string }>> {
    const inflight = inflightRuns.get(this.config.id)
    if (!inflight) return { ok: true, value: { status: 'idle' } }
    if (runId !== null && inflight.runId !== null && inflight.runId !== runId) {
      return { ok: false, status: 409, error: 'That run has already ended' }
    }

    const state = await this.progress()
    if (state === null) return { ok: false, status: 502, error: 'Could not reach the backend' }
    // Interrupt is global: send it only while the job on the web UI is ours.
    const running = (state.job_count ?? 0) > 0
    const ours = inflight.runId === null || state.job_timestamp === inflight.runId
    inflight.cancelRequested = true
    if (!running || !ours) return { ok: true, value: { status: 'cancelling' } }

    try {
      const response = await this.http.post('/sdapi/v1/interrupt', {}, { timeoutMs: STATUS_TIMEOUT_MS })
      if (response.status !== 200) {
        return { ok: false, status: response.status, error: errorMessage(response.body, `Backend error: ${response.status}`) }
      }
      return { ok: true, value: { status: 'cancelling' } }
    } catch {
      return { ok: false, status: 502, error: 'Could not reach the backend' }
    }
  }

  async tag(imageBase64: string): Promise<Outcome<{ tags: WdTag[] }>> {
    const { taggerModel } = await this.staticInfo()
    if (!taggerModel) return { ok: false, status: 503, error: 'The WD14 tagger extension is not installed on this backend' }
    try {
      const response = await this.http.post(
        '/tagger/v1/interrogate',
        { image: stripDataUrl(imageBase64), model: taggerModel, threshold: 0.35 },
        { timeoutMs: TAG_TIMEOUT_MS }
      )
      if (response.status !== 200) {
        return { ok: false, status: response.status, error: errorMessage(response.body, `Backend error: ${response.status}`) }
      }
      return { ok: true, value: { tags: parseTaggerCaption((response.body as { caption?: unknown })?.caption) } }
    } catch (error) {
      return isAbortError(error)
        ? { ok: false, status: 504, error: 'Timed out waiting for the backend' }
        : { ok: false, status: 502, error: 'Could not reach the backend' }
    }
  }
}
