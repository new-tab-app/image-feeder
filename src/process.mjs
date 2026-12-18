/**
 * Turns one downloaded picture into the published files: three WebP sizes
 * and the facts the extension uses (size, average colour, brightness).
 */
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import sharp from "sharp"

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

/**
 * Writes full.webp, medium.webp and thumb.webp into dir and returns the
 * picture's facts. Throws when the picture is too small to be a wallpaper.
 */
export async function processImage(bytes, dir) {
  const upright = await sharp(bytes, { limitInputPixels: 400_000_000 })
    .rotate()
    .removeAlpha()
    .toColourspace("srgb")
    .png({ compressionLevel: 0 })
    .toBuffer({ resolveWithObject: true })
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
