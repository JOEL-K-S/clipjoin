# ClipJoin — Developer Onboarding, Architecture & Ideas Brief

**Live Production App:** https://clipjoin-video.vercel.app/  
**GitHub Repository:** `JOEL-K-S/clipjoin` (`main` branch)  
**Vercel Project:** `clipjoin` (`prj_nan0LW2Bo0K0OWkVuZohedOmxenU`, Production Public / Preview Protected)

---

## 1. Product Vision & Chat Evolution

ClipJoin started from a clear workflow problem: **joining an Intro, a long 2-hour+ multi-GB Main video, and an Outro in exact order without scrubbing/previewing timelines, without uploading multi-GB files, and without requiring users to install FFmpeg or Python locally.**

### Key Decisions & Ideas Across Sessions

1. **Preview-Free, Zero-Upload Architecture:**
   - Instead of loading multi-GB files into RAM or decoding video previews, ClipJoin reads container headers lazily using Mediabunny's `BlobSource` (`file.slice()`).
   - Uses Chrome/Edge's File System Access API (`showSaveFilePicker`) + Mediabunny `StreamTarget` to stream gigabytes directly onto disk chunk-by-chunk, falling back to `BufferTarget` + Blob download on browsers without `showSaveFilePicker`.

2. **Hybrid Auto Mixing (`Lossless Copy` vs `Hardware WebCodecs Re-encode`):**
   - When clips share matching codecs, profiles, SPS/PPS headers (`videoDescriptionHex`), dimensions, FPS, and audio settings, **Auto** mode performs instant **lossless packet copy** at disk speed.
   - When formats differ, **Auto** (or **Re-encode**) decodes and re-encodes via browser **WebCodecs** (`VideoSampleSink` / `VideoSampleSource` + pure-TS audio resampler).

3. **Apple HIG Redesign & Offline-First PWA:**
   - Redesigned into an Apple Human Interface Guidelines Light & Dark workspace with `vite-plugin-pwa` (Workbox service worker precache) so the app installs as a desktop/mobile PWA and runs **100% offline**.

4. **5 Core Competitive Upgrades:**
   - **Screen Wake Lock** (`navigator.wakeLock.request('screen')`) during long exports + visible `Screen Awake` indicator.
   - **Saved Default Intro & Outro Handles** in IndexedDB (`FileSystemFileHandle` or ≤ 180 MB `File` fallback).
   - **Per-Clip Start/End Trimming** inline in the queue (works in both packet-copy and re-encode modes without a preview player).
   - **Encoding Quality Presets** (`Compact`, `Balanced`, `High`) + dynamic **Estimated Output** size readout.
   - **Dedicated Web Worker Offloading** (`src/worker.ts`) with pure-TypeScript audio resampling so UI stays responsive during multi-GB exports.

5. **Rebranding & Google Search SEO:**
   - Selected brand **ClipJoin** with title `ClipJoin — Free Offline Video Merger & Lossless Intro/Outro Joiner`, `public/robots.txt`, `public/sitemap.xml`, Open Graph/Twitter cards, semantic footer cards, JSON-LD `SoftwareApplication` schema, and public Vercel production access (`ssoProtection.deploymentType = "preview"`).

6. **Smart Profile Grouping, Normalization & FPS/CFR Fixes:**
   - Rank detected profiles by **longest total trimmed duration** (tie-broken by clip count) so short intros/outros never force re-encoding a 2-hour main clip.
   - Added **Match Main** / **Convert N Mismatched** normalization for differing short clips, **FPS mismatch detection**, and **Constant Frame Rate (CFR)** frame pacing (`Match / 30 / 60 / 24 / VFR`) with explicit `frameRate` muxer timescale metadata.
   - Added **GPU / Hardware Acceleration** probing (`prefer-hardware`, WebGPU `high-performance` adapter hints, WebGL fallback, and Windows Optimus dual-GPU guidance).

