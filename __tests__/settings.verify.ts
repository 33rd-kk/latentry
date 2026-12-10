/**
 * The settings file (lib/settings): what an edit may contain, how the file
 * and .env.local combine, who may change settings, profile overrides, and the
 * folder checks.
 *
 * Run with: npm test -- settings
 */
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { check, done, eq } from './assert'
import { getBackends, hasEnvToken, taggerPreference } from '../lib/backends/config'
import { autoTagEnabled, loraHashesEnabled, parseGalleryDirs } from '../lib/gallery/dirs'
import { folderNamesKey } from '../lib/gallery/folder-names'
import { getProfile, setProfileOverrides } from '../lib/profiles'
import { editMode, editRefusal } from '../lib/settings/access'
import { backendFileFrom, controlnetsFrom, EMPTY_SETTINGS, parseStoredSettings, redactSettings, validateSettings, type Settings } from '../lib/settings/schema'
import { checkDir, getSettings, NewerSettingsError, saveSettings } from '../lib/settings/store'

const ABS = process.platform === 'win32' ? 'C:\\pictures' : '/pictures'

async function main() {
  // ── Validating an edit ──
  const ok = validateSettings(
    {
      backends: [
        { id: ' Anima ', kind: 'diffusers', url: 'http://localhost:7865', profile: 'anima', token: 'secret' },
        { id: 'sdxl', kind: 'a1111', url: 'http://192.168.1.5:7860', profile: 'illustrious' },
        { id: 'cpp', kind: 'sdcpp', url: 'http://127.0.0.1:1234', profile: 'generic' },
      ],
      tagger: 'anima',
      gallery: { saveDir: ABS, dirs: [ABS + '2', '  '], autoTag: true, loraHashes: 'yes' },
      profiles: { sdxl: { width: 1152, height: 896, steps: 30, cfg: 6, qualityTags: 'best', artistTemplate: '-'.replace('-', ''), tagStyle: 'space', keepTags: '' }, nope: { width: 1 } },
    },
    EMPTY_SETTINGS
  )
  check(ok.ok, 'a sound edit passes')
  if (ok.ok) {
    eq(ok.settings.backends?.map((backend) => [backend.id, backend.token ?? null]), [['anima', 'secret'], ['sdxl', null], ['cpp', null]], 'ids are lowercased; tokens kept when given; sdcpp is a kind')
    eq(ok.settings.gallery, { saveDir: ABS, dirs: [ABS + '2'], autoTag: true, loraHashes: false }, 'empty folder rows are dropped; only true turns LoRA hashes on')
    eq(ok.settings.profiles, { sdxl: { width: 1152, height: 896, steps: 30, cfg: 6, qualityTags: 'best', keepTags: '', artistTemplate: null, tagStyle: 'space' } }, 'unknown profiles are ignored; "" hides the artist field; tag spelling kept')
  }

  const bad = validateSettings(
    {
      backends: [
        { id: 'Bad Id', kind: 'comfy', url: 'file:///etc', profile: 'flux' },
        { id: 'a', kind: 'a1111', url: 'http://x', profile: 'sdxl' },
        { id: 'a', kind: 'a1111', url: 'http://y', profile: 'sdxl' },
      ],
      gallery: { saveDir: 'relative/path', dirs: ['also/relative'] },
      profiles: { anima: { width: 1001, steps: 0.5, cfg: 99, artistTemplate: 'no placeholder', tagStyle: 'dashes' } },
    },
    EMPTY_SETTINGS
  )
  check(!bad.ok, 'a bad edit fails')
  if (!bad.ok) {
    eq(
      Object.keys(bad.errors).sort(),
      [
        'backends.0.id',
        'backends.0.kind',
        'backends.0.profile',
        'backends.0.url',
        'backends.2.id',
        'gallery.dirs.0',
        'gallery.saveDir',
        'profiles.anima.artistTemplate',
        'profiles.anima.cfg',
        'profiles.anima.steps',
        'profiles.anima.tagStyle',
        'profiles.anima.width',
      ],
      'every bad field is named'
    )
  }

  // Tokens are write-only: absent keeps, "" clears, a value replaces.
  const current: Settings = { version: 1, backends: [{ id: 'a', kind: 'a1111', url: 'http://x/', profile: 'sdxl', token: 'old' }] }
  const keep = validateSettings({ backends: [{ id: 'a', kind: 'a1111', url: 'http://x', profile: 'sdxl' }] }, current)
  const clear = validateSettings({ backends: [{ id: 'a', kind: 'a1111', url: 'http://x', profile: 'sdxl', token: '' }] }, current)
  const replace = validateSettings({ backends: [{ id: 'a', kind: 'a1111', url: 'http://x', profile: 'sdxl', token: 'new' }] }, current)
  eq(
    [keep, clear, replace].map((result) => (result.ok ? result.settings.backends?.[0].token ?? null : 'error')),
    ['old', null, 'new'],
    'token: keep / clear / replace'
  )
  // A saved token stays with its server: a new address needs it typed again.
  const moved = (url: string, token?: string) =>
    validateSettings({ backends: [{ id: 'a', kind: 'a1111', url, profile: 'sdxl', ...(token === undefined ? {} : { token }) }] }, current)
  const movedAway = moved('http://evil.example/')
  check(!movedAway.ok && movedAway.errors['backends.0.token'] === 'settings.errorTokenMoved', 'a new host without the token is refused')
  check(!moved('http://x:8080/').ok && !moved('https://x/').ok, 'so is a new port or scheme')
  check(moved('http://x/sdapi').ok && (moved('http://x/sdapi') as { ok: true; settings: Settings }).settings.backends?.[0].token === 'old', 'a new path on the same server keeps it')
  eq([moved('http://evil.example/', ''), moved('http://evil.example/', 'typed')].map((result) => (result.ok ? result.settings.backends?.[0].token ?? null : 'error')), [null, 'typed'], 'moving works with the token removed or typed again')
  // Parts not sent are kept; null hands them back to .env.local.
  const partial = validateSettings({ tagger: null }, { ...current, gallery: { saveDir: ABS } })
  check(partial.ok && partial.settings.backends?.length === 1 && partial.settings.gallery?.saveDir === ABS && partial.settings.tagger === null, 'parts not sent are kept')
  const reset = validateSettings({ backends: null }, current)
  check(reset.ok && reset.settings.backends === undefined, 'null removes a part')

  // Display names for folders: trimmed, empty ones dropped, at most 40 characters.
  const labelled = validateSettings({ gallery: { saveDir: ABS, labels: { [ABS]: '  Mine ', [ABS + '2']: '  ', [ABS + '3']: 5 } } }, EMPTY_SETTINGS, {})
  eq(labelled.ok ? labelled.settings.gallery?.labels : 'error', { [ABS]: 'Mine' }, 'display names are trimmed; blank and non-text ones dropped')
  const tooLong = validateSettings({ gallery: { labels: { [ABS]: 'x'.repeat(41) } } }, EMPTY_SETTINGS, {})
  check(!tooLong.ok && tooLong.errors[`gallery.labels.${ABS}`] === 'settings.errorFolderLabel', 'a display name over 40 characters is refused')
  const sharing = validateSettings({ gallery: { saveDir: ABS, pairedSaveDir: ` ${ABS}2 `, shared: [` ${ABS} `, ABS, '', 5, `${ABS}2`] } }, EMPTY_SETTINGS, {})
  eq(
    sharing.ok ? [sharing.settings.gallery?.pairedSaveDir, sharing.settings.gallery?.shared] : 'error',
    [`${ABS}2`, [ABS, `${ABS}2`]],
    "paired devices' save folder is stored trimmed, and the shared folders trimmed, once each"
  )
  const notShared = validateSettings({ gallery: { saveDir: ABS, pairedSaveDir: '', shared: [] } }, EMPTY_SETTINGS, {})
  eq(notShared.ok ? [notShared.settings.gallery?.pairedSaveDir, notShared.settings.gallery?.shared] : 'error', [null, undefined], 'an empty one is none, and so is an empty list')
  const relative = validateSettings({ gallery: { pairedSaveDir: 'phones', shared: 'all' } }, EMPTY_SETTINGS, {})
  check(!relative.ok && relative.errors['gallery.pairedSaveDir'] === 'settings.errorAbsolute' && relative.errors['gallery.shared'] === 'settings.errorList', 'a relative folder and a shared list that is not one are refused')

  // Network folders only with LATENTRY_ALLOW_UNC=1: checking one signs in to that server.
  const shares = ['\\\\nas\\pictures', '//nas/pictures', '\\\\?\\UNC\\nas\\pictures', '\\\\?\\C:\\pictures']
  for (const share of shares) {
    const refused = validateSettings({ gallery: { saveDir: share, dirs: [share] }, wd14: { modelDir: share }, engine: { modelsDir: share } }, EMPTY_SETTINGS, {})
    eq(
      refused.ok ? 'ok' : [refused.errors['gallery.saveDir'], refused.errors['gallery.dirs.0'], refused.errors['wd14.modelDir'], refused.errors['engine.modelsDir']],
      Array(4).fill('settings.errorNetworkPath'),
      `a network folder is refused in every folder field: ${share}`
    )
  }
  const allowed = validateSettings({ gallery: { saveDir: shares[0], dirs: [shares[1]] } }, EMPTY_SETTINGS, { LATENTRY_ALLOW_UNC: '1' })
  check(allowed.ok && allowed.settings.gallery?.saveDir === shares[0], 'LATENTRY_ALLOW_UNC=1 allows network folders')
  check(validateSettings({ gallery: { saveDir: ABS } }, EMPTY_SETTINGS, {}).ok, 'a local folder needs nothing')
  eq(parseStoredSettings({ version: 1, gallery: { saveDir: shares[0] } }, {}).gallery, undefined, 'a network folder in the file is ignored without the switch')

  eq(redactSettings(current).backends,[{ id: 'a', kind: 'a1111', url: 'http://x/', profile: 'sdxl', hasToken: true }], 'tokens never leave redacted settings')

  // A hand-edited file with one bad part keeps the rest.
  const salvaged = parseStoredSettings({ version: 1, backends: [{ id: 'BAD ID' }], gallery: { saveDir: ABS } })
  check(salvaged.backends === undefined && salvaged.gallery?.saveDir === ABS, 'a broken part of the file is dropped, the rest kept')
  eq(parseStoredSettings('nonsense'), EMPTY_SETTINGS, 'a broken file is empty settings')

  // ── File over environment ──
  const env = { GEN_BACKENDS: 'envone|diffusers|http://localhost:1|generic', GEN_TOKEN_A: 'from-env', TAGGER_BACKEND: 'envone', GALLERY_SAVE_DIR: ABS + '-env', GALLERY_DIRS: ABS + '-x', GALLERY_AUTO_TAG: '1' }
  eq(getBackends(env, EMPTY_SETTINGS).map((backend) => backend.id), ['envone'], 'no settings: the environment')
  const fromFile = getBackends(env, { version: 1, backends: [{ id: 'a', kind: 'a1111', url: 'http://x/', profile: 'sdxl' }] })
  eq(fromFile.map((backend) => [backend.id, backend.token ?? null]), [['a', null]], 'saved backends replace GEN_BACKENDS; GEN_TOKEN_<ID> without an address there is not sent')
  const envBound = { GEN_BACKENDS: 'a|a1111|http://x:7860|sdxl', GEN_TOKEN_A: 'from-env' }
  const saved = (url: string) => getBackends(envBound, { version: 1, backends: [{ id: 'a', kind: 'a1111', url, profile: 'sdxl' }] })[0].token ?? null
  eq([saved('http://x:7860/'), saved('http://x:7860/sdapi'), saved('http://evil.example:7860/'), saved('http://x:7861/')], ['from-env', 'from-env', null, null], 'GEN_TOKEN_<ID> only goes to the address GEN_BACKENDS gives that id')
  check(hasEnvToken('a', 'http://x:7860/', envBound) && !hasEnvToken('a', 'http://evil.example/', envBound), 'the settings page says so too')
  eq(getBackends(env, current)[0].token, 'old', 'a saved token wins over the environment')
  eq([taggerPreference(env, EMPTY_SETTINGS), taggerPreference(env, { version: 1, tagger: null })], ['envone', null], 'tagger: setting over TAGGER_BACKEND')
  const dirs = parseGalleryDirs(env, { version: 1, gallery: { saveDir: null } })
  eq(dirs.map((dir) => dir.writable), [false], 'saveDir null turns saving off while GALLERY_DIRS still applies')
  eq(parseGalleryDirs(env, { version: 1, gallery: { dirs: [] } }).map((dir) => dir.writable), [true], 'dirs [] clears the read-only folders')
  eq([loraHashesEnabled(EMPTY_SETTINGS), loraHashesEnabled({ version: 1, gallery: { loraHashes: true } })], [false, true], 'LoRA hashes: off unless the setting turns them on')
  eq([autoTagEnabled(env, EMPTY_SETTINGS), autoTagEnabled(env, { version: 1, gallery: { autoTag: false } })], [true, false], 'auto-tag: setting over GALLERY_AUTO_TAG')

  // ── Profiles ──
  setProfileOverrides({ illustrious: { width: 896, artistTemplate: null, negativePrompt: 'custom' } })
  const illustrious = getProfile('illustrious')
  eq([illustrious.defaults.width, illustrious.defaults.height, illustrious.artistTemplate, illustrious.defaults.negativePrompt], [896, 1216, null, 'custom'], 'an override replaces only what it names')
  setProfileOverrides(null)
  eq(getProfile('illustrious').defaults.width, 832, 'cleared overrides restore the built-in values')

  // ── Who may edit ──
  const headers = (host: string, forwarded?: string) => new Headers({ host, ...(forwarded ? { 'x-forwarded-for': forwarded } : {}) })
  eq(editMode({}), 'local', 'the default is local only')
  eq(editRefusal(headers('localhost:3000', '127.0.0.1'), {}), null, 'localhost may edit')
  eq(editRefusal(headers('127.0.0.1:3000', '::1'), {}), null, 'loopback by IP may edit')
  eq(editRefusal(headers('192.168.1.20:3000', '192.168.1.30'), {}), 'notLocal', 'a phone on the LAN may not')
  eq(editRefusal(headers('localhost:3000', '192.168.1.30'), {}), 'notLocal', 'a LAN client behind a localhost Host may not')
  eq(editRefusal(headers('192.168.1.20:3000', '192.168.1.30'), { SETTINGS_EDIT: 'lan' }), null, 'SETTINGS_EDIT=lan opens it to the network')
  eq(editRefusal(headers('localhost:3000', '127.0.0.1'), { SETTINGS_EDIT: 'off' }), 'off', 'SETTINGS_EDIT=off closes it everywhere')
  // No stamping here (no server): a production server in that state trusts no one as local.
  eq(editRefusal(headers('localhost:3000', '127.0.0.1'), { NODE_ENV: 'production' }), 'notLocal', 'a production server that cannot see the real address does not take headers for it')

  // ── Folder checks ──
  const root = await mkdtemp(path.join(tmpdir(), 'latentry-settings-'))
  try {
    const file = path.join(root, 'file.txt')
    await writeFile(file, 'x')
    eq(await checkDir(root, { writable: true }), 'ok', 'a writable folder')
    eq(await checkDir(path.join(root, 'nope')), 'missing', 'a missing folder')
    eq(await checkDir(file), 'notDirectory', 'a file')
    eq(await checkDir(path.join(root, 'new', 'deep'), { writable: true, create: true }), 'created', 'a missing save folder is created')

    // The key for made-up folder names: its own file next to the settings, made once.
    const keyEnv = { LATENTRY_SETTINGS_FILE: path.join(root, 'latentry.settings.json') }
    const first = folderNamesKey(keyEnv)
    const keyFile = path.join(root, 'latentry.folder-names-key')
    check(/^[0-9a-f]{64}\n$/.test(await readFile(keyFile, 'utf8')), 'the key is made the first time, next to the settings file')
    ;(globalThis as { __folderNamesKey?: unknown }).__folderNamesKey = undefined
    check(folderNamesKey(keyEnv).equals(first), 'and read back the same afterwards, so names stay put')
    check(!(await readdir(root)).includes('latentry.pairing-key'), 'it does not need, or make, the pairing key')

    // A settings file from a newer Latentry: read as best it can, never written over.
    const previous = process.env.LATENTRY_SETTINGS_FILE
    const settingsFile = path.join(root, 'newer.settings.json')
    process.env.LATENTRY_SETTINGS_FILE = settingsFile
    try {
      const newer = JSON.stringify({ version: 2, tagger: 'builtin', later: { part: true } })
      await writeFile(settingsFile, newer)
      eq(getSettings().tagger, 'builtin', 'a newer settings file is read for the parts this release knows')
      let refused: unknown = null
      await saveSettings({ ...EMPTY_SETTINGS, tagger: null }).catch((error) => (refused = error))
      check(refused instanceof NewerSettingsError && refused.version === 2, 'saving over it is refused')
      eq(await readFile(settingsFile, 'utf8'), newer, 'and the file is left as it was')
      await writeFile(settingsFile, JSON.stringify({ version: 1, tagger: 'builtin' }))
      await saveSettings({ ...EMPTY_SETTINGS, tagger: null })
      eq(JSON.parse(await readFile(settingsFile, 'utf8')), { version: 1, tagger: null }, 'a file of this version is saved as usual')
    } finally {
      if (previous === undefined) delete process.env.LATENTRY_SETTINGS_FILE
      else process.env.LATENTRY_SETTINGS_FILE = previous
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }

  // ── A ComfyUI backend's ControlNet for each control picture kind ──
  eq(controlnetsFrom({ depth: ' sdxl/union.safetensors ', canny: '', lineart: null }), { depth: 'sdxl/union.safetensors' }, 'control ControlNets: trimmed, empty ones left out')
  eq(controlnetsFrom(undefined), {}, 'none given is none')
  eq([controlnetsFrom({ blur: 'x' }), controlnetsFrom({ depth: 'a\nb' }), controlnetsFrom({ depth: 3 }), controlnetsFrom(['x'])], [null, null, null, null], 'an unknown kind, a control character, a number or a list is refused')
  const withKinds = validateSettings(
    { backends: [{ id: 'comfy', kind: 'comfyui', url: 'http://127.0.0.1:8188', profile: 'sdxl', controlnets: { depth: 'sdxl/union.safetensors' } }, { id: 'web', kind: 'a1111', url: 'http://127.0.0.1:7860', profile: 'sdxl', controlnet: 'openpose', controlnets: { depth: 'x' } }, { id: 'sd', kind: 'diffusers', url: 'http://127.0.0.1:8000', profile: 'sdxl', controlnets: { depth: 'y' } }] },
    EMPTY_SETTINGS
  )
  eq(withKinds.ok ? withKinds.settings.backends?.map((backend) => backend.controlnets ?? null) : withKinds, [{ depth: 'sdxl/union.safetensors' }, { depth: 'x' }, null], 'kept for ComfyUI and A1111 backends only')
  eq(withKinds.ok ? withKinds.settings.backends?.map((backend) => backend.controlnet ?? null) : withKinds, [null, 'openpose', null], 'and the Pose ControlNet for A1111 too')
  const badKinds = validateSettings({ backends: [{ id: 'comfy', kind: 'comfyui', url: 'http://127.0.0.1:8188', profile: 'sdxl', controlnets: { blur: 'x' } }] }, EMPTY_SETTINGS)
  eq(badKinds.ok ? null : Object.keys(badKinds.errors), ['backends.0.controlnets'], 'and an unknown kind is an error on that field')

  // ── A ComfyUI backend's reference picture files ──
  eq([backendFileFrom(' a.safetensors '), backendFileFrom(undefined), backendFileFrom(null), backendFileFrom('')], ['a.safetensors', '', '', ''], 'a file name: trimmed, none given is empty')
  eq([backendFileFrom('a\nb'), backendFileFrom(3), backendFileFrom('x'.repeat(513))], [null, null, null], 'a control character, a number or a too-long name is refused')
  const withReference = validateSettings(
    {
      backends: [
        { id: 'comfy', kind: 'comfyui', url: 'http://127.0.0.1:8188', profile: 'sdxl', ipAdapter: ' ipa.safetensors ', clipVision: 'vit-h.safetensors' },
        { id: 'web', kind: 'a1111', url: 'http://127.0.0.1:7860', profile: 'sdxl', ipAdapter: 'x', clipVision: 'y' },
      ],
    },
    EMPTY_SETTINGS
  )
  eq(
    withReference.ok ? withReference.settings.backends?.map((backend) => [backend.ipAdapter ?? null, backend.clipVision ?? null]) : withReference,
    [['ipa.safetensors', 'vit-h.safetensors'], [null, null]],
    'IP-Adapter and CLIP vision files are kept for a ComfyUI backend only'
  )
  const badReference = validateSettings({ backends: [{ id: 'comfy', kind: 'comfyui', url: 'http://127.0.0.1:8188', profile: 'sdxl', ipAdapter: 3, clipVision: 'a\u0007' }] }, EMPTY_SETTINGS)
  eq(badReference.ok ? null : Object.keys(badReference.errors), ['backends.0.ipAdapter', 'backends.0.clipVision'], 'and a bad one is an error on its field')

  done('settings')
}

void main()
