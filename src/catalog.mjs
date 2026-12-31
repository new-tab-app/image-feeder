/**
 * Reads and checks the hand-curated catalog in catalog/.
 *
 * catalog/collections.json lists the collections, in the order the gallery
 * shows them. catalog/items.json lists every wallpaper: where to download it,
 * who made it and under which license. The build turns these into the
 * published catalog.json and the image files.
 *
 * A "depth" picture also has a cutout, catalog/masks/<id>.png: white where the
 * subject is, black where the sky is. The extension draws its clock between
 * the picture and the cutout.
 */
import { access, readFile } from "node:fs/promises"
import { join } from "node:path"

export const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const KINDS = ["still", "depth"]
/** Depth pictures are cropped to this shape, so the cutout always lines up */
export const DEPTH_ASPECT = 16 / 9
const DATE = /^\d{4}-\d{2}-\d{2}$/
const TAG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Licenses that allow showing the picture in the extension with a credit */
export const LICENSES = {
  CC0: "https://creativecommons.org/publicdomain/zero/1.0",
  "Public domain": null,
  "CC BY 2.0": "https://creativecommons.org/licenses/by/2.0",
  "CC BY 3.0": "https://creativecommons.org/licenses/by/3.0",
  "CC BY 4.0": "https://creativecommons.org/licenses/by/4.0",
  "CC BY-SA 2.0": "https://creativecommons.org/licenses/by-sa/2.0",
  "CC BY-SA 3.0": "https://creativecommons.org/licenses/by-sa/3.0",
  "CC BY-SA 4.0": "https://creativecommons.org/licenses/by-sa/4.0"
}

function isHttps(value) {
  try {
    return new URL(value).protocol === "https:"
  } catch {
    return false
  }
}

function text(value, max) {
  return typeof value === "string" && value.trim() !== "" && value.length <= max
}

/** Problems with the collection list, as readable sentences */
export function checkCollections(collections) {
  if (!Array.isArray(collections) || collections.length === 0) {
    return ["collections.json must be a non-empty list"]
  }
  const problems = []
  const seen = new Set()
  for (const [index, collection] of collections.entries()) {
    const where = `collection ${index + 1}`
    if (!ID.test(collection?.id ?? "")) {
      problems.push(`${where}: id must be lowercase words joined by "-"`)
    } else if (seen.has(collection.id)) {
      problems.push(`${where}: "${collection.id}" is listed twice`)
    }
    seen.add(collection?.id)
    if (!text(collection?.name, 40)) {
      problems.push(`${where}: name is missing or longer than 40 characters`)
    }
  }
  return problems
}

function fraction(value) {
  return typeof value === "number" && value >= 0 && value <= 1
}

/** Problems with the fields only depth pictures have */
function checkDepth({ id, crop, peak }) {
  const problems = []
  if (!String(id).startsWith("depth-")) {
    problems.push('a depth picture\'s id must start with "depth-"')
  }
  if (
    ![crop?.left, crop?.top, crop?.width, crop?.height].every(fraction) ||
    crop.width === 0 ||
    crop.height === 0 ||
    crop.left + crop.width > 1.0001 ||
    crop.top + crop.height > 1.0001
  ) {
    problems.push("crop must be left, top, width and height within 0 to 1")
  }
  if (!fraction(peak)) {
    problems.push("peak must be how far down the crop the subject starts (0-1)")
  }
  return problems
}

/** Where a depth picture's cutout is kept */
export function maskPath(dir, id) {
  return join(dir, "masks", `${id}.png`)
}

/** Problems with one wallpaper entry, as readable sentences */
export function checkItem(item, collectionIds) {
  const problems = []
  const add = (message) => problems.push(message)
  if (!ID.test(item?.id ?? "") || item.id.length > 64) {
    add('id must be lowercase words joined by "-", at most 64 characters')
  }
  if (!KINDS.includes(item?.kind)) {
    add(`kind must be one of: ${KINDS.join(", ")}`)
  }
  if (!text(item?.name, 80)) {
    add("name is missing or longer than 80 characters")
  }
  if (!collectionIds.has(item?.collection)) {
    add(`collection "${item?.collection}" is not in collections.json`)
  }
  if (
    !Array.isArray(item?.tags) ||
    item.tags.length > 12 ||
    !item.tags.every((tag) => typeof tag === "string" && TAG.test(tag))
  ) {
    add('tags must be a list of up to 12 lowercase words joined by "-"')
  }
  if (
    !Array.isArray(item?.downloads) ||
    item.downloads.length === 0 ||
    !item.downloads.every(isHttps)
  ) {
    add("downloads must list at least one https address")
  }
  if (!text(item?.credit, 200)) {
    add("credit is missing or longer than 200 characters")
  }
  if (!Object.hasOwn(LICENSES, item?.license ?? "")) {
    add(`license must be one of: ${Object.keys(LICENSES).join(", ")}`)
  }
  if (!isHttps(item?.licenseUrl)) {
    add("licenseUrl must be an https address")
  }
  if (!isHttps(item?.source)) {
    add("source must be an https address (the page the picture came from)")
  }
  if (!DATE.test(item?.addedOn ?? "")) {
    add("addedOn must be a date like 2026-12-18")
  }
  if (item?.kind === "depth") {
    checkDepth(item).forEach(add)
  }
  return problems
}

/** Every problem in the catalog; an empty list means it can be published */
export function checkCatalog({ collections, items }) {
  const problems = checkCollections(collections)
  if (!Array.isArray(items)) {
    return [...problems, "items.json must be a list"]
  }
  const collectionIds = new Set(
    (Array.isArray(collections) ? collections : []).map(({ id }) => id)
  )
  const seen = new Set()
  for (const [index, item] of items.entries()) {
    const where = `item ${index + 1} (${item?.id ?? "no id"})`
    for (const problem of checkItem(item, collectionIds)) {
      problems.push(`${where}: ${problem}`)
    }
    if (seen.has(item?.id)) {
      problems.push(`${where}: id is used twice`)
    }
    seen.add(item?.id)
  }
  return problems
}

/** Depth pictures whose cutout file is missing, as readable sentences */
export async function checkMasks(dir, items) {
  const problems = []
  for (const { id } of items.filter(({ kind }) => kind === "depth")) {
    try {
      await access(maskPath(dir, id))
    } catch {
      problems.push(`${id}: masks/${id}.png is missing`)
    }
  }
  return problems
}

export async function readCatalog(dir) {
  const read = async (name) =>
    JSON.parse(await readFile(join(dir, name), "utf8"))
  return {
    collections: await read("collections.json"),
    items: await read("items.json")
  }
}
