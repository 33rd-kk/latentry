// What the settings file holds, and checking what the settings page sends.
//
// Every part is optional. A part that is absent falls back to the environment
// (.env.local), so a fresh install configured only by .env keeps working, and
// the settings page can take over one part at a time.
//
// Pure: no file system here (that is ./store.ts), so the verify script can
// exercise every rule.

import { isControlKind, type ControlKind } from '@/lib/control/kinds'
import { BACKEND_KINDS, type BackendKind } from '@/lib/backends/types'
import { isProfileId, PROFILE_IDS, type ProfileChanges, type ProfileId } from '@/lib/profiles'
import { isTagStyle } from '@/lib/tags'

export const SETTINGS_VERSION = 1

export interface StoredBackend {
  id: string
  kind: BackendKind
  url: string
  profile: ProfileId
  /** Kept in the file; never sent to the browser. */
  token?: string
  /** comfyui only: the checkpoint, as ComfyUI lists it (folders included). */
  model?: string
  /** comfyui only: the pose ControlNet, as ComfyUI lists it (folders included). */
  controlnet?: string
  /** comfyui only: for each control picture kind, its ControlNet, as ComfyUI lists it. */
  controlnets?: Partial<Record<ControlKind, string>>
  /** comfyui only: the IP-Adapter file for a reference picture, as ComfyUI lists it. */
  ipAdapter?: string
  /** comfyui only: the CLIP vision file for that IP-Adapter, as ComfyUI lists it. */
  clipVision?: string
  /** comfyui only: a folder of API-format workflows (absolute; read only). */
  workflowsDir?: string
  /** comfyui only: paired devices may see and pick those workflows by name. */
  shareWorkflows?: boolean
}

/** Longest checkpoint name kept for a ComfyUI backend. */
export const MAX_BACKEND_MODEL_LENGTH = 512

/** The fields of a profile the settings page can change (see lib/profiles). */
export type ProfileOverride = ProfileChanges

export const PROFILE_OVERRIDE_FIELDS = ['width', 'height', 'steps', 'cfg', 'negativePrompt', 'qualityTags', 'artistTemplate', 'tagStyle', 'keepTags'] as const

export interface GallerySettings {
  /** Where finished images are saved; null turns saving off. */
  saveDir?: string | null
  /** Folders to browse, read-only. */
  dirs?: string[]
  autoTag?: boolean
  /**
   * Write A1111's "Lora hashes" into saved pictures. Off unless turned on: a
   * hash identifies the LoRA file on this machine, wherever the picture goes.
   */
  loraHashes?: boolean
  /**
   * A display name for a folder, by the folder as written (saveDir, a dirs
   * entry, or a GALLERY_* folder). Shown instead of the folder's own name,
   * here and on paired devices, which otherwise see only "Folder 2".
   */
  labels?: Record<string, string>
  /**
   * Where runs started from a paired device are saved, apart from this
   * machine's; unset (or null), they go to saveDir like any other.
   */
  pairedSaveDir?: string | null
  /**
   * The folders paired devices may see, as written (saveDir, pairedSaveDir,
   * a dirs entry, or a GALLERY_* folder). Absent or empty, they see none:
   * folders are this machine's until shared.
   */
  shared?: string[]
}

export const MAX_FOLDER_LABEL = 40

/** Latentry's own WD14 tagger (lib/tagger/wd14.ts). */
export interface Wd14Settings {
  /** Folder with model.onnx and selected_tags.csv; null turns it off. */
  modelDir?: string | null
  general?: number
  character?: number
}

/** Latentry's own generation engine (lib/engine). */
export interface EngineSettings {
  /** Start the engine with Latentry, once it is installed. Default true. */
  autoStart?: boolean
  /** Where models are kept; default <app>/models. */
  modelsDir?: string | null
  /** The first engine's port; one more per GPU. Default 7861. */
  basePort?: number
  /** Which GPUs (nvidia-smi indexes) get an engine; absent for all. */
  gpus?: number[] | null
  /** The model each engine loads when it starts (the last one loaded). */
  model?: string | null
  /**
   * Offer the LoRA picker on paired devices too, not only to clients that may
   * change settings. Off unless turned on: the list is this computer's LoRA
   * file names.
   */
  shareLoras?: boolean
}

