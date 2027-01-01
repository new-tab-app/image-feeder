import { createHash } from "node:crypto"
import { mkdtemp, readFile, rm, stat, writeFile, mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import sharp from "sharp"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { build } from "../src/build.mjs"
import { checkCatalog, readCatalog } from "../src/catalog.mjs"
import { createDownloader } from "../src/download.mjs"

const collections = [{ id: "landscape", name: "Landscapes" }]

function item(id, overrides = {}) {
  return {
    id,
    kind: "still",
    name: `Picture ${id}`,
    collection: "landscape",
    tags: ["mist"],
    downloads: [`https://example.org/${id}.jpg`],
    credit: "Someone",
    license: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0",
    source: `https://example.org/${id}`,
    addedOn: "2026-12-18",
    ...overrides
  }
}

async function jpeg(width, height, colour) {
  return sharp({
    create: { width, height, channels: 3, background: colour }
  })
    .jpeg()
    .toBuffer()
}

let dir
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "image-feeder-"))
  await mkdir(join(dir, "catalog"))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

async function writeCatalog(items) {
  await writeFile(
    join(dir, "catalog", "collections.json"),
    JSON.stringify(collections)
  )
  await writeFile(join(dir, "catalog", "items.json"), JSON.stringify(items))
}

function run(download) {
  return build({
    catalogDir: join(dir, "catalog"),
    outDir: join(dir, "site"),
    download,
    now: new Date("2026-12-18T00:00:00Z"),
    log: () => {},
    warn: () => {}
  })
}

describe("the real catalog", () => {
  it("has no problems", async () => {
    const catalog = await readCatalog(
      new URL("../catalog", import.meta.url).pathname
    )
    expect(checkCatalog(catalog)).toEqual([])
    expect(catalog.items.length).toBeGreaterThanOrEqual(100)
  })
})

describe("checkCatalog", () => {
  it("names each broken field", () => {
    const problems = checkCatalog({
      collections,
      items: [
        item("ok"),
        item("ok"),
        item("Bad Id", {
          kind: "gif",
          collection: "sea",
          license: "All rights reserved",
          downloads: ["http://insecure.example/x.jpg"],
          addedOn: "yesterday"
        })
      ]
    })
    const text = problems.join("\n")
    expect(text).toMatch(/item 2 \(ok\): id is used twice/)
    expect(text).toMatch(/id must be lowercase/)
    expect(text).toMatch(/kind must be one of/)
    expect(text).toMatch(/collection "sea"/)
    expect(text).toMatch(/license must be one of/)
    expect(text).toMatch(/downloads must list/)
    expect(text).toMatch(/addedOn must be a date/)
  })
})

