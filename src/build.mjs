/**
 * Builds the published wallpaper catalog.
 *
 *   node src/build.mjs                 build into ./site
 *   node src/build.mjs --out <dir>     build into another folder
 *   node src/build.mjs --check         only check catalog/ (no downloads)
 *   node src/build.mjs --only <id>     (re)build one picture, keep the rest
 *
 * The output folder is the gh-pages branch. Pictures already built with the
 * same downloads and RECIPE are kept, so a run only downloads what is new or
 * changed. A picture that can't be downloaded keeps its last good files; a
 * new one that fails is left out and tried again on the next run.
 */
import { createHash } from "node:crypto"
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile
} from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"

import { checkCatalog, checkMasks, maskPath, readCatalog } from "./catalog.mjs"
import { createDownloader } from "./download.mjs"
import { renderPreview } from "./preview.mjs"
import { processDepth, processImage, RECIPE } from "./process.mjs"

export const CATALOG_VERSION = 1
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"))
  } catch {
    return undefined
  }
}

function sameList(a = [], b = []) {
  return a.length === b.length && a.every((value, i) => value === b[i])
}

/** Changes when a depth picture's crop or cutout does; undefined for others */
function layersKey(item, mask) {
  return (
    mask &&
    createHash("sha256")
      .update(JSON.stringify(item.crop))
      .update(mask)
      .digest("hex")
  )
}

/** Builds one picture, or reuses its files; returns its facts or throws */
async function buildImage(item, dir, download, rebuild, mask) {
  const layers = layersKey(item, mask)
  const metaPath = join(dir, "meta.json")
  const previous = await readJson(metaPath)
  const current =
    previous?.recipe === RECIPE &&
    previous.layers === layers &&
    sameList(previous.downloads, item.downloads)
  if (current && !rebuild) {
    return { facts: previous, built: false }
  }
  const errors = []
  for (const url of item.downloads) {
    try {
      const bytes = await download(url)
      const facts = mask
        ? await processDepth(bytes, mask, item.crop, dir)
        : await processImage(bytes, dir)
      const meta = {
        recipe: RECIPE,
        downloads: item.downloads,
        layers,
        from: url,
        ...facts
      }
      await writeFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`)
      return { facts: meta, built: true }
    } catch (error) {
      errors.push(error.message)
    }
  }
  if (previous?.width) {
    // Keep the last good files rather than dropping a picture people may use
    return { facts: previous, built: false, stale: errors.join("; ") }
  }
  throw new Error(errors.join("; "))
}

function publishedItem(item, facts) {
  const base = `images/${item.id}`
  return {
    id: item.id,
    kind: item.kind,
    name: item.name,
    collection: item.collection,
    tags: item.tags,
    width: facts.width,
    height: facts.height,
    color: facts.color,
    luminance: facts.luminance,
    files: {
      thumb: `${base}/thumb.webp`,
      medium: `${base}/medium.webp`,
      full: `${base}/full.webp`,
      ...(item.kind === "depth" && {
        foreground: `${base}/foreground.webp`,
        foregroundMedium: `${base}/foreground-medium.webp`
      })
    },
    ...(item.kind === "depth" && { peak: item.peak }),
    attribution: {
      source: item.source,
      credit: item.credit,
      license: item.license,
      licenseUrl: item.licenseUrl
    },
    addedOn: item.addedOn
  }
}

/** Removes picture folders that are no longer in the catalog */
async function prune(imagesDir, keep) {
  let names = []
  try {
    names = await readdir(imagesDir)
  } catch {
    return
  }
  for (const name of names) {
    if (!keep.has(name)) {
      await rm(join(imagesDir, name), { recursive: true, force: true })
    }
  }
}

/** Publishes the models the extension downloads when someone first needs them */
async function copyModels(modelsDir, outDir) {
  await mkdir(join(outDir, "models"), { recursive: true })
  for (const name of await readdir(modelsDir)) {
    if (name.endsWith(".bin")) {
      await copyFile(join(modelsDir, name), join(outDir, "models", name))
    }
  }
}

export async function build({
  catalogDir = join(ROOT, "catalog"),
  modelsDir = join(ROOT, "models"),
  outDir = join(ROOT, "site"),
  only,
  download = createDownloader(),
  now = new Date(),
  log = console.log,
  warn = (message) => console.log(`::warning::${message}`)
} = {}) {
  const catalog = await readCatalog(catalogDir)
  const problems = [
    ...checkCatalog(catalog),
    ...(await checkMasks(catalogDir, catalog.items))
  ]
  if (problems.length) {
    throw new Error(`The catalog has problems:\n- ${problems.join("\n- ")}`)
  }
  const imagesDir = join(outDir, "images")
  await mkdir(imagesDir, { recursive: true })
  const items = []
  let built = 0
  for (const item of catalog.items) {
    try {
      const result = await buildImage(
        item,
        join(imagesDir, item.id),
        download,
        only === item.id,
        item.kind === "depth"
          ? await readFile(maskPath(catalogDir, item.id))
          : undefined
      )
      if (result.stale) {
        warn(`${item.id}: kept the last good files (${result.stale})`)
      }
      if (result.built) {
        built += 1
        log(`built ${item.id}`)
      }
      items.push(publishedItem(item, result.facts))
    } catch (error) {
      warn(`${item.id}: left out (${error.message})`)
    }
  }
  if (items.length === 0) {
    throw new Error("No picture could be built; nothing was published")
  }
  await prune(imagesDir, new Set(catalog.items.map(({ id }) => id)))
  await copyModels(modelsDir, outDir)
  const published = {
    version: CATALOG_VERSION,
    generatedAt: now.toISOString(),
    collections: catalog.collections,
    items
  }
  await writeFile(
    join(outDir, "catalog.json"),
    `${JSON.stringify(published, null, 2)}\n`
  )
  await writeFile(join(outDir, "index.html"), renderPreview(published))
  await writeFile(join(outDir, ".nojekyll"), "")
  log(
    `${items.length} of ${catalog.items.length} pictures published, ${built} built this run`
  )
  return published
}

async function main() {
  const { values } = parseArgs({
    options: {
      out: { type: "string" },
      only: { type: "string" },
      check: { type: "boolean" }
    }
  })
  if (values.check) {
    const dir = join(ROOT, "catalog")
    const catalog = await readCatalog(dir)
    const problems = [
      ...checkCatalog(catalog),
      ...(await checkMasks(dir, catalog.items))
    ]
    if (problems.length) {
      console.error(`The catalog has problems:\n- ${problems.join("\n- ")}`)
      process.exit(1)
    }
    console.log(`The catalog is fine: ${catalog.items.length} pictures`)
    return
  }
  await build({ outDir: values.out, only: values.only })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message)
    process.exit(1)
  })
}