7. **Cost-Effective Telemetry & Real-World Production Bug Fixes:**
   - Added `POST /api/log` serverless function capturing client IP, geo (`country`, `region`, `city`), User-Agent, detailed stage timings, and error stacks, plus an **In-App Diagnostics Modal (`Logs`)** with JSON copy/download.
   - Filtered bot/crawler noise (`HeadlessChrome`), decoded geo headers, and added zero-dependency env-var hooks for permanent `$0/month` storage (**Upstash Redis**, **Axiom**, **Discord/Slack Error Webhook**) to bypass Vercel Hobby's ~30-minute runtime log retention limit.
   - Fixed three real bugs uncovered in production telemetry:
     1. `StreamTarget` writer-lock crash at 99% finalizing (`Cannot close a locked stream`).
     2. Prevented Worker mid-job errors from re-running an entire 10-minute mix on the main thread.
     3. Added H.264 `fullCodecString` profile matching, `normalizedTargetKey` loop prevention, and automatic `'prefer-software'` `VideoDecoder` fallback.

---

## 2. Repository Structure

```text
├── .github/workflows/ci.yml  # Build, typecheck, tests & audit on every PR and push to main
├── api/
│   ├── log.ts               # Vercel Node serverless endpoint for telemetry (sanitized GitHub issues, webhook, Upstash/Axiom)
│   └── tsconfig.json        # Strict type-check config for the API
├── public/                  # icon.svg, robots.txt, sitemap.xml
├── src/
│   ├── main.ts              # App state, queue rendering, normalize/mix orchestration, worker lifecycle
│   ├── mixer.ts             # Engine entry points: mixVideos() and normalizeClipToReference()
│   ├── engine/
│   │   ├── audio.ts         # Pure-TS PCM resampler / channel mixer and silence generator
│   │   ├── common.ts        # Shared engine helpers: target res/fps, quality, codec matching, abort, progress
│   │   ├── packetCopy.ts    # Lossless packet-copy concatenation
│   │   └── reencode.ts      # WebCodecs decode → CFR pacing → encode path
│   ├── ui/
│   │   ├── dom.ts           # Typed element lookups and status chips
│   │   ├── environment.ts   # Disk-stream / offline / GPU badges and session_start event
│   │   ├── format.ts        # Duration, size, timestamp and HTML-escape helpers
│   │   ├── icons.ts         # Inline SVG icons
│   │   ├── installPrompt.ts # PWA install button
│   │   ├── logsModal.ts     # Diagnostics (Logs) modal
│   │   ├── theme.ts         # Light/dark toggle
│   │   └── wakeLock.ts      # Screen Wake Lock during long jobs
│   ├── gpu.ts               # GPU adapter detection (WebGPU/WebGL) & hardware codec probing
│   ├── probe.ts             # Lazy header probing (BlobSource) & duration-ranked compatibility analysis
│   ├── storage.ts           # IndexedDB persistence for pinned default Intro/Outro handles/files
│   ├── styles.css           # Light/Dark design tokens & component styles
│   ├── telemetry.ts         # Diagnostics ring buffer, /api/log sync, file-name redaction
│   ├── types.ts             # Shared TypeScript types across main thread and worker
│   ├── vite-env.d.ts        # File System Access API TypeScript augmentations
│   └── worker.ts            # Dedicated Web Worker for off-thread mixing & clip normalization
├── tests/                   # Vitest unit tests (formatting, compatibility, engine helpers, redaction, API sanitizers)
├── index.html               # Semantic layout, SEO metadata, JSON-LD schema, inspector, & modals
├── package.json             # Scripts: dev, build, typecheck, test, preview
├── tsconfig.json            # Strict ES2022 bundler config for src/
├── turbo.json               # Turborepo task cache (`build` -> `dist/**`)
├── vercel.json              # Build/output config & `no-cache` header for `/sw.js`
└── vite.config.ts           # Vite + VitePWA Workbox config
```

> **Local Folder Note:** The repository folder on this workstation is still named `video-mixing` due to an open IDE handle during folder rename; GitHub remote (`JOEL-K-S/clipjoin.git`), `package.json` (`clipjoin`), Vercel project (`clipjoin`), and live domain (`clipjoin-video.vercel.app`) all use ClipJoin.

---

## 3. System Architecture & Data Flow

```mermaid
flowchart LR
  UI["Main Thread (src/main.ts)"] -->|"BlobSource header read"| Probe["src/probe.ts"]
  UI -->|"Pin Intro/Outro"| IDB["IndexedDB (src/storage.ts)"]
  UI -->|"GPU & HW Codec check"| GPU["src/gpu.ts"]
  UI -->|"start / normalize (postMessage)"| Worker["Web Worker (src/worker.ts)"]
  Worker -->|"mixVideos / normalizeClipToReference"| Mixer["src/mixer.ts"]
  Mixer -->|"Packet Copy or WebCodecs + CFR"| Target{"Output Target"}
  Target -->|"FileSystemFileHandle.createWritable()"| Disk["Direct-to-Disk StreamTarget"]
  Target -->|"Fallback (Safari/Firefox)"| Mem["BufferTarget -> Blob Download"]
  Worker -->|"progress / telemetry / done"| UI
  UI -->|"Errors, timings, fallbacks"| Tel["src/telemetry.ts"]
  Tel -->|"localStorage (offline buffer)"| Modal["Logs Modal"]
  Tel -->|"POST JSON (online)"| API["api/log.ts (Vercel Logs / Upstash / Axiom)"]
```

---

## 4. Module-by-Module Technical Guide

### UI & Entry Layer
- **[index.html](file:///c:/Users/PC/Downloads/git/video-mixing/index.html)**
  - Defines the two-column workspace (`.sequence-panel` + `.inspector-panel`), `#pinnedBar`, `#profileBar`, `#compatBanner`, `#queueList`, `#progressBox`, `#logsModal`, `#dropOverlay`, and SEO footer cards (`.info-footer`).
  - Contains canonical URL (`https://clipjoin-video.vercel.app/`), Open Graph/Twitter metadata, keywords, and `SoftwareApplication` JSON-LD.
- **[src/styles.css](file:///c:/Users/PC/Downloads/git/video-mixing/src/styles.css)**
  - Implements Light & Dark theme variables (`--bg`, `--surface`, `--surface-grouped`, `--border`, `--blue`, `--green`, `--red`, `--orange`), segmented controls, queue grid rows, inline trim drawer (`grid-column: 1 / -1`), diagnostics modal, and responsive breakpoints.
- **[src/main.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/main.ts)**
  - Manages `clips` state, `showOpenFilePicker` (with `<input type="file">` fallback preserving `FileSystemFileHandle`), drag-and-drop sequence reordering, trim parsing (`HH:MM:SS` or seconds), dynamic output size estimation (`estimateOutputBytes`), Screen Wake Lock (`acquireWakeLock` / `releaseWakeLock` + `visibilitychange` re-acquire), worker lifecycle (`runMixInWorker`, `runNormalizeInWorker`), main-thread fallback (`workerStartedWork` guard to prevent re-running mid-export failures), and the Diagnostics modal (`#logsModal`).

### Core Media Pipeline
- **[src/types.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/types.ts)**
  - Defines `MixMode`, `OutputContainer`, `TargetResolution`, `TargetFps`, `QualityPreset`, `DiffTag`, `ClipMetadata` (including `trimStart`, `trimEnd`, `fileHandle`, `normalizedTargetKey`), `ProfileSummary`, `CompatibilityReport`, `GpuCapabilities`, `MixProgress`, and `MixResult`.
- **[src/probe.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/probe.ts)**
  - `probeVideoFile(file, id, fileHandle?)`: Opens container headers lazily via `BlobSource`, extracts codec strings (`getCodecParameterString`), dimensions, average FPS (`computePacketStats(120)`), `videoDescriptionHex` (SPS/PPS config bytes), audio rate/channels, and WebCodecs decodability flags (`canDecodeVideo`, `canDecodeAudio`).
  - `analyzeCompatibility(clips)`: Groups clips into format profiles ranked by **longest total trimmed duration** (tie-broken by `clipCount`), selects the longest clip inside the dominant profile as `referenceIndex`, and produces `clipDiffs` (`Codec`, `SPS/PPS`, `Res`, `FPS`, `Audio`) and human-readable `reasons`. Flags FPS differences `> 1.0 fps` while tolerating `29.97` vs `30` NTSC differences.
- **[src/mixer.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/mixer.ts)**
  - `mixVideos(options)`: Orchestrates **Lossless Packet Copy** (`runPacketCopy`) or **WebCodecs Re-encode** (`runWebCodecsReencode`) to either `StreamTarget` (16 MB chunked disk stream) or `BufferTarget`.
    - *Important Mediabunny quirk handled:* `StreamTarget` locks and closes `FileSystemWritableFileStream` inside `output.finalize()` / `output.cancel()`. `mixer.ts` checks `!writableStream.locked` before manually closing/aborting so it never throws `Cannot close a locked stream`.
  - `runPacketCopy`: Reads metadata (`rotation`, `flip`, `frameRate`) from `clips[refIndex]`, seeks keyframes via `getKeyPacket(targetStartAbs, { verifyKeyPackets: true })` for trimmed starts, shifts timestamps monotonically, and pumps encoded video/audio packets concurrently.
  - `runWebCodecsReencode`:
    - Checks `assertClipDecodable` upfront.
    - Selects hardware-first video codec (`selectBestVideoCodec`) and attempts matching target profile (`resolveMatchingFullCodecString`) when encoding same-family codec (e.g., matching H.264 Main vs High when WebCodecs supports it).
    - Implements **Constant Frame Rate (CFR) pacing** onto a `1 / targetFps` grid (`cfrFps` passed to `output.addVideoTrack(..., { frameRate })`) and fills missing audio tracks with silent PCM samples (`createSilentSamples`) or resamples mismatched audio (`resampleAudioSample` in pure TypeScript `f32` interleaved PCM — required because `OfflineAudioContext` is unavailable in Web Workers and Mediabunny throws on mid-stream audio format changes).
    - Implements automatic **software decoder fallback** (`VideoSampleSink(..., { hardwareAcceleration: 'prefer-software' })`) inline on frame 0 (`clipFramesPushed === 0`) or across full retries inside `normalizeClipToReference`.
  - `normalizeClipToReference`: Re-encodes a single mismatched clip into a `BufferTarget` Blob matching the reference clip's dimensions, FPS, audio sample rate, and channels.
- **[src/worker.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/worker.ts)**
  - Handles `WorkerStartMessage` (`start`), `WorkerNormalizeMessage` (`normalize`), and `WorkerCancelMessage` (`cancel`).
  - Opens `saveHandle.createWritable()` inside the Worker when File System Access handle transfer succeeds.
  - Transfers output `ArrayBuffer`s cleanly (`{ transfer: [buffer] }`) on `BufferTarget` completions.
  - Binds Worker `error` and `unhandledrejection` listeners plus `onTelemetry` forwarding back to main thread.

### Hardware, Storage & Telemetry
- **[src/gpu.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/gpu.ts)**
  - `detectGpuCapabilities()`: Queries WebGPU (`requestAdapter({ powerPreference: 'high-performance' })`) with WebGL (`WEBGL_debug_renderer_info`) fallback and tests `1920x1080` `VideoEncoder.isConfigSupported(..., { hardwareAcceleration: 'prefer-hardware' })` + `navigator.mediaCapabilities.encodingInfo` (`powerEfficient`) across `['avc', 'hevc', 'vp9', 'av1']`. Sets `optimusHint` on Windows machines reporting Intel/AMD iGPUs.
  - `selectBestVideoCodec()`: Picks the first GPU-accelerated codec in preference order before falling back via Mediabunny's `getFirstEncodableVideoCodec`.
- **[src/storage.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/storage.ts)**
  - Manages IndexedDB database `video-mixing-storage` (`pinned_clips` store) for `'intro'` and `'outro'` slots, verifying/requesting read permissions on stored `FileSystemFileHandle`s (`queryPermission` / `requestPermission`) and enforcing a 180 MB cap on raw `File` fallback storage.
- **[src/telemetry.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/telemetry.ts)**
  - Binds global `window.error` & `unhandledrejection` handlers, keeps a 250-entry `localStorage` buffer (`cj-diagnostics-v1`), exports JSON diagnostics, skips server `session_start` uploads when `navigator.webdriver` is true, and posts events cleanly to `/api/log` when online.
- **[api/log.ts](file:///c:/Users/PC/Downloads/git/video-mixing/api/log.ts)**
  - Vercel Node runtime (`POST` + `GET`) extracting client IP, decoded geo (`x-vercel-ip-country`, `x-vercel-ip-country-region`, `x-vercel-ip-city`), filtering automated headless/bot `info` traffic, logging structured `[CLIPJOIN_LOG]` / `[CLIPJOIN_WARN]` / `[CLIPJOIN_ERROR]`, and optionally persisting/notifying via env vars (`UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `LOGS_ADMIN_TOKEN`, `AXIOM_TOKEN`, `AXIOM_DATASET`, `ERROR_WEBHOOK_URL`, and `GITHUB_TOKEN` / `GITHUB_REPO` for deduplicated critical-error GitHub Issues with raw IP redacted).

---

## 5. Known Constraints & Engineering Guardrails

1. **MP4 Single-`stsd` Header Limitation (`SPS/PPS` Mismatch After Matching a Short Clip):**
   - Verified in Mediabunny's `isobmff-muxer.js`: MP4 tracks freeze a single `decoderConfig` (`stsd`) from packet 1. Because browser `VideoEncoder` generates its own `SPS/PPS` bytes (`videoDescriptionHex`) that rarely match an arbitrary camera/OBS MP4 byte-for-byte, splicing a newly normalized Intro with an untouched 2-hour Main MP4 in packet-copy mode can corrupt playback at the cut. ClipJoin detects this (`SPS/PPS` diff) and guides users to full hardware re-encode or MKV.
2. **Windows Dual-GPU Laptops (Optimus — Intel/AMD + NVIDIA):**
   - Windows launches `chrome.exe` / `msedge.exe` on the integrated GPU by default. Browser JS (`powerPreference: 'high-performance'`) cannot override Windows' GPU assignment for Chromium's WebCodecs `VideoEncoder` process; users must assign **High Performance (NVIDIA)** to their browser in Windows Display → Graphics settings and fully restart the browser (`chrome://restart`).
3. **Vercel Hobby Runtime Log Retention (~30 Minutes):**
   - Standard `console.log`/`console.error` in `api/log.ts` only persists for ~30 minutes on Vercel Hobby. Configure Upstash Redis or Axiom environment variables in Vercel Project Settings for long-term search and retention.
4. **TypeScript Build Scope:**
   - `tsconfig.json` includes `src` only; verify [api/log.ts](file:///c:/Users/PC/Downloads/git/video-mixing/api/log.ts) separately when modifying server code (`npx tsc --noEmit --strict --target ES2022 --module ESNext --moduleResolution bundler --skipLibCheck api\log.ts`), alongside `npx turbo run build`.

---

## 6. Recommended Next Ideas & Developer Backlog

- [ ] **Enable Persistent Logging Keys in Vercel:** Provision free-tier Upstash Redis (`UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `LOGS_ADMIN_TOKEN`) or Axiom (`AXIOM_TOKEN`, `AXIOM_DATASET`) + optional Discord/Slack `ERROR_WEBHOOK_URL` so telemetry survives beyond 30 minutes.
- [ ] **Automated Browser E2E Suite (Playwright):** Add automated tests generating short synthetic MP4/MKV clips via FFmpeg or Mediabunny in CI, testing real Chromium Worker execution, trim offsets, IndexedDB pinned handles, and direct `WritableStream` output.
- [ ] **Batch Export Queue / Watch Folder Workflow:** Support applying saved Intro + Outro automatically across multiple selected main videos in a sequential queue (e.g., course modules or lecture recordings).
- [ ] **Hardware Decode / Encode Diagnostics Toggle:** Add an explicit UI toggle in Advanced Settings (`Auto HW / Force Software Decode`) for edge-case corrupted clips where users want software decoding immediately without waiting for frame-0 fallback.
- [ ] **Multi-Audio Track & Subtitle Preservation:** Extend `runPacketCopy` / `probeVideoFile` beyond primary video/audio tracks for multi-language MKV recordings.
- [ ] **Cleanup Workstation Naming:** Rename local `video-mixing` folder to `clipjoin` after closing active editor tabs, and update the GitHub **About → Website** sidebar field to `https://clipjoin-video.vercel.app/`.
