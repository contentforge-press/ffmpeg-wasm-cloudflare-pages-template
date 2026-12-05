# Self-hosting ffmpeg.wasm on Cloudflare Pages (25 MiB limit workaround)

**The problem:** `@ffmpeg/core@0.12.6` ships a **30.64 MB** `ffmpeg-core.wasm`. Cloudflare Pages
refuses any single file above **25 MiB**, so a straight upload of `public/ffmpeg/` fails and the tool
breaks on first use.

**The fix in one sentence:** store the wasm **gzipped** (9.71 MB), let the browser inflate it with
`DecompressionStream`, and hand ffmpeg a blob URL — no R2 bucket, no paid plan, no third-party CDN.

This repo is the extracted, framework-agnostic version of the technique running in production on
[LocalClip](https://localclip.pixharvest.com) (a browser-only video compressor). MIT.

---

## Numbers, measured

| | bytes | note |
| --- | --- | --- |
| `ffmpeg-core.wasm` | 32,129,114 (30.64 MB) | **over** the 25 MiB per-file limit |
| `ffmpeg-core.wasm.gz` (`gzip -9`) | 10,188,389 (9.71 MB) | what actually ships |
| `ffmpeg-core.js` | 114,673 | unchanged, still needed |
| gunzip in Chromium (cloud vCPU) | **199 ms** | `DecompressionStream('gzip')` |
| `ffmpeg.load()` after that | 166 ms | single-thread core, no COOP/COEP |

Compression ratio is ~3.15:1. For a visitor the download is **smaller** than pulling the uncompressed
wasm from a CDN, and it comes from your own origin, so no CDN can rate-limit, geo-block or 404 it.

## Why not the obvious alternatives

- **Keep using unpkg/jsDelivr** — works until the CDN blocks a region, rate-limits you, or the version
  disappears. Then a paying customer's first click fails and you cannot fix it from your side.
- **R2 + custom domain** — correct long-term, but needs a billing profile; not always available for a
  side project, and it adds a second origin to configure.
- **Split the wasm** — Emscripten does not support loading a split core from multiple files here.
- **Pages Functions** — same 25 MiB asset limit applies to what you upload.

## How it works

1. `scripts/fetch-core.sh` downloads the UMD core, gzips the wasm, prints sizes and warns if the
   result is still over 25 MiB.
2. Ship `public/ffmpeg/ffmpeg-core.js` and `public/ffmpeg/ffmpeg-core.wasm.gz`.
3. At runtime `load-ffmpeg-core.ts`:
   - fetches the `.gz` with `cache: "force-cache"`,
   - pipes it through `DecompressionStream("gzip")`,
   - checks the first four bytes are `\0asm` (refuse to boot a corrupt core),
   - wraps the result in a `Blob` with type `application/wasm` and passes its object URL as `wasmURL`.
4. If anything fails (old browser without `DecompressionStream`, deploy raced the upload), it falls
   back to the CDNs — behaviour identical to before, so this is strictly an improvement.

## Use it

```bash
git clone https://github.com/contentforge-press/ffmpeg-wasm-cloudflare-pages-template
cd ffmpeg-wasm-cloudflare-pages-template
bash scripts/fetch-core.sh public/ffmpeg        # downloads + gzips + reports sizes
cp load-ffmpeg-core.ts src/lib/                  # or wherever your loader lives
```

```ts
import { getFFmpeg } from "./load-ffmpeg-core";

const ffmpeg = await getFFmpeg();          // loads from /ffmpeg/, falls back to CDN
await ffmpeg.exec(["-i", "in.mp4", "-c:v", "libx264", "-crf", "28", "out.mp4"]);
```

Framework notes: the module has no framework dependencies. On Next.js with `output: "export"`, put the
two files under `public/ffmpeg/` so they are copied verbatim into `out/`. Set a long cache header for
that path (`/ffmpeg/*` → `Cache-Control: public, max-age=604800` in `_headers`).

## Run the demo locally

```bash
bash scripts/fetch-core.sh example/ffmpeg    # gzipped core
bash scripts/fetch-libs.sh example/vendor    # ffmpeg.wasm UMD runtime
cd example && python3 -m http.server 8080
# open http://localhost:8080 — it encodes a 1s test clip and prints ffmpeg's version
```

**Gotcha worth knowing:** the UMD runtime spawns a Worker from a script URL resolved relative to
`ffmpeg.js`. Browsers refuse cross-origin workers, so `ffmpeg.js`, `814.ffmpeg.js` and `util.js` must
be same-origin with the page. Loading the runtime straight from unpkg *looks* fine and then fails with
`Failed to construct 'Worker': ... cannot be accessed from origin`. That is why `fetch-libs.sh` copies
them locally instead of using a `<script src="https://unpkg.com/...">` tag.

## Slow origins are a real failure mode

A self-hosted core removes the CDN dependency, but it also puts 9.7MB on **your** origin's peering.
On a congested mobile network that can crawl (measured here: a GitHub Pages copy of the same file took
131s from one network, versus 154ms to inflate once it arrived). The loader therefore gives the
self-hosted path a **12s budget** and falls back to a CDN if it is not done by then — the user gets a
working tool either way:

```ts
const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), 12_000);
const res = await fetch(url, { cache: "force-cache", signal: controller.signal });
```

Tune the number to your audience; do not remove it.

## Caveats you should know before shipping this

- **Single-thread only.** This template uses the UMD single-thread core, so no `SharedArrayBuffer`
  and no `COOP`/`COEP` headers. That is a feature: cross-origin isolation breaks third-party embeds.
  If you switch to the multi-thread core you must add those headers and accept the collateral damage.
- **`DecompressionStream` support:** Chrome 80+, Edge 80+, Safari 16.4+, Firefox 113+. Older browsers
  fall back to the CDN path.
- **Memory:** 30.64 MB of wasm plus the inflated buffer exists twice for a moment (compressed bytes +
  ArrayBuffer). On low-end phones keep inputs small; ffmpeg.wasm is memory-bound, not CPU-bound, at
  the edges.
- **Cloudflare Pages still has a 20,000-file limit** per deployment; irrelevant here but worth knowing.
- **gzip, not brotli.** `DecompressionStream` supports `gzip`, `deflate`, `deflate-raw`; brotli would be
  ~15% smaller but is not exposed.

## Verify your deployment

```bash
curl -sI https://your.site/ffmpeg/ffmpeg-core.wasm.gz | grep -iE "content-length|content-type"
# expect 200, content-type: application/gzip, length ≈ 10,188,389
curl -s https://your.site/ffmpeg/ffmpeg-core.wasm.gz | md5sum   # compare with your local file
```

Then load the page in a browser and confirm the network panel shows **one** request to
`ffmpeg-core.wasm.gz` and no request to unpkg/jsDelivr.

## Live demo

<https://contentforge-press.github.io/ffmpeg-wasm-cloudflare-pages-template/> — the same page as
`example/`, served by GitHub Pages. It tries the self-hosted gz first and drops to the CDN fallback if
that origin is slow, which is exactly the behaviour the loader is built for.

## Live production example

[LocalClip](https://localclip.pixharvest.com) uses exactly this loader in production — video
compression, subtitle burn-in and GIF export, all in the tab, no upload.

*Disclosure: I maintain LocalClip. This repo is the technique extracted from it, not a wrapper around it.*

## License

MIT.