/** Wildcards: `__name__` in a prompt takes a line of `name.txt` in this folder. */
export interface WildcardsSettings {
  dir?: string | null
  /**
   * Let paired devices use the wildcards (and list their names), not only
   * clients that may change settings. Off unless turned on: the files are the
   * user's own, and a wildcard's line ends up in a paired device's prompt.
   */
  share?: boolean
}

/**
 * How Latentry is used: `full` generates and browses; `gallery` only browses,
 * with generation, the engine and model downloads off (see lib/mode.ts).
 */
export const APP_MODES = ['full', 'gallery'] as const
export type AppMode = (typeof APP_MODES)[number]

export function isAppMode(value: unknown): value is AppMode {
  return typeof value === 'string' && (APP_MODES as readonly string[]).includes(value)
}

export interface Settings {
  version: typeof SETTINGS_VERSION
  /** Absent: not chosen yet, which works as `full`. LATENTRY_MODE overrides it. */
  mode?: AppMode
  backends?: StoredBackend[]
  /**
   * What tags pictures: BUILTIN_TAGGER, a backend id, or null for "the
   * built-in one when it has a model, else the first backend that can".
   */
  tagger?: string | null
  wd14?: Wd14Settings
  gallery?: GallerySettings
  profiles?: Partial<Record<ProfileId, ProfileOverride>>
  engine?: EngineSettings
  wildcards?: WildcardsSettings
}

export const EMPTY_SETTINGS: Settings = { version: SETTINGS_VERSION }

export const BACKEND_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/

/** The tagger setting's value for Latentry's own WD14; reserved as a backend id. */
export const BUILTIN_TAGGER = 'builtin'

/** Field path -> message key, for showing next to the field that is wrong. */
export type SettingsErrors = Record<string, string>

function isKind(value: unknown): value is BackendKind {
  return typeof value === 'string' && (BACKEND_KINDS as readonly string[]).includes(value)
}

/** An http(s) URL, normalised; null for anything else. */
export function normalizeUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value.trim())
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null
  } catch {
    return null
  }
}

/**
 * Whether two backend addresses are the same server: scheme, host and port.
 * A token is only ever sent to the server it was set up for, so whoever can
 * point a backend somewhere else cannot take its token along.
 */
export function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin
  } catch {
    return false
  }
}

type Env = Record<string, string | undefined>

const isAbsolute = (value: string) => /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(value)

/**
 * A network share (\\server\share, //server/share) or a \\?\ device path.
 * Allowed only with LATENTRY_ALLOW_UNC=1: checking such a folder makes Windows
 * sign in to that server with this user's account, so whoever may edit the
 * settings could hand that sign-in to a machine of their choosing.
 */
export const isNetworkPath = (value: string) => /^(?:\\\\|\/\/)/.test(value)

export function networkPathsAllowed(env: Env = process.env): boolean {
  return env.LATENTRY_ALLOW_UNC?.trim() === '1'
}

/** The error for a folder field, or null when the folder may be stored. */
function folderError(value: string, env: Env): string | null {
  if (!isAbsolute(value)) return 'settings.errorAbsolute'
  if (isNetworkPath(value) && !networkPathsAllowed(env)) return 'settings.errorNetworkPath'
  return null
}

function numberIn(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : null
}

/**
 * What the settings page sends for one backend. `token` is write-only:
 * a string sets it, "" clears it, and absent (or null) keeps whatever the file
 * already has for that id — as long as the address is still the same server.
 */
export interface BackendInput {
  id: unknown
  kind: unknown
  url: unknown
  profile: unknown
  token?: unknown
  model?: unknown
  controlnet?: unknown
  controlnets?: unknown
  ipAdapter?: unknown
  clipVision?: unknown
  workflowsDir?: unknown
  shareWorkflows?: unknown
}

export interface SettingsInput {
  mode?: unknown
  backends?: BackendInput[] | null
  tagger?: unknown
  wd14?: { modelDir?: unknown; general?: unknown; character?: unknown } | null
  gallery?: { saveDir?: unknown; dirs?: unknown; autoTag?: unknown; loraHashes?: unknown; labels?: unknown; pairedSaveDir?: unknown; shared?: unknown } | null
  profiles?: Record<string, Record<string, unknown>> | null
  engine?: { autoStart?: unknown; modelsDir?: unknown; basePort?: unknown; gpus?: unknown; model?: unknown; shareLoras?: unknown } | null
  wildcards?: { dir?: unknown; share?: unknown } | null
}

