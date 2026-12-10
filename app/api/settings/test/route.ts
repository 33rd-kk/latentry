import { jsonError, json, readJson } from '@/lib/api'
import { adapterFor } from '@/lib/backends'
import { A1111Adapter } from '@/lib/backends/a1111'
import { ComfyUIAdapter } from '@/lib/backends/comfyui'
import { getBackendConfig } from '@/lib/backends/config'
import { BACKEND_KINDS, type BackendKind } from '@/lib/backends/types'
import { isProfileId } from '@/lib/profiles'
import { editRefusal } from '@/lib/settings/access'
import { MAX_BACKEND_MODEL_LENGTH, normalizeUrl, sameOrigin } from '@/lib/settings/schema'

export const runtime = 'nodejs'

/**
 * Tries a backend before it is saved: { kind, url, token?, id? }. Without a
 * token, the one already configured for `id` is used, but only when `url` is
 * still that backend's server: naming an id must not send its token anywhere
 * else. Limited to clients that may change settings, since it makes this
 * server call an arbitrary URL.
 */
export async function POST(request: Request) {
  if (editRefusal(request.headers)) return jsonError('Not allowed', 403)
  const body = await readJson(request)
  const kind = body?.kind
  const url = normalizeUrl(body?.url)
  if (typeof kind !== 'string' || !(BACKEND_KINDS as readonly string[]).includes(kind) || !url) {
    return jsonError('kind and an http(s) url are required', 400)
  }
  const id = typeof body?.id === 'string' ? body.id : ''
  const saved = getBackendConfig(id)
  const token = typeof body?.token === 'string' && body.token ? body.token : saved && sameOrigin(saved.url, url) ? saved.token : undefined
  const file = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, MAX_BACKEND_MODEL_LENGTH) : undefined)
  const model = file(body?.model)
  const controlnet = file(body?.controlnet)
  const ipAdapter = file(body?.ipAdapter)
  const clipVision = file(body?.clipVision)
  const adapter = adapterFor({
    id: `test-${Date.now()}`,
    kind: kind as BackendKind,
    url,
    profile: isProfileId(body?.profile) ? body.profile : 'generic',
    ...(token ? { token } : {}),
    ...(model ? { model } : {}),
    ...(controlnet ? { controlnet } : {}),
    ...(ipAdapter ? { ipAdapter } : {}),
    ...(clipVision ? { clipVision } : {}),
  })
  const status = await adapter.status()
  // ComfyUI's checkpoints, ControlNets and IP-Adapter files, folders included (or the
  // ControlNets an A1111 web UI's extension lists), to choose from: only this settings
  // page sees them (the route is for clients that may edit settings).
  const comfy = adapter instanceof ComfyUIAdapter && status.alive ? adapter : null
  const webUi = adapter instanceof A1111Adapter && status.alive ? adapter : null
  const [checkpoints, controlnets, swarmui, reference] = comfy
    ? await Promise.all([comfy.checkpoints(), comfy.controlnets(), comfy.sharedBySwarmui(), comfy.referenceFiles()])
    : [null, webUi ? await webUi.controlnets() : null, null, null]
  return json({
    alive: status.alive,
    model: status.model,
    capabilities: status.capabilities,
    hints: status.hints,
    ...(status.problem ? { problem: status.problem } : {}),
    ...(checkpoints ? { checkpoints } : {}),
    ...(controlnets ? { controlnets } : {}),
    ...(reference ? { ipAdapters: reference.ipAdapters, clipVisions: reference.clipVisions } : {}),
    // A SwarmUI shares this ComfyUI under its own address: Settings says what that opens.
    ...(swarmui ? { swarmui: true } : {}),
  })
}