describe("build", () => {
  it("publishes three sizes, the facts and credits of each picture", async () => {
    await writeCatalog([item("red"), item("blue")])
    const pictures = {
      "https://example.org/red.jpg": await jpeg(3000, 2000, "#c00000"),
      "https://example.org/blue.jpg": await jpeg(2000, 1200, "#0000c0")
    }
    const catalog = await run(async (url) => pictures[url])

    expect(catalog.version).toBe(1)
    // The exact file the extension expects (its SHA-256 is pinned there)
    const model = await readFile(join(dir, "site", "models", "cutout-v1.bin"))
    expect(createHash("sha256").update(model).digest("hex")).toBe(
      "e3c705f595ddbb0a65804691f73857bd81aeaf8cf66008e85ab56184454bb2f1"
    )
    expect(catalog.items.map(({ id }) => id)).toEqual(["red", "blue"])
    const [red, blue] = catalog.items
    expect(red).toMatchObject({
      width: 2560,
      height: 1707,
      files: {
        thumb: "images/red/thumb.webp",
        medium: "images/red/medium.webp",
        full: "images/red/full.webp"
      },
      attribution: { credit: "Someone", license: "CC BY 4.0" }
    })
    expect(red.color).toMatch(/^#[c-d][0-9a-f]0{2}0{2}$/)
    expect(red.luminance).toBeLessThan(0.4)
    // never enlarged
    expect(blue.width).toBe(2000)
    const thumb = await sharp(join(dir, "site", red.files.thumb)).metadata()
    expect(thumb).toMatchObject({ width: 480, format: "webp" })

    const published = JSON.parse(
      await readFile(join(dir, "site", "catalog.json"), "utf8")
    )
    expect(published).toEqual(catalog)
    const page = await readFile(join(dir, "site", "index.html"), "utf8")
    expect(page).toContain("Picture red")
  })

  it("reuses built pictures and only downloads new ones", async () => {
    await writeCatalog([item("red")])
    const picture = await jpeg(2000, 1200, "#c00000")
    const asked = []
    const download = async (url) => {
      asked.push(url)
      return picture
    }
    await run(download)
    await writeCatalog([item("red"), item("green")])
    await run(download)
    expect(asked).toEqual([
      "https://example.org/red.jpg",
      "https://example.org/green.jpg"
    ])
  })

  it("falls back to the next download, and leaves out pictures that fail", async () => {
    await writeCatalog([
      item("fallback", {
        downloads: [
          "https://example.org/huge.tif",
          "https://example.org/ok.jpg"
        ]
      }),
      item("tiny"),
      item("broken")
    ])
    const ok = await jpeg(1920, 1280, "#20a040")
    const tiny = await jpeg(800, 600, "#ffffff")
    const catalog = await run(async (url) => {
      if (url.endsWith("ok.jpg")) return ok
      if (url.endsWith("tiny.jpg")) return tiny
      throw new Error("429 from server")
    })
    expect(catalog.items.map(({ id }) => id)).toEqual(["fallback"])
  })

  it("keeps the last good files when a changed download fails", async () => {
    await writeCatalog([item("red")])
    await run(async () => jpeg(2000, 1200, "#c00000"))
    await writeCatalog([
      item("red", { downloads: ["https://example.org/moved.jpg"] })
    ])
    const catalog = await run(async () => {
      throw new Error("404")
    })
    expect(catalog.items.map(({ id }) => id)).toEqual(["red"])
  })

  it("removes pictures taken out of the catalog", async () => {
    await writeCatalog([item("red"), item("gone")])
    await run(async () => jpeg(2000, 1200, "#c00000"))
    await writeCatalog([item("red")])
    await run(async () => jpeg(2000, 1200, "#c00000"))
    await expect(stat(join(dir, "site", "images", "gone"))).rejects.toThrow()
  })

  it("refuses to publish a catalog with problems", async () => {
    await writeCatalog([item("red", { license: "Unknown" })])
    await expect(run(async () => Buffer.alloc(0))).rejects.toThrow(
      /license must be one of/
    )
  })
})

describe("depth pictures", () => {
  const crop = { left: 0.1, top: 0, width: 0.8, height: 0.9 }
  const depth = (overrides = {}) =>
    item("depth-hill", { kind: "depth", crop, peak: 0.5, ...overrides })

  /** Blue sky over a red hill, meeting halfway down the crop */
  async function photo() {
    const hill = await sharp({
      create: { width: 2400, height: 660, channels: 3, background: "#c00000" }
    })
      .png()
      .toBuffer()
    return sharp({
      create: { width: 2400, height: 1200, channels: 3, background: "#4080ff" }
    })
      .composite([{ input: hill, left: 0, top: 540 }])
      .png()
      .toBuffer()
  }

  async function writeMask(top) {
    await mkdir(join(dir, "catalog", "masks"), { recursive: true })
    await sharp({
      create: { width: 2560, height: 1440, channels: 3, background: "#000000" }
    })
      .composite([
        {
          input: {
            create: {
              width: 2560,
              height: 1440 - top,
              channels: 3,
              background: "#ffffff"
            }
          },
          left: 0,
          top
        }
      ])
      .png()
      .toFile(join(dir, "catalog", "masks", "depth-hill.png"))
  }

  it("publishes the crop and a cutout that lines up with it", async () => {
    await writeCatalog([depth()])
    await writeMask(720)
    const picture = await photo()
    const { items } = await run(async () => picture)
    expect(items[0]).toMatchObject({
      kind: "depth",
      width: 1920,
      height: 1080,
      peak: 0.5,
      files: {
        full: "images/depth-hill/full.webp",
        foreground: "images/depth-hill/foreground.webp",
        foregroundMedium: "images/depth-hill/foreground-medium.webp"
      }
    })
    const { data, info } = await sharp(
      join(dir, "site", items[0].files.foreground)
    )
      .raw()
      .toBuffer({ resolveWithObject: true })
    expect(info).toMatchObject({ width: 1920, height: 1080, channels: 4 })
    const pixel = (y) => [
      ...data.subarray((y * 1920 + 960) * 4, (y * 1920 + 960) * 4 + 4)
    ]
    expect(pixel(400)[3]).toBe(0)
    expect(pixel(650)[3]).toBe(255)
    expect(pixel(650)[0]).toBeGreaterThan(170)
    // no sky colour is left on the edge of the cutout
    for (let y = 530; y < 550; y += 1) {
      const [, , blue, alpha] = pixel(y)
      if (alpha > 20) expect(blue).toBeLessThan(40)
    }
    const medium = await sharp(
      join(dir, "site", items[0].files.foregroundMedium)
    ).metadata()
    expect(medium).toMatchObject({ width: 1600, height: 900 })
  })

  it("is rebuilt when its cutout changes, and only then", async () => {
    await writeCatalog([depth()])
    await writeMask(720)
    const picture = await photo()
    let downloads = 0
    const download = async () => {
      downloads += 1
      return picture
    }
    await run(download)
    await run(download)
    expect(downloads).toBe(1)
    await writeMask(700)
    await run(download)
    expect(downloads).toBe(2)
  })

  it("needs a crop inside the picture, a peak and a cutout", async () => {
    const text = checkCatalog({
      collections,
      items: [depth({ crop: { ...crop, left: 0.5 }, peak: 2 })]
    }).join("\n")
    expect(text).toMatch(/crop must be/)
    expect(text).toMatch(/peak must be/)
    await writeCatalog([depth()])
    await expect(run(async () => photo())).rejects.toThrow(
      /masks\/depth-hill.png is missing/
    )
  })
})

describe("createDownloader", () => {
  function response(status, { type = "image/jpeg", retryAfter } = {}) {
    const headers = new Headers({ "content-type": type })
    if (retryAfter) headers.set("retry-after", retryAfter)
    return new Response(status === 200 ? new Uint8Array([1, 2, 3]) : "no", {
      status,
      headers
    })
  }

  it("waits and retries when the server says too many requests", async () => {
    const replies = [response(429, { retryAfter: "7" }), response(200)]
    const slept = []
    const download = createDownloader({
      fetchImpl: async () => replies.shift(),
      sleep: async (ms) => slept.push(ms),
      gapMs: 0
    })
    expect([...(await download("https://example.org/a.jpg"))]).toEqual([
      1, 2, 3
    ])
    expect(slept).toContain(7000)
  })

  it("rejects pages that aren't pictures", async () => {
    const download = createDownloader({
      fetchImpl: async () => response(200, { type: "text/html" }),
      gapMs: 0
    })
    await expect(download("https://example.org/a.jpg")).rejects.toThrow(
      /not a picture/
    )
  })

  it("sends a User-Agent that names the project", async () => {
    let headers
    const download = createDownloader({
      fetchImpl: async (_url, init) => {
        headers = init.headers
        return response(200)
      },
      gapMs: 0
    })
    await download("https://example.org/a.jpg")
    expect(headers["User-Agent"]).toMatch(/image-feeder/)
  })
})
