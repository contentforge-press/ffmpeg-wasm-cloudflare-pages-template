/**
 * Load ffmpeg.wasm from your own origin, with the core wasm shipped gzipped.
 *
 * Why: @ffmpeg/core's wasm is 30.64 MB, and Cloudflare Pages (like most static
 * hosts with a 25 MiB per-file cap) refuses it. Gzipped it is 9.71 MB, and the
 * browser can inflate it with DecompressionStream before ffmpeg ever sees it.
 *
 * Fallback order: self-hosted gz -> unpkg -> jsDelivr. A failure in the first
 * path must never make the product worse than it was before.
 */
import { FFmpeg } from "@ffmpeg/ffmpeg";

/**
 * The three-line version of @ffmpeg/util's toBlobURL. Kept local on purpose:
 * fewer moving parts, and the UMD build of @ffmpeg/util trips over `exports`
 * in a plain <script> tag, which is exactly how the demo loads it.
 */
async function toBlobURL(url: string, mime: string): Promise<string> {
  const buf = await (await fetch(url)).arrayBuffer();
  return URL.createObjectURL(new Blob([buf], { type: mime }));
}

const CORE_VERSION = "0.12.6";
const SELF_HOSTED_CORE = "/ffmpeg";

/**
 * A self-hosted core is the right default, but a slow origin must not become a
 * broken product: on a congested mobile network the 9.7MB transfer can crawl.
 * Give it a bounded budget, then fall back to a CDN that has better peering.
 */
const SELF_HOSTED_TIMEOUT_MS = 12_000;

const CDN_FALLBACKS = [
  `https://unpkg.com/@ffmpeg/core@${CORE_VERSION}/dist/umd`,
  `https://cdn.jsdelivr.net/npm/@ffmpeg/core@${CORE_VERSION}/dist/umd`,
];

let instance: FFmpeg | null = null;
let loading: Promise<FFmpeg> | null = null;
let progressSink: ((ratio: number) => void) | null = null;

export function onProgress(fn: (ratio: number) => void) {
  progressSink = fn;
}

export function isReady(): boolean {
  return Boolean(instance?.loaded);
}

/**
 * Inflate the gzipped core and sanity-check it before handing it to ffmpeg.
 *
 * The timeout is applied to the *whole* transfer, not just the response headers:
 * a slow origin can hand you headers immediately and then dribble the body for
 * minutes, which looks like a hang to the user.
 */
async function inflateCoreGz(url: string, timeoutMs = SELF_HOSTED_TIMEOUT_MS): Promise<Blob> {
  const work = (async () => {
    const res = await fetch(url, { cache: "force-cache" });
    if (!res.ok || !res.body) throw new Error(`core gz ${res.status}`);

    const DS = (globalThis as unknown as { DecompressionStream?: typeof DecompressionStream })
      .DecompressionStream;
    if (!DS) throw new Error("DecompressionStream unavailable");

    const buf = await new Response(res.body.pipeThrough(new DS("gzip"))).arrayBuffer();
    const head = new Uint8Array(buf.slice(0, 4));
    // "\0asm" — a corrupt core produces random failures minutes later, so refuse early.
    if (head[0] !== 0x00 || head[1] !== 0x61 || head[2] !== 0x73 || head[3] !== 0x6d) {
      throw new Error("bad wasm magic");
    }
    return new Blob([buf], { type: "application/wasm" });
  })();

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`core timed out after ${timeoutMs}ms`)), timeoutMs);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function getFFmpeg(): Promise<FFmpeg> {
  if (instance) return Promise.resolve(instance);
  if (loading) return loading;

  loading = (async () => {
    const boot = async (load: (ffmpeg: FFmpeg) => Promise<void>) => {
      const ffmpeg = new FFmpeg();
      ffmpeg.on("progress", ({ progress }) => progressSink?.(Math.min(1, Math.max(0, progress))));
      await load(ffmpeg);
      instance = ffmpeg;
      return ffmpeg;
    };

    const loadSelfHosted = async (ffmpeg: FFmpeg) => {
      const [coreURL, wasm] = await Promise.all([
        toBlobURL(`${SELF_HOSTED_CORE}/ffmpeg-core.js`, "text/javascript"),
        inflateCoreGz(`${SELF_HOSTED_CORE}/ffmpeg-core.wasm.gz`),
      ]);
      await ffmpeg.load({ coreURL, wasmURL: URL.createObjectURL(wasm) });
    };

    try {
      return await boot(loadSelfHosted);
    } catch {
      // Old browser, or a deploy that raced the upload.
    }

    for (const base of CDN_FALLBACKS) {
      try {
        return await boot(async (ffmpeg) => {
          await ffmpeg.load({
            coreURL: await toBlobURL(`${base}/ffmpeg-core.js`, "text/javascript"),
            wasmURL: await toBlobURL(`${base}/ffmpeg-core.wasm`, "application/wasm"),
          });
        });
      } catch {
        /* next mirror */
      }
    }

    throw new Error("Could not load the ffmpeg core from this origin or either CDN.");
  })().catch((err) => {
    loading = null; // a failed first load must not poison later attempts
    throw err;
  });

  return loading;
}
