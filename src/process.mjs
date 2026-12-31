/**
 * Turns one downloaded picture into the published files: three WebP sizes
 * and the facts the extension uses (size, average colour, brightness).
 */
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import sharp from "sharp"

import { DEPTH_ASPECT } from "./catalog.mjs"

/** Bump to rebuild every picture on the next run (new sizes or quality) */
export const RECIPE = 1

/** Longest side of each published size */
export const SIZES = { full: 2560, medium: 1600, thumb: 480 }
const QUALITY = { full: 80, medium: 80, thumb: 72 }
/** Smaller than this and the picture looks soft on a common 1920px screen */
export const MIN_WIDTH = 1600

function hex(channels) {
  return `#${channels
    .slice(0, 3)
    .map((value) => Math.round(value).toString(16).padStart(2, "0"))
    .join("")}`
}

/** The picture the right way up, in sRGB, without transparency */
function decode(bytes) {
  return sharp(bytes, { limitInputPixels: 400_000_000 })
    .rotate()
    .removeAlpha()
    .toColourspace("srgb")
    .png({ compressionLevel: 0 })
    .toBuffer({ resolveWithObject: true })
}

/**
 * Writes full.webp, medium.webp and thumb.webp into dir and returns the
 * picture's facts. Throws when the picture is too small to be a wallpaper.
 */
export async function processImage(bytes, dir) {
  return writeSizes(await decode(bytes), dir)
}

async function writeSizes(upright, dir) {
  const { width, height } = upright.info
  if (Math.max(width, height) < MIN_WIDTH) {
    throw new Error(`only ${width}×${height}, needs at least ${MIN_WIDTH}px`)
  }
  await mkdir(dir, { recursive: true })
  let full
  for (const [name, size] of Object.entries(SIZES)) {
    const { data, info } = await sharp(upright.data)
      .resize({
        width: size,
        height: size,
        fit: "inside",
        withoutEnlargement: true
      })
      .webp({ quality: QUALITY[name], effort: 5 })
      .toBuffer({ resolveWithObject: true })
    await writeFile(join(dir, `${name}.webp`), data)
    if (name === "full") {
      full = info
    }
  }
  const average = await sharp(upright.data)
    .resize(1, 1, { fit: "fill" })
    .raw()
    .toBuffer()
  // stats() reads the input, not the pipeline, so average the pixels here
  const grey = await sharp(upright.data).resize(64).greyscale().raw().toBuffer()
  const mean = grey.reduce((sum, value) => sum + value, 0) / grey.length
  return {
    width: full.width,
    height: full.height,
    color: hex([...average]),
    luminance: Math.round((mean / 255) * 100) / 100
  }
}

/** The cutout ends here (share of the height): the clock never reaches lower */
const CUTOUT_BOTTOM = 0.7
/** Edge pixels take their colour from solid subject pixels this close */
const EDGE_REACH = 6

/**
 * The subject alone, as RGBA. Pixels on its edge are part sky, which would
 * show as a pale line over the clock, so they take the colour of the solid
 * subject next to them and keep only their transparency.
 */
function cutOut(rgb, alpha, width, height) {
  const out = Buffer.alloc(width * height * 4)
  const bottom = Math.round(height * CUTOUT_BOTTOM)
  const at = (x, y) =>
    alpha[
      Math.min(height - 1, Math.max(0, y)) * width +
        Math.min(width - 1, Math.max(0, x))
    ]
  const solid = (x, y) =>
    at(x, y) === 255 &&
    at(x - 3, y) === 255 &&
    at(x + 3, y) === 255 &&
    at(x, y - 3) === 255 &&
    at(x, y + 3) === 255
  for (let y = 0; y < bottom; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixel = y * width + x
      if (alpha[pixel] === 0) {
        continue
      }
      let colour = rgb.subarray(pixel * 3, pixel * 3 + 3)
      if (!solid(x, y)) {
        const sum = [0, 0, 0]
        let count = 0
        const left = Math.max(0, x - EDGE_REACH)
        const right = Math.min(width - 1, x + EDGE_REACH)
        const last = Math.min(height - 1, y + EDGE_REACH)
        for (let v = Math.max(0, y - EDGE_REACH); v <= last; v += 1) {
          for (let u = left; u <= right; u += 1) {
            if (solid(u, v)) {
              const near = (v * width + u) * 3
              sum[0] += rgb[near]
              sum[1] += rgb[near + 1]
              sum[2] += rgb[near + 2]
              count += 1
            }
          }
        }
        if (count > 0) {
          colour = sum.map((value) => Math.round(value / count))
        }
      }
      out.set(colour, pixel * 4)
      out[pixel * 4 + 3] = alpha[pixel]
    }
  }
  return out
}

/**
 * Crops a depth picture, writes its usual sizes, and writes the subject alone
 * as foreground.webp and foreground-medium.webp, the same size as full.webp
 * and medium.webp so the layers line up.
 */
export async function processDepth(bytes, mask, crop, dir) {
  const { data, info } = await decode(bytes)
  const width = Math.floor(crop.width * info.width)
  const height = Math.floor(crop.height * info.height)
  if (Math.abs(width / height / DEPTH_ASPECT - 1) > 0.01) {
    throw new Error(`the crop is ${width}×${height}, not 16:9`)
  }
  const size = { width: Math.min(width, SIZES.full) }
  size.height = Math.round(size.width / DEPTH_ASPECT)
  const cropped = await sharp(data)
    .extract({
      left: Math.min(Math.round(crop.left * info.width), info.width - width),
      top: Math.min(Math.round(crop.top * info.height), info.height - height),
      width,
      height
    })
    .resize({ ...size, fit: "fill" })
    .png({ compressionLevel: 0 })
    .toBuffer({ resolveWithObject: true })
  const facts = await writeSizes(cropped, dir)
  const rgb = await sharp(cropped.data).raw().toBuffer()
  const alpha = await sharp(mask)
    .resize({ ...size, fit: "fill" })
    .extractChannel(0)
    .raw()
    .toBuffer()
  const subject = cutOut(rgb, alpha, size.width, size.height)
  for (const [name, suffix] of [
    ["full", ""],
    ["medium", "-medium"]
  ]) {
    await sharp(subject, { raw: { ...size, channels: 4 } })
      .resize({ width: SIZES[name], withoutEnlargement: true })
      .webp({ quality: QUALITY[name], alphaQuality: 100, effort: 5 })
      .toFile(join(dir, `foreground${suffix}.webp`))
  }
  return facts
}
