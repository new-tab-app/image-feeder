/**
 * Downloads a picture politely: one request at a time with a pause between
 * them, a clear User-Agent (Wikimedia asks for one), and patience when a
 * server says "too many requests".
 */
export const USER_AGENT =
  "MithuImageFeeder/0.1 (+https://github.com/new-tab-app/image-feeder)"
const MAX_BYTES = 80 * 1024 * 1024

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Seconds from a Retry-After header, capped so one picture can't stall a run */
function retryAfter(res, attempt) {
  const seconds = Number(res.headers.get("retry-after"))
  const fallback = 5 * 2 ** attempt
  return Math.min(
    Number.isFinite(seconds) && seconds > 0 ? seconds : fallback,
    60
  )
}

export function createDownloader({
  fetchImpl = fetch,
  sleep = wait,
  gapMs = 1500,
  retries = 3,
  maxBytes = MAX_BYTES
} = {}) {
  let last = 0

  async function once(url) {
    const pause = last + gapMs - Date.now()
    if (pause > 0) {
      await sleep(pause)
    }
    last = Date.now()
    return fetchImpl(url, {
      headers: { "User-Agent": USER_AGENT },
      redirect: "follow",
      signal: AbortSignal.timeout(120_000)
    })
  }

  /** The picture's bytes; throws with a readable reason when it can't */
  return async function download(url) {
    for (let attempt = 0; ; attempt += 1) {
      const res = await once(url)
      if ((res.status === 429 || res.status >= 500) && attempt < retries) {
        await sleep(retryAfter(res, attempt) * 1000)
        continue
      }
      if (!res.ok) {
        throw new Error(`${res.status} from ${url}`)
      }
      const type = res.headers.get("content-type") ?? ""
      if (!type.startsWith("image/")) {
        throw new Error(`${url} is not a picture (${type || "no type"})`)
      }
      const length = Number(res.headers.get("content-length"))
      if (length > maxBytes) {
        throw new Error(`${url} is larger than ${maxBytes} bytes`)
      }
      const bytes = Buffer.from(await res.arrayBuffer())
      if (bytes.length > maxBytes) {
        throw new Error(`${url} is larger than ${maxBytes} bytes`)
      }
      return bytes
    }
  }
}