/**
 * Checks an edit from the settings page against the current settings and
 * returns what to store, or the errors by field. `null` for a part means "go
 * back to the environment" and removes it from the file. Directory existence
 * is checked separately (./store.ts), since that needs the file system.
 * Network folders need LATENTRY_ALLOW_UNC=1 in `env` (see isNetworkPath).
 */
export function validateSettings(
  input: SettingsInput,
  current: Settings,
  env: Env = process.env
): { ok: true; settings: Settings } | { ok: false; errors: SettingsErrors } {
  const errors: SettingsErrors = {}
  const next: Settings = { version: SETTINGS_VERSION }

  // Mode
  if (input.mode === undefined) {
    if (current.mode) next.mode = current.mode
  } else if (input.mode !== null) {
    if (isAppMode(input.mode)) next.mode = input.mode
    else errors.mode = 'settings.errorList'
  }

  // Backends
  if (input.backends === undefined) {
    if (current.backends) next.backends = current.backends
  } else if (input.backends !== null) {
    if (!Array.isArray(input.backends)) {
      errors.backends = 'settings.errorList'
    } else {
      const seen = new Set<string>()
      const stored: StoredBackend[] = []
      input.backends.forEach((raw, index) => {
        const at = `backends.${index}`
        const id = typeof raw?.id === 'string' ? raw.id.trim().toLowerCase() : ''
        const url = normalizeUrl(raw?.url)
        if (!BACKEND_ID_PATTERN.test(id)) errors[`${at}.id`] = 'settings.errorBackendId'
        else if (id === BUILTIN_TAGGER) errors[`${at}.id`] = 'settings.errorBackendReserved'
        else if (seen.has(id)) errors[`${at}.id`] = 'settings.errorBackendDuplicate'
        if (!isKind(raw?.kind)) errors[`${at}.kind`] = 'settings.errorKind'
        if (!url) errors[`${at}.url`] = 'settings.errorUrl'
        if (!isProfileId(raw?.profile)) errors[`${at}.profile`] = 'settings.errorProfile'
        if (raw?.token !== undefined && raw.token !== null && typeof raw.token !== 'string') {
          errors[`${at}.token`] = 'settings.errorToken'
        }
        const model = typeof raw?.model === 'string' ? raw.model.trim() : ''
        if (
          (raw?.model !== undefined && raw.model !== null && typeof raw.model !== 'string') ||
          model.length > MAX_BACKEND_MODEL_LENGTH ||
          /[\u0000-\u001f\u007f]/.test(model)
        ) {
          errors[`${at}.model`] = 'settings.errorBackendModel'
        }
        const controlnet = typeof raw?.controlnet === 'string' ? raw.controlnet.trim() : ''
        if (
          (raw?.controlnet !== undefined && raw.controlnet !== null && typeof raw.controlnet !== 'string') ||
          controlnet.length > MAX_BACKEND_MODEL_LENGTH ||
          /[\u0000-\u001f\u007f]/.test(controlnet)
        ) {
          errors[`${at}.controlnet`] = 'settings.errorBackendModel'
        }
        const controlnets = controlnetsFrom(raw?.controlnets)
        if (controlnets === null) errors[`${at}.controlnets`] = 'settings.errorBackendModel'
        const ipAdapter = backendFileFrom(raw?.ipAdapter)
        if (ipAdapter === null) errors[`${at}.ipAdapter`] = 'settings.errorBackendModel'
        const clipVision = backendFileFrom(raw?.clipVision)
        if (clipVision === null) errors[`${at}.clipVision`] = 'settings.errorBackendModel'
        const workflowsDir = typeof raw?.workflowsDir === 'string' ? raw.workflowsDir.trim() : ''
        if (raw?.workflowsDir !== undefined && raw.workflowsDir !== null && typeof raw.workflowsDir !== 'string') {
          errors[`${at}.workflowsDir`] = 'settings.errorAbsolute'
        } else if (workflowsDir) {
          const problem = folderError(workflowsDir, env)
          if (problem) errors[`${at}.workflowsDir`] = problem
        }
        if (raw?.shareWorkflows !== undefined && typeof raw.shareWorkflows !== 'boolean') errors[`${at}.shareWorkflows`] = 'settings.errorList'
        seen.add(id)
        if (Object.keys(errors).some((key) => key.startsWith(`${at}.`))) return
        const previous = current.backends?.find((backend) => backend.id === id)
        const typed = typeof raw.token === 'string' ? raw.token.trim() : null
        // A saved token stays with its server: moving the backend to another
        // address needs the token typed again, or removed.
        if (typed === null && previous?.token && !sameOrigin(previous.url, url!)) {
          errors[`${at}.token`] = 'settings.errorTokenMoved'
          return
        }
        const token = typed ?? previous?.token
        // Only ComfyUI is told which checkpoint to load; the others draw with what they have.
        const comfy = raw.kind === 'comfyui'
        // ControlNets are chosen for ComfyUI's built-in graph and for an A1111 web UI's extension.
        const nets = comfy || raw.kind === 'a1111'
        stored.push({
          id,
          kind: raw.kind as BackendKind,
          url: url!,
          profile: raw.profile as ProfileId,
          ...(token ? { token } : {}),
          ...(comfy && model ? { model } : {}),
          ...(nets && controlnet ? { controlnet } : {}),
          ...(nets && controlnets && Object.keys(controlnets).length ? { controlnets } : {}),
          ...(comfy && ipAdapter ? { ipAdapter } : {}),
          ...(comfy && clipVision ? { clipVision } : {}),
          ...(comfy && workflowsDir ? { workflowsDir } : {}),
          // Off unless turned on, and only meaningful with a folder.
          ...(comfy && workflowsDir && raw.shareWorkflows === true ? { shareWorkflows: true } : {}),
        })
      })
      next.backends = stored
    }
  }

  // Tagger
  if (input.tagger === undefined) {
    if (current.tagger !== undefined) next.tagger = current.tagger
  } else if (input.tagger === null || input.tagger === '') {
    next.tagger = null
  } else if (typeof input.tagger === 'string' && BACKEND_ID_PATTERN.test(input.tagger)) {
    next.tagger = input.tagger
  } else {
    errors.tagger = 'settings.errorBackendId'
  }

  // Built-in WD14
  if (input.wd14 === undefined) {
    if (current.wd14) next.wd14 = current.wd14
  } else if (input.wd14 !== null) {
    const wd14: Wd14Settings = {}
    const { modelDir, general, character } = input.wd14
    if (modelDir === null || modelDir === '') wd14.modelDir = null
    else if (typeof modelDir === 'string') {
      const error = folderError(modelDir.trim(), env)
      if (error) errors['wd14.modelDir'] = error
      else wd14.modelDir = modelDir.trim()
    } else if (modelDir !== undefined) errors['wd14.modelDir'] = 'settings.errorAbsolute'
    for (const [field, value] of [['general', general], ['character', character]] as const) {
      if (value === undefined || value === null || value === '') continue
      const number = numberIn(value, 0.01, 1)
      if (number === null) errors[`wd14.${field}`] = 'settings.errorThreshold'
      else wd14[field] = number
    }
    next.wd14 = wd14
  }

  // Gallery
  if (input.gallery === undefined) {
    if (current.gallery) next.gallery = current.gallery
  } else if (input.gallery !== null) {
    const gallery: GallerySettings = {}
    const { saveDir, dirs, autoTag, loraHashes, labels, pairedSaveDir, shared } = input.gallery
    if (saveDir === null || saveDir === '') gallery.saveDir = null
    else if (typeof saveDir === 'string') {
      const error = folderError(saveDir.trim(), env)
      if (error) errors['gallery.saveDir'] = error
      else gallery.saveDir = saveDir.trim()
    } else if (saveDir !== undefined) errors['gallery.saveDir'] = 'settings.errorAbsolute'
    if (dirs !== undefined) {
      if (!Array.isArray(dirs)) errors['gallery.dirs'] = 'settings.errorList'
      else {
        const cleaned = dirs.map((dir) => (typeof dir === 'string' ? dir.trim() : '')).filter(Boolean)
        cleaned.forEach((dir, index) => {
          const error = folderError(dir, env)
          if (error) errors[`gallery.dirs.${index}`] = error
        })
        gallery.dirs = cleaned
      }
    }
    if (pairedSaveDir === null || pairedSaveDir === '') gallery.pairedSaveDir = null
    else if (typeof pairedSaveDir === 'string') {
      const error = folderError(pairedSaveDir.trim(), env)
      if (error) errors['gallery.pairedSaveDir'] = error
      else gallery.pairedSaveDir = pairedSaveDir.trim()
    } else if (pairedSaveDir !== undefined) errors['gallery.pairedSaveDir'] = 'settings.errorAbsolute'
    if (shared !== undefined && shared !== null) {
      if (!Array.isArray(shared)) errors['gallery.shared'] = 'settings.errorList'
      else {
        const folders = [...new Set(shared.map((folder) => (typeof folder === 'string' ? folder.trim() : '')).filter(Boolean))]
        if (folders.length) gallery.shared = folders
      }
    }
    if (autoTag !== undefined) gallery.autoTag = autoTag === true
    if (loraHashes !== undefined) gallery.loraHashes = loraHashes === true
    if (labels !== undefined && labels !== null) {
      if (typeof labels !== 'object' || Array.isArray(labels)) errors['gallery.labels'] = 'settings.errorList'
      else {
        const kept: Record<string, string> = {}
        for (const [folder, raw] of Object.entries(labels as Record<string, unknown>)) {
          if (typeof raw !== 'string' || !folder.trim()) continue
          const name = raw.trim()
          if (!name) continue
          if (name.length > MAX_FOLDER_LABEL) errors[`gallery.labels.${folder.trim()}`] = 'settings.errorFolderLabel'
          else kept[folder.trim()] = name
        }
        if (Object.keys(kept).length) gallery.labels = kept
      }
    }
    next.gallery = gallery
  }

  // Profiles
  if (input.profiles === undefined) {
    if (current.profiles) next.profiles = current.profiles
  } else if (input.profiles !== null) {
    const profiles: Partial<Record<ProfileId, ProfileOverride>> = {}
    for (const [id, raw] of Object.entries(input.profiles)) {
      if (!isProfileId(id) || !raw || typeof raw !== 'object') continue
      const override: ProfileOverride = {}
      const at = `profiles.${id}`
      for (const field of ['width', 'height'] as const) {
        if (raw[field] === undefined || raw[field] === null) continue
        const value = numberIn(raw[field], 256, 4096)
        if (value === null || value % 8 !== 0) errors[`${at}.${field}`] = 'settings.errorSize'
        else override[field] = value
      }
      if (raw.steps !== undefined && raw.steps !== null) {
        const value = numberIn(raw.steps, 1, 200)
        if (value === null || !Number.isInteger(value)) errors[`${at}.steps`] = 'settings.errorSteps'
        else override.steps = value
      }
      if (raw.cfg !== undefined && raw.cfg !== null) {
        const value = numberIn(raw.cfg, 0, 30)
        if (value === null) errors[`${at}.cfg`] = 'settings.errorCfg'
        else override.cfg = value
      }
      for (const field of ['negativePrompt', 'qualityTags', 'keepTags'] as const) {
        if (raw[field] === undefined || raw[field] === null) continue
        if (typeof raw[field] !== 'string' || (raw[field] as string).length > 2000) errors[`${at}.${field}`] = 'settings.errorText'
        else override[field] = raw[field] as string
      }
      if (raw.artistTemplate !== undefined) {
        if (raw.artistTemplate === null || raw.artistTemplate === '') override.artistTemplate = null
        else if (typeof raw.artistTemplate === 'string' && raw.artistTemplate.includes('{artist}') && raw.artistTemplate.length <= 100) {
          override.artistTemplate = raw.artistTemplate
        } else errors[`${at}.artistTemplate`] = 'settings.errorArtistTemplate'
      }
      if (raw.tagStyle !== undefined && raw.tagStyle !== null) {
        if (isTagStyle(raw.tagStyle)) override.tagStyle = raw.tagStyle
        else errors[`${at}.tagStyle`] = 'settings.errorTagStyle'
      }
      if (Object.keys(override).length) profiles[id] = override
    }
    next.profiles = profiles
  }

  // Engine
  if (input.engine === undefined) {
    if (current.engine) next.engine = current.engine
  } else if (input.engine !== null) {
    // Field by field: the Setup page saves one switch or folder at a time, and
    // the rest (the model to load, say) must survive it.
    const engine: EngineSettings = { ...current.engine }
    const { autoStart, modelsDir, basePort, gpus, model, shareLoras } = input.engine
    if (autoStart !== undefined) engine.autoStart = autoStart !== false
    if (shareLoras !== undefined) engine.shareLoras = shareLoras === true
    if (modelsDir === null || modelsDir === '') engine.modelsDir = null
    else if (typeof modelsDir === 'string') {
      const error = folderError(modelsDir.trim(), env)
      if (error) errors['engine.modelsDir'] = error
      else engine.modelsDir = modelsDir.trim()
    } else if (modelsDir !== undefined) errors['engine.modelsDir'] = 'settings.errorAbsolute'
    if (basePort !== undefined && basePort !== null && basePort !== '') {
      const port = numberIn(basePort, 1024, 65000)
      if (port === null || !Number.isInteger(port)) errors['engine.basePort'] = 'settings.errorPort'
      else engine.basePort = port
    }
    if (gpus === null) engine.gpus = null
    else if (gpus !== undefined) {
      if (Array.isArray(gpus) && gpus.every((gpu) => Number.isInteger(gpu) && gpu >= 0 && gpu < 64)) engine.gpus = [...new Set(gpus as number[])]
      else errors['engine.gpus'] = 'settings.errorList'
    }
    if (model === null || model === '') engine.model = null
    else if (typeof model === 'string' && model.length <= 200 && !/[\\/]|\.\./.test(model)) engine.model = model
    else if (model !== undefined) errors['engine.model'] = 'settings.errorText'
    next.engine = engine
  }

  // Wildcards
  if (input.wildcards === undefined) {
    if (current.wildcards) next.wildcards = current.wildcards
  } else if (input.wildcards !== null) {
    const wildcards: WildcardsSettings = {}
    const { dir, share } = input.wildcards
    if (dir === null || dir === '') wildcards.dir = null
    else if (typeof dir === 'string') {
      const error = folderError(dir.trim(), env)
      if (error) errors['wildcards.dir'] = error
      else wildcards.dir = dir.trim()
    } else if (dir !== undefined) errors['wildcards.dir'] = 'settings.errorAbsolute'
    if (share !== undefined) wildcards.share = share === true
    next.wildcards = wildcards
  }

  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, settings: next }
}

