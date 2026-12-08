/**
 * lib/image-meta: sizes and settings from PNG, JPEG and WebP headers, the
 * EXIF fields that carry settings, and LoRA names from each tool's format.
 *
 * Run with: npm test -- image-meta
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deflateSync } from 'node:zlib'
import sharp from 'sharp'
import { check, done, eq } from './assert'
import {
  decodeTextChunk,
  decodeUserComment,
  encodeChunk,
  encodeTextChunk,
  isNovelAIText,
  isForgeVersion,
  isSdcppParameters,
  parseNovelAI,
  parametersComment,
  parseSdcppParameters,
  sdcppXmpParameters,
  loraCallsInPrompt,
  loraName,
  lorasInPrompt,
  formatA1111Parameters,
  metaFromText,
  modelFileName,
  parseA1111Parameters,
  parseComfyPrompt,
  parseComfyWorkflow,
  parseLatentryRecord,
  readExifText,
  readImageInfo,
  readPngText,
  writePngText,
  MAX_TEXT_BYTES,
  MAX_TOTAL_TEXT_BYTES,
  PARAMETERS_KEY,
  type ImageMeta,
} from '../lib/image-meta'

const INFOTEXT =
  'masterpiece, 1girl, <lora:detail_tweaker:0.6>, smile\nNegative prompt: lowres\nSteps: 28, Sampler: Euler a, CFG scale: 5, Seed: 77, Size: 64x96, Model: noobai, Lora hashes: "detail_tweaker: 1a2b, sub/style.safetensors: 3c4d"'

// stable-diffusion.cpp's `parameters`, as its generation_info_to_image_metadata writes it:
// the WebUI infotext, then ", SDCPP: " and its own record on one line.
const SDCPP_RECORD = {
  schema: 'sdcpp.generation/v1',
  kind: 'image',
  prompt: '桜の下の猫, a cat, SDCPP: {not json}',
  negative_prompt: 'lowres',
  width: 512,
  height: 768,
  clip_skip: -1,
  seed: '4294967295',
  sample_params: { sample_steps: 20, guidance: { txt_cfg: 6.5, distilled_guidance: 3.5 }, sample_method: 'euler_a', scheduler: 'karras' },
  hires: { enabled: true, upscaler: 'Latent', scale: 2, target_width: 1024, target_height: 1536, steps: 10, denoising_strength: 0.45, model_path: '/home/me/models/up.pth' },
  loras: [
    { path: 'styles/ink.safetensors', multiplier: 0.8, is_high_noise: false },
    { path: 'wan/high.safetensors', multiplier: 1, is_high_noise: true },
  ],
  models: { model: 'C:/private/models/sd15/v1-5-pruned.gguf', vae: 'vae.safetensors' },
}
const SDCPP_TEXT =
  '桜の下の猫, a cat, SDCPP: {not json} <lora:ink:0.8>\nNegative prompt: lowres\n' +
  'Steps: 20, Sampler: Euler a, Schedule type: Karras, CFG scale: 6.5, Seed: 4294967295, Size: 512x768, Model: v1-5-pruned, ' +
  'Hires resize: 1024x1536, Hires steps: 10, Denoising strength: 0.45, Hires upscaler: Latent, Version: stable-diffusion.cpp, SDCPP: ' +
  JSON.stringify(SDCPP_RECORD)
const SDCPP_META: ImageMeta = {
  source: 'sdcpp',
  prompt: '桜の下の猫, a cat, SDCPP: {not json}',
  negativePrompt: 'lowres',
  seed: 4294967295,
  width: 512,
  height: 768,
  steps: 20,
  cfg: 6.5,
  sampler: 'euler_a',
  scheduler: 'karras',
  hires: { scale: 2, steps: 10, denoise: 0.45, upscaler: 'Latent' },
  model: 'v1-5-pruned',
  loras: ['ink'],
}

// ── A minimal TIFF/EXIF block, built by hand so every encoding can be tried ──
type Entry = { tag: number; type: number; data: Buffer }

function tiff(little: boolean, ifd0: Entry[], exif: Entry[]): Buffer {
  const u16 = (v: number) => {
    const b = Buffer.alloc(2)
    if (little) b.writeUInt16LE(v)
    else b.writeUInt16BE(v)
    return b
  }
  const u32 = (v: number) => {
    const b = Buffer.alloc(4)
    if (little) b.writeUInt32LE(v)
    else b.writeUInt32BE(v)
    return b
  }
  const ifdSize = (n: number) => 2 + n * 12 + 4
  const withPointer = [...ifd0, { tag: 0x8769, type: 4, data: Buffer.alloc(4) }]
  const ifd0At = 8
  const exifAt = ifd0At + ifdSize(withPointer.length)
  let dataAt = exifAt + ifdSize(exif.length)
  const blobs: Buffer[] = []
  const ifd = (entries: Entry[]) => {
    const parts: Buffer[] = [u16(entries.length)]
    for (const entry of entries) {
      const data = entry.tag === 0x8769 ? u32(exifAt) : entry.data
      const count = entry.type === 3 ? data.length / 2 : entry.type === 4 ? data.length / 4 : data.length
      let value: Buffer
      if (data.length <= 4) value = Buffer.concat([data, Buffer.alloc(4 - data.length)])
      else {
        value = u32(dataAt)
        blobs.push(data)
        dataAt += data.length
      }
      parts.push(u16(entry.tag), u16(entry.type), u32(count), value)
    }
    parts.push(u32(0))
    return Buffer.concat(parts)
  }
  const head = Buffer.concat([Buffer.from(little ? 'II' : 'MM', 'latin1'), u16(42), u32(ifd0At)])
  const first = ifd(withPointer)
  const second = ifd(exif)
  return Buffer.concat([head, first, second, ...blobs])
}

const ascii = (text: string) => Buffer.from(text + '\0', 'utf8')
const comment = (code: string, body: Buffer) => Buffer.concat([Buffer.from(code.padEnd(8, '\0'), 'latin1'), body])
const utf16be = (text: string) => Buffer.from(text, 'utf16le').swap16()

async function main() {
  // ── UserComment encodings ──
  eq(decodeUserComment(comment('UNICODE', utf16be('a cat, 猫'))), 'a cat, 猫', 'UNICODE, big-endian (piexif)')
  eq(decodeUserComment(comment('UNICODE', Buffer.from('a cat, 猫', 'utf16le'))), 'a cat, 猫', 'UNICODE, little-endian')
  eq(decodeUserComment(comment('ASCII', Buffer.from('a cat'))), 'a cat', 'ASCII')
  eq(decodeUserComment(comment('', Buffer.from('a cat'))), 'a cat', 'undefined code: read as UTF-8')
  eq(decodeUserComment(Buffer.from('short')), undefined, 'shorter than its code')
  eq(decodeUserComment(comment('ASCII', Buffer.from('\0\0'))), undefined, 'empty')

  // ── EXIF blocks in both byte orders ──
  for (const little of [true, false]) {
    const block = tiff(
      little,
      [
        { tag: 0x010e, type: 2, data: ascii('a description') },
        { tag: 0x010f, type: 2, data: ascii('Prompt: {"1":{}}') },
      ],
      [{ tag: 0x9286, type: 7, data: comment('UNICODE', utf16be(INFOTEXT)) }]
    )
    const read = readExifText(Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), block]))
    eq([read?.userComment, read?.imageDescription, read?.make], [INFOTEXT, 'a description', 'Prompt: {"1":{}}'], `EXIF fields (${little ? 'II' : 'MM'})`)
  }
  eq(readExifText(Buffer.from('not exif at all')), null, 'not TIFF')
  eq(readExifText(Buffer.from('II*\0\xff\xff\xff\x7f', 'latin1')), { userComment: undefined, imageDescription: undefined, make: undefined, model: undefined }, 'an IFD offset past the end is ignored')

  const root = await mkdtemp(path.join(tmpdir(), 'image-meta-'))
  try {
    const at = (name: string) => path.join(root, name)
    const base = sharp({ create: { width: 64, height: 96, channels: 3, background: '#336699' } })
    const exifBlock = tiff(true, [], [{ tag: 0x9286, type: 7, data: comment('UNICODE', utf16be(INFOTEXT)) }])

    // ── PNG ──
    await writeFile(at('a.png'), writePngText(await base.clone().png().toBuffer(), { [PARAMETERS_KEY]: INFOTEXT }))
    const png = await readImageInfo(at('a.png'))
    eq([png?.format, png?.width, png?.height, png?.text.parameters], ['png', 64, 96, INFOTEXT], 'PNG: size and text')

    // ── JPEG: APP1 put in by hand after SOI ──
    const jpeg = await base.clone().jpeg().toBuffer()
    const app1Body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), exifBlock])
    const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), Buffer.from([(app1Body.length + 2) >> 8, (app1Body.length + 2) & 0xff]), app1Body])
    await writeFile(at('a.jpg'), Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)]))
    const jpg = await readImageInfo(at('a.jpg'))
    eq([jpg?.format, jpg?.width, jpg?.height], ['jpeg', 64, 96], 'JPEG: size from SOF')
    eq(metaFromText(jpg?.text ?? {})?.seed, 77, "JPEG: A1111's infotext from UserComment")

    // ── WebP: lossy, lossless, and extended with an EXIF chunk ──
    await writeFile(at('lossy.webp'), await base.clone().webp().toBuffer())
    await writeFile(at('lossless.webp'), await base.clone().webp({ lossless: true }).toBuffer())
    eq([(await readImageInfo(at('lossy.webp')))?.width, (await readImageInfo(at('lossy.webp')))?.height], [64, 96], 'WebP VP8: size')
    eq([(await readImageInfo(at('lossless.webp')))?.width, (await readImageInfo(at('lossless.webp')))?.height], [64, 96], 'WebP VP8L: size')

    const simple = await base.clone().webp().toBuffer()
    const vp8 = simple.subarray(12)
    const vp8x = Buffer.alloc(18)
    vp8x.write('VP8X', 0, 'latin1')
    vp8x.writeUInt32LE(10, 4)
    vp8x[8] = 0x08 // EXIF present
    vp8x.writeUIntLE(64 - 1, 12, 3)
    vp8x.writeUIntLE(96 - 1, 15, 3)
    const exifChunkHead = Buffer.alloc(8)
    exifChunkHead.write('EXIF', 0, 'latin1')
    exifChunkHead.writeUInt32LE(exifBlock.length, 4)
    const exifChunk = Buffer.concat([exifChunkHead, exifBlock, exifBlock.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)])
    const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), vp8x, vp8, exifChunk])
    const riff = Buffer.alloc(8)
    riff.write('RIFF', 0, 'latin1')
    riff.writeUInt32LE(body.length, 4)
    await writeFile(at('extended.webp'), Buffer.concat([riff, body]))
    const webp = await readImageInfo(at('extended.webp'))
    eq([webp?.format, webp?.width, webp?.height], ['webp', 64, 96], 'WebP VP8X: size')
    eq(metaFromText(webp?.text ?? {})?.loras, ['detail_tweaker', 'style'], "WebP: A1111's infotext from EXIF, LoRAs included")

    // A WebP as sharp writes it with EXIF, for a real container.
    await writeFile(at('sharp.webp'), await base.clone().withExif({ IFD0: { Make: 'Prompt: {"3":{"class_type":"KSampler","inputs":{"seed":5}}}' } }).webp().toBuffer())
    const comfy = await readImageInfo(at('sharp.webp'))
    eq(metaFromText(comfy?.text ?? {})?.seed, 5, "WebP: ComfyUI's graph from EXIF Make")

    // ── stable-diffusion.cpp: the same text in PNG tEXt (UTF-8 bytes), a JPEG comment and WebP XMP ──
    const pngSd = await base.clone().png().toBuffer()
    const tEXt = encodeChunk('tEXt', Buffer.concat([Buffer.from('parameters\0', 'latin1'), Buffer.from(SDCPP_TEXT, 'utf8')]))
    // After the signature (8) and IHDR (25).
    await writeFile(at('sd.png'), Buffer.concat([pngSd.subarray(0, 33), tEXt, pngSd.subarray(33)]))
    eq(metaFromText((await readImageInfo(at('sd.png')))?.text ?? {}), SDCPP_META, 'sd.cpp PNG: its native record, UTF-8 prompt intact, paths cut to file names')

    const comBody = Buffer.concat([Buffer.from('parameters\0', 'latin1'), Buffer.from(SDCPP_TEXT, 'utf8'), Buffer.from([0])])
    const com = Buffer.concat([Buffer.from([0xff, 0xfe, (comBody.length + 2) >> 8, (comBody.length + 2) & 0xff]), comBody])
    const otherCom = Buffer.concat([Buffer.from([0xff, 0xfe, 0, 7]), Buffer.from('hello', 'latin1')])
    await writeFile(at('sd.jpg'), Buffer.concat([jpeg.subarray(0, 2), otherCom, com, jpeg.subarray(2)]))
    const sdJpg = await readImageInfo(at('sd.jpg'))
    eq([sdJpg?.width, sdJpg?.height], [64, 96], 'sd.cpp JPEG: size still read past the comments')
    eq(metaFromText(sdJpg?.text ?? {}), SDCPP_META, 'sd.cpp JPEG: parameters from its comment, another comment skipped')

    const escaped = SDCPP_TEXT.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
    const xmpText = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:sdcpp="https://github.com/leejet/stable-diffusion.cpp/ns/1.0/"><sdcpp:parameters>${escaped}</sdcpp:parameters></rdf:Description></rdf:RDF></x:xmpmeta>`
    const xmpBytes = Buffer.from(xmpText, 'utf8')
    const xmpHead = Buffer.alloc(8)
    xmpHead.write('XMP ', 0, 'latin1')
    xmpHead.writeUInt32LE(xmpBytes.length, 4)
    const xmpChunk = Buffer.concat([xmpHead, xmpBytes, xmpBytes.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)])
    const vp8xXmp = Buffer.from(vp8x)
    vp8xXmp[8] = 0x04 // XMP present
    const sdBody = Buffer.concat([Buffer.from('WEBP', 'latin1'), vp8xXmp, vp8, xmpChunk])
    const sdRiff = Buffer.alloc(8)
    sdRiff.write('RIFF', 0, 'latin1')
    sdRiff.writeUInt32LE(sdBody.length, 4)
    await writeFile(at('sd.webp'), Buffer.concat([sdRiff, sdBody]))
    const sdWebp = await readImageInfo(at('sd.webp'))
    eq([sdWebp?.width, sdWebp?.height], [64, 96], 'sd.cpp WebP: size')
    eq(metaFromText(sdWebp?.text ?? {}), SDCPP_META, 'sd.cpp WebP: parameters from its XMP, unescaped')

    // ── Not pictures, and broken ones ──
    await writeFile(at('text.png'), 'just text')
    eq(await readImageInfo(at('text.png')), null, 'a file that is no picture')
    await writeFile(at('cut.jpg'), jpeg.subarray(0, 40))
    check((await readImageInfo(at('cut.jpg')))?.format === 'jpeg', 'a cut-off JPEG still answers, without throwing')
    await writeFile(at('cut.webp'), Buffer.concat([riff, body]).subarray(0, 30))
    check((await readImageInfo(at('cut.webp')))?.format === 'webp', 'a cut-off WebP still answers, without throwing')
  } finally {
    await rm(root, { recursive: true, force: true })
  }

  // ── LoRA names ──
  eq([loraName('sub\\dir/style.safetensors'), loraName(' detail '), loraName('x.ckpt')], ['style', 'detail', 'x'], 'no folder, no extension')
  eq(lorasInPrompt('a <lora:one:0.5>, <LyCo:two>, <lora:sub/three.safetensors:1>'), ['one', 'two', 'three'], 'lora and lyco calls in a prompt')
  eq(parseA1111Parameters(INFOTEXT).loras, ['detail_tweaker', 'style'], 'A1111: prompt and Lora hashes, each once')
  eq(parseA1111Parameters('just a prompt').loras, undefined, 'none when there are none')
  const graph = {
    '1': { class_type: 'LoraLoader', inputs: { lora_name: 'chars/hero.safetensors' } },
    '2': { class_type: 'Power Lora Loader (rgthree)', inputs: { lora_1: { on: true, lora: 'light.safetensors' }, lora_2: { on: false, lora: 'off.safetensors' } } },
    '3': { class_type: 'KSampler', inputs: { positive: ['4', 0], seed: 1 } },
    '4': { class_type: 'CLIPTextEncode', inputs: { text: 'a hero <lora:prompted:1>' } },
    '5': { class_type: 'LoraLoaderModelOnly', inputs: { lora_name: 'flux/soft.safetensors', strength_model: 0.4 } },
  }
  eq(parseComfyPrompt(JSON.stringify(graph))?.loras, ['prompted', 'hero', 'light', 'soft'], 'ComfyUI: loader nodes (model-only too) and prompt calls; a slot switched off is not')
  eq(
    loraCallsInPrompt('<lora:one:0.5>, <lyco:two>, <lora:three:x>, <lora:four:0.8:0.2>, <lora: :1>'),
    [{ name: 'one', weight: 0.5 }, { name: 'two', weight: 1 }, { name: 'three', weight: 1 }, { name: 'four', weight: 0.8 }],
    'calls with weights: the first number, else 1'
  )
  const base = { schema: 1, backend: 'engine', kind: 'diffusers', profile: 'sdxl', model: null, mode: 'txt2img', prompt: 'x, <lora:style:0.6>', negative_prompt: '', seed: 1, width: 8, height: 8, sampler: 'Euler', scheduler: 'Default', steps: 1, cfg: 5, created: '' } as const
  check(!formatA1111Parameters(base).includes('Lora hashes'), 'no Lora hashes unless given')
  check(!formatA1111Parameters(base, [{ name: 'style', weight: 0.6 }]).includes('Lora hashes'), 'nor for LoRAs without a hash')
  const hashed = formatA1111Parameters(base, [{ name: 'style', weight: 0.6, hash: 'abcdef012345' }, { name: 'b', weight: 1, hash: '0123456789ab' }])
  check(hashed.includes('Lora hashes: "style: abcdef012345, b: 0123456789ab"'), 'Lora hashes as A1111 writes them')
  eq(parseA1111Parameters(hashed).loras, ['style', 'b'], 'and read back as A1111 infotext')

  // Hires fix: A1111's own fields, and its Denoising strength is the second pass's.
  const hiresBase = { ...base, width: 832, height: 1216, hires: { scale: 1.5, steps: 0, denoise: 0.35, upscaler: 'R-ESRGAN 4x+' } }
  const hiresText = formatA1111Parameters(hiresBase)
  check(
    hiresText.includes('Size: 832x1216') && hiresText.includes('Denoising strength: 0.35, Hires upscale: 1.5, Hires upscaler: R-ESRGAN 4x+') && !hiresText.includes('Hires steps'),
    'hires fix written as A1111 does: the first pass\'s size, then its fields; no Hires steps when it is the first pass\'s count'
  )
  const hiresRead = parseA1111Parameters(hiresText)
  eq([hiresRead.width, hiresRead.hires, hiresRead.strength], [832, hiresBase.hires, undefined], 'and read back: the denoising strength is not taken for an img2img source')
  eq(
    parseA1111Parameters('a\nSteps: 20, Sampler: Euler a, Seed: 1, Size: 512x768, Denoising strength: 0.7, Hires upscale: 2, Hires steps: 10, Hires upscaler: Latent').hires,
    { scale: 2, steps: 10, denoise: 0.7, upscaler: 'Latent' },
    "an A1111 picture's own hires fix"
  )
  eq(parseA1111Parameters('a\nSteps: 20, Seed: 1, Denoising strength: 0.6').strength, 0.6, 'without Hires upscale it is still img2img strength')
  const hiresRecord = parseLatentryRecord(JSON.stringify({ ...hiresBase }))
  eq(hiresRecord?.hires, hiresBase.hires, "Latentry's record keeps its hires fix")
  eq(parseLatentryRecord(JSON.stringify({ ...base, hires: { scale: 'x' } }))?.hires, undefined, 'a malformed one is dropped')
  eq(parseLatentryRecord(JSON.stringify({ ...base, control: { kind: 'depth', strength: 0.7 } }))?.control, { kind: 'depth', strength: 0.7 }, "a record's control picture use is read")
  eq(parseLatentryRecord(JSON.stringify({ ...base, control: { kind: '../x', strength: 0.7 } }))?.control, undefined, 'a malformed one is dropped')
  eq(parseLatentryRecord(JSON.stringify({ ...base, ip_adapter: { scale: 0.45 } }))?.ipAdapter, { scale: 0.45 }, "a record's reference (IP-Adapter) scale is read")
  eq(parseLatentryRecord(JSON.stringify({ ...base, ip_adapter: { scale: 'high' } }))?.ipAdapter, undefined, 'a malformed one is dropped')
  const record = (fields: object) => parseLatentryRecord(JSON.stringify({ schema: 1, prompt: 'x, <lora:mine:0.7>', ...fields }))?.loras
  eq(record({ kind: 'diffusers', loras: [{ name: 'applied', weight: 1 }] }), ['applied'], "Latentry's record: the LoRAs the backend applied, not the prompt's")
  eq(record({ kind: 'diffusers', loras: [] }), undefined, "Latentry's record: an empty list is none")
  eq(record({ kind: 'diffusers' }), undefined, "Latentry's record, older: a prompt call alone is not a LoRA used")
  eq(record({ kind: 'a1111' }), ['mine'], "Latentry's record, older, from A1111: it applied the prompt's calls")

  // A record from a newer Latentry: what this one knows is still read.
  const newer = parseLatentryRecord(JSON.stringify({ ...base, schema: 2, seed: 7, future: { anything: true } }))
  eq([newer?.source, newer?.prompt, newer?.seed, newer?.sampler], ['latentry', base.prompt, 7, 'Euler'], 'a later schema is read field by field')
  for (const schema of [0, 1.5, '1', null]) {
    eq(parseLatentryRecord(JSON.stringify({ ...base, schema })), null, `schema ${JSON.stringify(schema)} is not a Latentry record`)
  }
  eq(parseLatentryRecord(JSON.stringify({ prompt: 'x' })), null, 'nor is one without a schema')

  await comfyGraphs()
  sdcppText()
  await textBounds()
  await novelAI()

  done('image-meta')
}

// ── ComfyUI's graphs: made up here, shaped like what ComfyUI writes ──
async function comfyGraphs(): Promise<void> {
  const settings = (meta: ImageMeta | null | undefined) =>
    meta && { prompt: meta.prompt, negativePrompt: meta.negativePrompt, seed: meta.seed, steps: meta.steps, cfg: meta.cfg, sampler: meta.sampler, scheduler: meta.scheduler, strength: meta.strength, model: meta.model, width: meta.width, height: meta.height }

  eq([modelFileName('sdxl\\anime\\base.safetensors'), modelFileName('flux/dev.gguf'), modelFileName(' plain.ckpt ')], ['base.safetensors', 'dev.gguf', 'plain.ckpt'], 'a model is shown by its file name, without folders')

  const txt2img = {
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'sdxl\\anime\\base.safetensors' } },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: 'a lighthouse at dusk', clip: ['4', 1] } },
    '7': { class_type: 'CLIPTextEncode', inputs: { text: 'blurry', clip: ['4', 1] } },
    '5': { class_type: 'EmptyLatentImage', inputs: { width: 832, height: 1216, batch_size: 1 } },
    '10': { class_type: 'Seed (rgthree)', inputs: { seed: 42 } },
    '3': {
      class_type: 'KSampler',
      inputs: { seed: ['10', 0], steps: 30, cfg: 5.5, sampler_name: 'euler_ancestral', scheduler: 'karras', denoise: 1, model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] },
    },
  }
  const expected = { prompt: 'a lighthouse at dusk', negativePrompt: 'blurry', seed: 42, steps: 30, cfg: 5.5, sampler: 'euler_ancestral', scheduler: 'karras', strength: undefined, model: 'base.safetensors', width: 832, height: 1216 }
  eq(settings(parseComfyPrompt(JSON.stringify(txt2img))), expected, 'ComfyUI: prompts, settings, a seed from a seed node, size, and the model by file name')

  // A hires pass met first (keys like these iterate in numeric order): the
  // base is the sampler that starts from an empty latent.
  const hires = {
    ...txt2img,
    '2': { class_type: 'KSampler', inputs: { ...txt2img['3'].inputs, seed: 2, denoise: 0.5, latent_image: ['1', 0] } },
    '1': { class_type: 'LatentUpscale', inputs: { samples: ['3', 0], width: 1664, height: 2432 } },
  }
  eq(settings(parseComfyPrompt(JSON.stringify(hires))), expected, 'ComfyUI: with a second pass, the base pass is read')

  const custom = {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: 'flux/flux1-dev.safetensors', weight_dtype: 'default' } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: 'a red fox' } },
    '8': { class_type: 'CLIPTextEncode', inputs: { text: 'ugly' } },
    '3': { class_type: 'RandomNoise', inputs: { noise_seed: 99 } },
    '4': { class_type: 'CFGGuider', inputs: { cfg: 3.5, positive: ['2', 0], negative: ['8', 0], model: ['1', 0] } },
    '5': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'dpmpp_2m' } },
    '6': { class_type: 'BasicScheduler', inputs: { scheduler: 'simple', steps: 20, denoise: 1, model: ['1', 0] } },
    '7': { class_type: 'EmptySD3LatentImage', inputs: { width: 1024, height: 768, batch_size: 1 } },
    '9': { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['3', 0], guider: ['4', 0], sampler: ['5', 0], sigmas: ['6', 0], latent_image: ['7', 0] } },
  }
  eq(
    settings(parseComfyPrompt(JSON.stringify(custom))),
    { prompt: 'a red fox', negativePrompt: 'ugly', seed: 99, steps: 20, cfg: 3.5, sampler: 'dpmpp_2m', scheduler: 'simple', strength: undefined, model: 'flux1-dev.safetensors', width: 1024, height: 768 },
    'ComfyUI: SamplerCustomAdvanced, from its noise, guider, sampler and sigmas nodes, with a UNET loader'
  )

  // The editor's graph, for a picture that carries only that.
  const workflow = {
    nodes: [
      { id: 4, type: 'CheckpointLoaderSimple', mode: 0, widgets_values: ['pony\\v6.safetensors'] },
      { id: 6, type: 'CLIPTextEncode', mode: 0, inputs: [{ name: 'clip', link: 3 }], widgets_values: ['a castle <lora:glow:0.5>'] },
      { id: 7, type: 'CLIPTextEncode', mode: 0, inputs: [{ name: 'clip', link: 5 }], widgets_values: ['lowres'] },
      { id: 5, type: 'EmptyLatentImage', mode: 0, widgets_values: [512, 768, 1] },
      { id: 8, type: 'LoraLoader', mode: 0, widgets_values: ['styles/ink.safetensors', 0.8, 0.8] },
      { id: 9, type: 'LoraLoader', mode: 4, widgets_values: ['bypassed.safetensors', 1, 1] },
      {
        id: 3,
        type: 'KSampler',
        mode: 0,
        inputs: [{ name: 'model', link: 1 }, { name: 'positive', link: 4 }, { name: 'negative', link: 6 }, { name: 'latent_image', link: 2 }],
        widgets_values: [7, 'randomize', 25, 6, 'euler', 'normal', 1],
      },
    ],
    links: [[1, 4, 0, 3, 0, 'MODEL'], [2, 5, 0, 3, 3, 'LATENT'], [3, 4, 1, 6, 0, 'CLIP'], [4, 6, 0, 3, 1, 'CONDITIONING'], [5, 4, 1, 7, 0, 'CLIP'], [6, 7, 0, 3, 2, 'CONDITIONING']],
  }
  const fromWorkflow = { prompt: 'a castle <lora:glow:0.5>', negativePrompt: 'lowres', seed: 7, steps: 25, cfg: 6, sampler: 'euler', scheduler: 'normal', strength: undefined, model: 'v6.safetensors', width: 512, height: 768 }
  const read = parseComfyWorkflow(JSON.stringify(workflow))
  eq(settings(read), fromWorkflow, "ComfyUI's editor graph: the sampler's widgets, its prompts through the links, size and model")
  eq([read?.source, read?.loras], ['comfyui', ['glow', 'ink']], 'with the LoRAs of loaders that ran and of the prompt')
  const older = { ...workflow, nodes: workflow.nodes.map((node) => (node.type === 'KSampler' ? { ...node, widgets_values: [7, 25, 6, 'euler', 'normal', 1] } : node)) }
  eq(settings(parseComfyWorkflow(JSON.stringify(older))), fromWorkflow, 'also without the seed control widget')
  eq(settings(metaFromText({ workflow: JSON.stringify(workflow) })), fromWorkflow, 'a picture with only a workflow chunk has settings')
  eq(metaFromText({ prompt: 'not a graph', workflow: JSON.stringify(workflow) })?.prompt, fromWorkflow.prompt, 'and so does one whose prompt chunk cannot be read')
  eq(parseComfyWorkflow('{"nodes": "x"}'), null, 'a workflow without nodes is nothing')
  const sdxl = {
    ...workflow,
    nodes: workflow.nodes.map((node) =>
      node.id === 6 ? { ...node, type: 'CLIPTextEncodeSDXL', widgets_values: [1024, 1024, 0, 0, 1024, 1024, 'a castle, sdxl', 'a castle, l'] } : node
    ),
  }
  eq(parseComfyWorkflow(JSON.stringify(sdxl))?.prompt, 'a castle, sdxl', "the SDXL encoder's text_g, after its six size widgets")

  // Custom sampler nodes. With the stock input names, a node of any class is
  // read like KSampler.
  const { '3': stockSampler, ...withoutSampler } = txt2img
  const efficient = { ...withoutSampler, '3': { ...stockSampler, class_type: 'KSampler (Efficient)', inputs: { ...stockSampler.inputs, preview_method: 'auto' } } }
  eq(settings(parseComfyPrompt(JSON.stringify(efficient))), expected, 'ComfyUI: a custom node named like KSampler is read as one')
  // From a picture (no empty latent to tell the base pass by), with a provider
  // node met first.
  const provider = {
    '1': { class_type: 'KSamplerProvider', inputs: { seed: 5, steps: 8, cfg: 1, sampler_name: 'lcm', scheduler: 'simple', denoise: 1, basic_pipe: ['99', 0] } },
    ...efficient,
    '5': { class_type: 'VAEEncode', inputs: { pixels: ['98', 0], vae: ['4', 2] } },
  }
  eq(
    settings(parseComfyPrompt(JSON.stringify(provider))),
    { ...expected, width: undefined, height: undefined },
    'a provider node, which only hands a sampler on, is not taken for the sampler'
  )
  const unnamed = { ...withoutSampler, '3': { ...stockSampler, class_type: 'ClownSampler_Custom' } }
  eq(settings(parseComfyPrompt(JSON.stringify(unnamed))), expected, 'a sampler of another name is found by its latent and prompt links')
  const notSampler = {
    ...withoutSampler,
    '3': { class_type: 'ControlNetApplyAdvanced', inputs: { positive: ['6', 0], negative: ['7', 0], strength: 1, control_net: ['8', 0], image: ['9', 0] } },
  }
  eq(parseComfyPrompt(JSON.stringify(notSampler))?.seed, undefined, 'a node with prompts but no latent is not a sampler')

  // Impact Pack graphs, as ComfyUI saved them in real pictures: prompts carried
  // in a basic_pipe, and providers handed to TwoSamplersForMask.
  const impactBase = {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'model.safetensors' } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: 'a red scarf', clip: ['1', 1] } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: 'lowres', clip: ['1', 1] } },
    '4': { class_type: 'ToBasicPipe', inputs: { model: ['1', 0], clip: ['1', 1], vae: ['1', 2], positive: ['2', 0], negative: ['3', 0] } },
  }
  const provide = (seed: number, steps: number, cfg: number, sampler_name: string, scheduler: string, denoise: number) => ({
    class_type: 'KSamplerProvider',
    inputs: { seed, steps, cfg, sampler_name, scheduler, denoise, basic_pipe: ['4', 0] },
  })
  const impactSettings = (meta: ImageMeta | null) =>
    meta && [meta.prompt, meta.negativePrompt, meta.seed, meta.steps, meta.cfg, meta.sampler, meta.scheduler, meta.width, meta.height, meta.model]
  const piped = {
    ...impactBase,
    '8': { class_type: 'EmptyLatentImage', inputs: { width: 768, height: 1024, batch_size: 1 } },
    '9': {
      class_type: 'ImpactKSamplerBasicPipe',
      inputs: { basic_pipe: ['4', 0], seed: 9009, steps: 10, cfg: 5.5, sampler_name: 'euler', scheduler: 'karras', latent_image: ['8', 0], denoise: 1 },
    },
  }
  eq(
    impactSettings(parseComfyPrompt(JSON.stringify(piped))),
    ['a red scarf', 'lowres', 9009, 10, 5.5, 'euler', 'karras', 768, 1024, 'model.safetensors'],
    "a sampler given a basic_pipe: the prompts from the pipe's maker"
  )
  const editedPipe = {
    ...piped,
    '5': { class_type: 'EditBasicPipe', inputs: { basic_pipe: ['4', 0] } },
    '9': { ...piped['9'], inputs: { ...piped['9'].inputs, basic_pipe: ['5', 0] } },
  }
  eq(parseComfyPrompt(JSON.stringify(editedPipe))?.prompt, 'a red scarf', 'and through an edit of the pipe that leaves the prompts as they were')
  const masked = {
    ...impactBase,
    '5': provide(5105, 10, 5, 'euler', 'normal', 1),
    '6': provide(6106, 10, 6, 'dpmpp_2m', 'karras', 1),
    '7': { class_type: 'SolidMask', inputs: { value: 1, width: 768, height: 1024 } },
    '8': { class_type: 'EmptyLatentImage', inputs: { width: 768, height: 1024, batch_size: 1 } },
    '9': { class_type: 'TwoSamplersForMask', inputs: { latent_image: ['8', 0], base_sampler: ['5', 0], mask_sampler: ['6', 0], mask: ['7', 0] } },
  }
  eq(
    impactSettings(parseComfyPrompt(JSON.stringify(masked))),
    ['a red scarf', 'lowres', 5105, 10, 5, 'euler', 'normal', 768, 1024, 'model.safetensors'],
    'with providers only: the base sampler, and the size of the latent it is given with'
  )
  const swapped = { ...masked, '9': { ...masked['9'], inputs: { ...masked['9'].inputs, base_sampler: ['6', 0], mask_sampler: ['5', 0] } } }
  eq(parseComfyPrompt(JSON.stringify(swapped))?.seed, 6106, 'the base sampler, whichever is listed first')
  const refined = {
    ...masked,
    '10': { class_type: 'LoadImage', inputs: { image: 'source.png' } },
    '11': { class_type: 'VAEEncode', inputs: { pixels: ['10', 0], vae: ['1', 2] } },
    '30': {
      class_type: 'KSampler',
      inputs: { model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['11', 0], seed: 3003, steps: 12, cfg: 5, sampler_name: 'euler_ancestral', scheduler: 'normal', denoise: 0.65 },
    },
    '9': { ...masked['9'], inputs: { ...masked['9'].inputs, latent_image: ['30', 0] } },
  }
  delete (refined as Record<string, unknown>)['8']
  eq(
    impactSettings(parseComfyPrompt(JSON.stringify(refined))),
    ['a red scarf', 'lowres', 3003, 12, 5, 'euler_ancestral', 'normal', undefined, undefined, 'model.safetensors'],
    'img2img with providers listed first: the KSampler, not a provider'
  )

  // The editor's graph with a custom sampler: its widgets could be in any
  // order, so only the prompts, size and model are read.
  const customWorkflow = {
    ...workflow,
    nodes: workflow.nodes.map((node) => (node.type === 'KSampler' ? { ...node, type: 'KSampler (Efficient)', widgets_values: [7, 'randomize', 25, 6, 'euler', 'normal', 1, 'auto', 'true'] } : node)),
  }
  const promptsOnly = { ...fromWorkflow, seed: undefined, steps: undefined, cfg: undefined, sampler: undefined, scheduler: undefined }
  eq(settings(parseComfyWorkflow(JSON.stringify(customWorkflow))), promptsOnly, "ComfyUI's editor graph with a custom sampler: prompts, size and model, no guessed numbers")
  const shapedWorkflow = { ...workflow, nodes: workflow.nodes.map((node) => (node.type === 'KSampler' ? { ...node, type: 'SamplerOfSomeName' } : node)) }
  eq(settings(parseComfyWorkflow(JSON.stringify(shapedWorkflow))), promptsOnly, 'and one of another name, found by its inputs')

  // Through a real PNG: ComfyUI writes its graph as a tEXt chunk named "prompt".
  const png = writePngText(await sharp({ create: { width: 8, height: 8, channels: 3, background: '#000' } }).png().toBuffer(), { prompt: JSON.stringify(txt2img) })
  eq(settings(metaFromText(readPngText(png))), expected, 'a PNG with a ComfyUI prompt chunk reads back the same')
}

// ── Compressed text is read only up to a bound ──

async function textBounds(): Promise<void> {
  // 64 MiB of zeros deflates to about 64 KiB: far past the bound, cheap to make.
  const huge = deflateSync(Buffer.alloc(64 * 1024 * 1024))
  const zTXt = encodeChunk('zTXt', Buffer.concat([Buffer.from('parameters  ', 'latin1'), huge]))
  const iTXt = encodeChunk('iTXt', Buffer.concat([Buffer.from('parameters', 'latin1'), Buffer.from([0, 1, 0, 0, 0]), huge]))
  eq(decodeTextChunk({ type: 'zTXt', data: zTXt.subarray(8, -4) }), null, 'a zTXt that would inflate past MAX_TEXT_BYTES reads as no text')
  eq(decodeTextChunk({ type: 'iTXt', data: iTXt.subarray(8, -4) }), null, 'so does an iTXt')

  const plain = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#000' } }).png().toBuffer()
  const after = (chunks: Buffer[]) => Buffer.concat([plain.subarray(0, 33), ...chunks, plain.subarray(33)])
  const ok = encodeTextChunk('latentry', 'x'.repeat(10_000), { compress: true })
  eq(readPngText(after([zTXt, ok])).latentry, 'x'.repeat(10_000), 'past an oversized chunk, an ordinary compressed one still reads')

  // Many chunks just under the bound do not add up past the picture's total.
  const near = 'y'.repeat(MAX_TEXT_BYTES - 1024)
  const many = Array.from({ length: 6 }, (_, i) => encodeTextChunk(`k${i}`, near, { compress: true }))
  const kept = Object.values(readPngText(after(many))).reduce((sum, text) => sum + text.length, 0)
  check(kept > 0 && kept <= MAX_TOTAL_TEXT_BYTES, `readPngText keeps at most MAX_TOTAL_TEXT_BYTES (${kept})`)

  const root = await mkdtemp(path.join(tmpdir(), 'latentry-textbounds-'))
  try {
    await writeFile(path.join(root, 'bomb.png'), after([zTXt, ok]))
    const bomb = await readImageInfo(path.join(root, 'bomb.png'))
    eq([bomb?.width, bomb?.text.parameters, bomb?.text.latentry?.length], [8, undefined, 10_000], 'the gallery reader: size read, the oversized chunk skipped, the rest kept')
    await writeFile(path.join(root, 'many.png'), after(many))
    const total = Object.values((await readImageInfo(path.join(root, 'many.png')))?.text ?? {}).reduce((sum, text) => sum + text.length, 0)
    check(total > 0 && total <= MAX_TOTAL_TEXT_BYTES, `the gallery reader keeps at most MAX_TOTAL_TEXT_BYTES too (${total})`)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

// ── NovelAI's text chunks: made up here, shaped like what NovelAI writes ──

const NOVELAI_V4 = {
  prompt: '2girls, a park in spring, masterpiece',
  steps: 28,
  height: 1216,
  width: 832,
  scale: 5,
  uncond_scale: 0,
  cfg_rescale: 0,
  seed: 1234567,
  n_samples: 1,
  noise_schedule: 'karras',
  sampler: 'k_euler_ancestral',
  strength: 0.7,
  noise: 0,
  request_type: 'PromptGenerateRequest',
  signed_hash: 'not-a-real-signature',
  uc: 'lowres, bad anatomy',
  v4_prompt: {
    caption: {
      base_caption: '2girls, a park in spring, masterpiece',
      char_captions: [
        { char_caption: 'girl, red hair', centers: [{ x: 0.3, y: 0.5 }] },
        { char_caption: 'girl, blue hair', centers: [{ x: 0.7, y: 0.5 }] },
      ],
    },
    use_coords: true,
  },
  v4_negative_prompt: { caption: { base_caption: 'lowres, bad anatomy', char_captions: [] } },
}

function novelAIText(comment: unknown, source = 'NovelAI Diffusion V4.5 4BDE2A90'): Record<string, string> {
  return {
    Title: 'NovelAI generated image',
    Description: '2girls, a park in spring, masterpiece',
    Software: 'NovelAI',
    Source: source,
    'Generation time': '5.1',
    Comment: typeof comment === 'string' ? comment : JSON.stringify(comment),
  }
}

async function novelAI(): Promise<void> {
  const v4 = metaFromText(novelAIText(NOVELAI_V4))
  eq(
    v4,
    {
      source: 'novelai',
      prompt: '2girls, a park in spring, masterpiece\ngirl, red hair\ngirl, blue hair',
      negativePrompt: 'lowres, bad anatomy',
      seed: 1234567,
      width: 832,
      height: 1216,
      steps: 28,
      cfg: 5,
      sampler: 'Euler a',
      scheduler: 'karras',
      model: 'NovelAI Diffusion V4.5',
    },
    'NovelAI V4: the prompt with each character, the settings, the model without its hash; a text-to-image strength is not img2img'
  )
  check(!JSON.stringify(v4).includes('signature'), 'NovelAI: nothing else from the request is kept')

  const v4Only = parseNovelAI(novelAIText({ ...NOVELAI_V4, prompt: undefined, uc: undefined }))
  eq([v4Only?.prompt.split('\n')[0], v4Only?.negativePrompt], ['2girls, a park in spring, masterpiece', 'lowres, bad anatomy'], 'NovelAI V4: the captions when the plain prompt is missing')

  const v3 = parseNovelAI(
    novelAIText({ prompt: '1girl, smile', uc: 'lowres', steps: 28, scale: 5.5, seed: 7, width: 832, height: 1216, sampler: 'k_dpmpp_2m', noise_schedule: 'native' }, 'Stable Diffusion XL C1E1DE52')
  )
  eq([v3?.prompt, v3?.sampler, v3?.cfg, v3?.scheduler, v3?.model], ['1girl, smile', 'DPM++ 2M', 5.5, 'native', 'Stable Diffusion XL'], 'NovelAI V3: one prompt, no captions')

  const img2img = parseNovelAI(novelAIText({ ...NOVELAI_V4, request_type: 'Img2ImgRequest', strength: 0.55 }))
  eq(img2img?.strength, 0.55, 'NovelAI: another request kind with a strength is img2img')
  eq(parseNovelAI(novelAIText({ ...NOVELAI_V4, sampler: 'k_new_sampler' }))?.sampler, 'k_new_sampler', 'NovelAI: an unknown sampler stays as written')

  eq(parseNovelAI(novelAIText('{not json')), null, 'NovelAI: a Comment that is not JSON gives nothing, and throws nothing')
  eq(parseNovelAI(novelAIText('[1, 2]')), null, 'NovelAI: nor one that is not an object')
  eq(parseNovelAI({ Comment: JSON.stringify(NOVELAI_V4), Software: 'Photoshop' }), null, "NovelAI: another program's Comment is not read")
  eq(metaFromText({ Description: 'a photo', Software: 'Photoshop' }), null, 'and gives no settings at all')
  check(isNovelAIText({ Source: 'NovelAI Diffusion V4 Curated' }) && !isNovelAIText({ Source: 'Stable Diffusion XL' }), 'NovelAI: known by Software or Source')

  // A1111's infotext beside it is read first, as before.
  eq(metaFromText({ ...novelAIText(NOVELAI_V4), [PARAMETERS_KEY]: INFOTEXT })?.source, 'a1111', 'NovelAI: a parameters chunk is read first')

  // Through a real PNG file.
  const root = await mkdtemp(path.join(tmpdir(), 'image-meta-novelai-'))
  try {
    const file = path.join(root, 'nai.png')
    await writeFile(file, writePngText(await sharp({ create: { width: 8, height: 8, channels: 4, background: '#fff' } }).png().toBuffer(), novelAIText(NOVELAI_V4)))
    const meta = metaFromText((await readImageInfo(file))?.text ?? {})
    eq([meta?.source, meta?.seed, meta?.model], ['novelai', 1234567, 'NovelAI Diffusion V4.5'], 'NovelAI: read from a PNG file')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

/** stable-diffusion.cpp's text, apart from any file. */
function sdcppText() {
  check(isSdcppParameters(SDCPP_TEXT), 'sd.cpp: told apart by its SDCPP record')
  check(isSdcppParameters('a cat\nSteps: 4, Seed: 1, Version: stable-diffusion.cpp'), 'sd.cpp: or by its Version, without a record')
  check(!isSdcppParameters(INFOTEXT), 'an A1111 infotext is not sd.cpp')
  eq(parseSdcppParameters(SDCPP_TEXT), SDCPP_META, 'sd.cpp: the record is read past an SDCPP mark inside the prompt')

  const upscale = parseSdcppParameters(JSON.stringify({ schema: 'sdcpp.generation/v1', kind: 'image', width: 2048, height: 2048, seed: '7', upscale: { upscale_factor: 4 } }))
  eq([upscale.source, upscale.prompt, upscale.seed, upscale.width], ['sdcpp', '', 7, 2048], 'sd.cpp: an upscale record is the JSON alone')

  const broken = parseSdcppParameters(SDCPP_TEXT.replace(', SDCPP: {"schema"', ', SDCPP: {"schema" broken'))
  eq(
    [broken.source, broken.seed, broken.steps, broken.hires],
    ['sdcpp', 4294967295, 20, { scale: 2, steps: 10, denoise: 0.45, upscaler: 'Latent' }],
    'sd.cpp: a record that does not parse falls back to the infotext, its Hires resize read as a scale'
  )
  check(!JSON.stringify(broken).includes('schema'), 'and none of the JSON lands in the settings')

  const huge = parseSdcppParameters(SDCPP_TEXT.replace('"seed":"4294967295"', '"seed":"18446744073709551615"'))
  eq(huge.seed, undefined, 'sd.cpp: a seed past what a number holds exactly is left out, not rounded')

  // As sd-server wrote them: its floats are float32 widened to a double.
  const float32 = parseSdcppParameters(
    JSON.stringify({ schema: 'sdcpp.generation/v1', kind: 'image', prompt: 'a cottage', width: 512, height: 512, seed: '424242', strength: 0.3499999940395355,
      sample_params: { sample_steps: 2, guidance: { txt_cfg: 6.5 } } }).replace('6.5', '6.499999523162842')
  )
  eq([float32.strength, float32.cfg, float32.seed], [0.35, 6.5, 424242], 'sd.cpp: float32 values are read back as written, not with float noise')
  const hiresFloat = parseSdcppParameters(SDCPP_TEXT.replace(/"denoising_strength":[0-9.]+/, '"denoising_strength":0.3499999940395355'))
  eq(hiresFloat.hires?.denoise, 0.35, 'sd.cpp: the hires denoise too')

  const old = metaFromText({ parameters: 'a cat\nSteps: 20, CFG scale: 7, Seed: 42, Size: 512x512, Model: v1-5.safetensors, RNG: cuda, Sampler: euler_a karras' })
  eq([old?.source, old?.seed], ['a1111', 42], 'an older sd.cpp line (no record, no Version) is read as before')

  // Forge and A1111: the same infotext, told apart by its Version (the forms each writes).
  const infotext = (version?: string) => `a pear\nSteps: 4, Sampler: Euler, Seed: 1, Size: 512x512${version ? `, Version: ${version}` : ''}`
  eq(
    ['neo-2.30', 'f2.0.1v1.10.1-previous-669-gdfdcbab6', 'v1.10.1', 'v1.9.4-169-ga0af2852', 'Latentry (engine)', undefined].map((version) => parseA1111Parameters(infotext(version)).source),
    ['forge', 'forge', 'a1111', 'a1111', 'a1111', 'a1111'],
    "Forge Neo's and Forge's Version are Forge; A1111's, another one, or none is A1111 and others"
  )
  check(!isForgeVersion('format-1') && !isForgeVersion('neon') && isForgeVersion(' NEO-2.4 '), 'a Version only starting with f or neo is not Forge')
  eq(metaFromText({ parameters: `${infotext('neo-2.30')}`.replace('Version: neo-2.30', 'Version: stable-diffusion.cpp') })?.source, 'sdcpp', "sd.cpp's own Version still wins")

  eq(parametersComment(Buffer.from('parameters\0text\0\0', 'latin1')), 'text', 'JPEG comment: label and trailing NULs taken off')
  eq(parametersComment(Buffer.from('a photo comment', 'latin1')), null, 'JPEG comment: any other comment is not settings')
  eq(sdcppXmpParameters('<sdcpp:parameters>a &lt;b&gt; &amp; &#26716; &#x732b;</sdcpp:parameters>'), 'a <b> & 桜 猫', 'XMP: entities unescaped')
  eq(sdcppXmpParameters('<dc:title>x</dc:title>'), null, 'XMP: nothing without the sd.cpp element')
}