/** The settings as stored, minus anything a browser must not see. */
export function redactSettings(settings: Settings): Omit<Settings, 'backends'> & {
  backends?: (Omit<StoredBackend, 'token'> & { hasToken: boolean })[]
} {
  const { backends, ...rest } = settings
  return {
    ...rest,
    ...(backends ? { backends: backends.map(({ token, ...backend }) => ({ ...backend, hasToken: Boolean(token) })) } : {}),
  }
}

/** A settings file as read from disk, with anything malformed dropped rather than trusted. */
export function parseStoredSettings(raw: unknown, env: Env = process.env): Settings {
  if (!raw || typeof raw !== 'object') return EMPTY_SETTINGS
  const checked = validateSettings(raw as SettingsInput, EMPTY_SETTINGS, env)
  if (checked.ok) return checked.settings
  // A hand-edited file with one bad field: keep the parts that are fine.
  const parts: SettingsInput = {}
  const record = raw as Record<string, unknown>
  for (const part of ['mode', 'backends', 'tagger', 'wd14', 'gallery', 'profiles', 'engine', 'wildcards'] as const) {
    if (record[part] === undefined) continue
    const one = validateSettings({ [part]: record[part] } as SettingsInput, EMPTY_SETTINGS, env)
    if (one.ok) Object.assign(parts, { [part]: record[part] })
    else console.warn(`[settings] ignoring "${part}" in the settings file:`, one.errors)
  }
  const salvaged = validateSettings(parts, EMPTY_SETTINGS, env)
  return salvaged.ok ? salvaged.settings : EMPTY_SETTINGS
}

export { PROFILE_IDS }

/**
 * One model file a backend lists, from the settings body: trimmed, "" when
 * absent or empty, null when it is not a string or not a fit file name (too
 * long, control characters).
 */
export function backendFileFrom(value: unknown): string | null {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') return null
  const name = value.trim()
  return name.length > MAX_BACKEND_MODEL_LENGTH || /[\u0000-\u001f\u007f]/.test(name) ? null : name
}

/**
 * A backend's ControlNet for each control picture kind, from the settings
 * body: known kinds only, each a file name as the backend lists it (trimmed,
 * no control characters, not too long), empty ones left out. Null when the
 * value is not an object of such names.
 */
export function controlnetsFrom(value: unknown): Partial<Record<ControlKind, string>> | null {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) return null
  const out: Partial<Record<ControlKind, string>> = {}
  for (const [kind, file] of Object.entries(value as Record<string, unknown>)) {
    if (!isControlKind(kind)) return null
    if (file === null || file === undefined || file === '') continue
    if (typeof file !== 'string') return null
    const name = file.trim()
    if (name.length > MAX_BACKEND_MODEL_LENGTH || /[\u0000-\u001f\u007f]/.test(name)) return null
    if (name) out[kind] = name
  }
  return out
}

