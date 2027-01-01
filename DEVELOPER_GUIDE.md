# ClipJoin — Developer Onboarding, Architecture & Ideas Brief

**Live Production App:** https://clipjoin-video.vercel.app/  
**GitHub Repository:** `JOEL-K-S/clipjoin` (`main` branch)  
**Vercel Project:** `clipjoin` (`prj_nan0LW2Bo0K0OWkVuZohedOmxenU`, Production Public / Preview Protected)

---

## 1. Product Vision & Feature Evolution

ClipJoin started from a clear workflow problem: **joining an Intro, a long 2-hour+ multi-GB Main video, and an Outro in exact order without full-file preview decoding, without uploading multi-GB files, and without requiring users to install FFmpeg or Python locally.**

### Key Decisions & Features Across Sessions

1. **Preview-Free, Zero-Upload Architecture:**
   - Reads container headers lazily using Mediabunny's `BlobSource` (`file.slice()`).
   - Uses Chrome/Edge's File System Access API (`showSaveFilePicker`) + Mediabunny `StreamTarget` to stream gigabytes directly onto disk chunk-by-chunk, falling back to `BufferTarget` + Blob download on browsers without `showSaveFilePicker`.

2. **Hybrid Mixing Engine (`copy` / `audio` / `reencode`) + In-Band H.264 Headers (`avc3`):**
   - **`copy` (Instant Lossless):** When all clips match (codecs, profiles, SPS/PPS, dimensions, FPS, audio), packets copy directly at disk speed.
   - **In-band Headers (`avc3` in MP4 / in-band SPS/PPS in MKV):** Enabled by default (`src/engine/inband.ts`) so H.264 clips whose headers differ only in `SPS/PPS` or level (such as normalized intros/outros from WebCodecs joined onto a long recording) stay lossless by injecting SPS/PPS before sync keyframes (`avc1` continues to be emitted when clips already match). Users needing strict Safari/QuickTime compatibility can uncheck it.
   - **`audio` (Lossless Video + Re-encoded Audio):** When video can copy losslessly (including via `avc3`) and only audio differs—or when **Match audio levels** or per-clip **Audio Gain/Mute** is used in Auto mode—video packets stay untouched while only audio is decoded, scaled, and re-encoded.
   - **`reencode` (Hardware WebCodecs):** Used when video properties differ (resolution, FPS, chroma/bit depth, codec), when forced, or when **Fade between clips** (`0.5 s` / `1 s`) is enabled.

3. **Interactive Trim Timeline, Multi-Part Trim, Lossless Keyframe Snap & Thumbnail Export:**
   - Multi-part keep ranges (`TrimRange[]` in `src/trimRanges.ts`, `expandClipRanges`) let users keep multiple segments of one clip.
   - Visual timeline line (`src/ui/trimTimeline.ts`) displays kept parts, draggable start/end handles (`Shift` = `10×` fine precision, `ArrowLeft`/`ArrowRight` nudging), hover timestamps, keyframe-snapped cut indicators (`losslessPartStarts` in `src/engine/keyframes.ts`), and a synced `Frame at` playhead line for `Save JPG` / `Save PNG` (`src/thumbnail.ts`).

4. **Per-Clip Audio Gain, Mute & Live Web Audio Preview:**
   - Each clip with audio supports independent `-24 dB` to `+12 dB` gain and mute (`audioGainDb`, `audioMuted`), persisted across sessions and clip normalization, and multiplied cleanly with auto-loudness gains (`ITU-R BS.1770-4` `LoudnessMeter` in `src/engine/loudness.ts`).
   - Lazy Web Audio preview player (`src/ui/audioPreview.ts`) streams from disk via `<video>` Object URL → `GainNode` → `AnalyserNode` (`Peak!` clipping alert at `>= 0.99`), syncs with the trim timeline line, skips dropped trim gaps live, and revokes Object URLs immediately on stop or export start.

5. **Workflow Upgrades (`Profiles`, `Batch`, `Restore Queue`, `YouTube Chapters`, `PWA`):**
   - **Named Profiles & File-Name Templates (`src/profiles.ts`):** Separate pinned Intro/Outro slots + custom naming templates (`{main}`, `{intro}`, `{outro}`, `{profile}`, `{date}`, `{time}`, `{clips}`).
   - **Batch Export (`src/batch.ts`):** Wraps multiple selected main videos with the active profile's saved Intro/Outro into a folder (`showDirectoryPicker`) or sequential downloads.
   - **Session Restore (`src/session.ts`):** Automatically saves queue handles/trims/audio gains to IndexedDB and offers one-click queue restoration after reload.
   - **YouTube Chapters (`src/chapters.ts`):** Builds copyable timestamp lists (`0:00 ...`) from real engine-emitted `MixSegment[]` boundaries (including keyframe-snapped offsets).
   - **Apple HIG Light/Dark Theme, Offline PWA & Screen Wake Lock:** Works 100% offline via `vite-plugin-pwa` Workbox precache.

6. **Simple / Advanced Interface Mode & Mobile UX:**
   - Segmented `Simple | Advanced` toggle (`src/ui/viewMode.ts`) in the top bar: defaults to **Simple** on mobile (`≤ 920px`) and **Advanced** on desktop unless changed manually.
   - **Simple view** runs clean Full Auto defaults (`auto`, `mp4`, `avc3` on, `high` quality, no fade/loudness surprises), replaces technical codec warnings with calm single-line status, anchors a sticky frosted bottom Merge bar on mobile, and tucks per-clip Audio Play/Gain inside the clip's Trim drawer (with `32px` invisible finger hit areas on timeline handles and `16px` mobile inputs to prevent iOS Safari zoom).
   - **Advanced view** exposes all status chips, profiles/pins, compatibility diffs, `Match Main` / `Convert Mismatched`, inline per-clip Play/Gain controls, Mixing Mode, Container, `avc3`, Fades, Naming Templates, Batch export, and Diagnostics/Logs.

7. **Privacy-Safe Diagnostics & Error-Only Vercel Sync:**
   - Detailed client/worker logs cover probing, `export_plan_selected`, `packet_copy_clip_done` / `packet_copy_done`, `encode_clip_done` / `encode_done`, `export_finalize_done`, `batch_item_done`, `export_preflight_blocked`, fallbacks, and errors—viewable/exportable locally in the **Logs** modal (`src/ui/logsModal.ts`).
   - **Only `level === 'error'` entries** are uploaded to `/api/log` (enforced in both `src/telemetry.ts` and `api/log.ts`), and only in the privacy-tight shape built by `src/errorReport.ts`: the scrubbed error (name/message/stack/source), app version/build, screen + UI mode + output kind, coarse browser/OS class, and whitelisted numeric/enum context (codec, container, dimensions, counts; file size/duration bucketed). **Never collected:** file names/titles (scrubbed client- and server-side, incl. audio extensions, folder paths, file:// and query-string URLs, token-like strings), IP address, geo, referer, full user-agent, or session id — the server does not read IP/geo/referer headers at all and re-scrubs/re-whitelists every payload (defense in depth). Errors while offline queue in localStorage (cap 50, deduped by fingerprint with occurrence counts, exponential backoff) and flush on reconnect/startup, respecting the opt-out toggle and Global Privacy Control at flush time.
   - **Reading errors:** with `GITHUB_TOKEN` set in Vercel, each distinct error opens/updates a deduplicated `auto-error` GitHub issue (max 15 open, max 25 occurrence comments each). Optional retention beyond that: `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` (keeps the latest 1000 error reports in `clipjoin:errors`; read via `GET /api/log?list=errors` with the `x-logs-token: $LOGS_ADMIN_TOKEN` header), `AXIOM_TOKEN`/`AXIOM_DATASET`, or `ERROR_WEBHOOK_URL`. All backends receive the same privacy-tight entry. No env vars are required for the endpoint itself to accept reports (they still land in Vercel runtime logs).

---

## 2. Repository Structure

```text
├── .github/workflows/ci.yml    # Typecheck (src/api/tests), Vitest, Vite build & npm audit on PRs and main
├── api/
│   ├── log.ts                  # Vercel Node serverless endpoint (privacy-tight error-only telemetry, GitHub issues, webhook, Upstash/Axiom)
│   └── tsconfig.json           # Strict TypeScript config for api/
├── public/                     # icon.svg, robots.txt, sitemap.xml
├── src/
│   ├── main.ts                 # UI state, Simple/Advanced mode, queue rendering, mix/normalize/batch orchestration
│   ├── mixer.ts                # Core orchestration: mixVideos() and normalizeClipToReference()
│   ├── batch.ts                # Batch job builder & case-insensitive unique filename helper
│   ├── chapters.ts             # YouTube chapter builder from actual exported MixSegment timelines
│   ├── gpu.ts                  # GPU adapter detection (WebGPU/WebGL) & hardware codec probing
│   ├── probe.ts                # Lazy BlobSource header probe & duration-ranked compatibility analysis
│   ├── profiles.ts             # Named intro/outro profiles & output naming template engine
│   ├── session.ts              # Queue session serialization & trim/audio-gain restore clamping
│   ├── storage.ts              # IndexedDB persistence for pinned slots & restored session entries
│   ├── styles.css              # Light/Dark HIG tokens, trim timeline, gain slider & responsive mobile layout
│   ├── telemetry.ts            # Local ring buffer (250 entries), privacy-tight error reports + offline queue
│   ├── thumbnail.ts            # Full-res rotated frame extraction (Save JPG / Save PNG via CanvasSink)
│   ├── trimRanges.ts           # Multi-part TrimRange clamping, normalization, expansion & suggestions
│   ├── types.ts                # Shared TypeScript types across UI, engine, and Web Worker
│   ├── vite-env.d.ts           # File System Access API TypeScript augmentations
│   ├── worker.ts               # Dedicated Web Worker for off-thread mix & normalize jobs
│   ├── engine/
│   │   ├── audio.ts            # Pure-TS PCM f32 resampler, channel mapper & silent-sample generator
│   │   ├── common.ts           # Shared target res/fps/quality/codec matching, abort & progress helpers
│   │   ├── fade.ts             # Linear clip boundary fade envelopes & fade-zone detection
│   │   ├── inband.ts           # avcC/SPS parser, inbandMismatch checks, avc3 config & NAL rewriting
│   │   ├── keyframes.ts        # Keyframe index lookup for lossless trim snap previews
│   │   ├── loudness.ts         # ITU-R BS.1770-4 K-weighted LoudnessMeter & windowed measurement
│   │   ├── packetCopy.ts       # Packet-copy muxer (pure copy, in-band SPS/PPS injection, audio re-encode)
│   │   ├── preflight.ts        # Plan selection (copy/audio/reencode), preflight checks & dB gain helpers
│   │   └── reencode.ts         # WebCodecs decode -> CFR pacing / fades / gain -> encode pipeline
│   └── ui/
│       ├── audioPreview.ts     # Web Audio API GainNode/AnalyserNode preview synced with trim ranges
│       ├── dom.ts              # Typed DOM lookups & status chip updater
│       ├── environment.ts      # Disk-stream / offline / GPU capability badges
│       ├── format.ts           # Duration, timestamp, size, trim summary & HTML-escape helpers
│       ├── icons.ts            # Inline SF-style SVG icons
│       ├── installPrompt.ts    # PWA install banner/button handler
│       ├── logsModal.ts        # In-app Diagnostics & Timing Logs modal + error-reporting switch
│       ├── theme.ts            # Light/dark theme persistence & toggle
│       ├── trimTimeline.ts     # Interactive trim bar, multi-part drag handles, Shift fine-drag & playhead line
│       ├── viewMode.ts         # Simple vs Advanced UI default selection & Full Auto config resolution
│       └── wakeLock.ts         # Screen Wake Lock acquisition/re-acquisition during jobs
├── tests/                      # 18 Vitest suites (114 unit tests) + strict tests/tsconfig.json
│   ├── api-log.test.ts         ├── audioPreview.test.ts   ├── batch.test.ts
│   ├── chapters.test.ts        ├── compatibility.test.ts  ├── engine-common.test.ts
│   ├── fade.test.ts            ├── format.test.ts         ├── helpers.ts
│   ├── inband.test.ts          ├── loudness.test.ts       ├── preflight.test.ts
│   ├── profiles.test.ts        ├── session.test.ts        ├── telemetry.test.ts
│   ├── thumbnail.test.ts       ├── trimRanges.test.ts     ├── trimTimeline.test.ts
│   └── viewMode.test.ts
├── index.html                  # Two-mode workspace, SEO metadata, JSON-LD schema & modals
├── package.json                # Scripts: dev, build, typecheck, test, preview
├── tsconfig.json               # Strict ES2022 bundler config for src/
├── turbo.json                  # Turborepo config
├── vercel.json                 # Vercel headers (`no-cache` on `/sw.js`) & deploy config
└── vite.config.ts              # Vite + VitePWA Workbox config
```

> **Local Folder Note:** The repository folder on this workstation is named `video-mixing`; GitHub remote (`JOEL-K-S/clipjoin.git`), `package.json` (`clipjoin`), Vercel project (`clipjoin`), and live domain (`clipjoin-video.vercel.app`) all use ClipJoin.

---

## 3. System Architecture & Data Flow

```mermaid
flowchart LR
  UI["Main Thread (src/main.ts)"] -->|"BlobSource header read"| Probe["src/probe.ts"]
  UI -->|"Pin Intro/Outro & Session"| IDB["IndexedDB (src/storage.ts)"]
  UI -->|"Simple/Advanced config"| View["src/ui/viewMode.ts"]
  UI -->|"Trim line & Web Audio Gain"| Preview["trimTimeline.ts / audioPreview.ts"]
  UI -->|"start / normalize (postMessage)"| Worker["Web Worker (src/worker.ts)"]
  Worker -->|"mixVideos / normalizeClipToReference"| Mixer["src/mixer.ts"]
  Mixer -->|"Preflight & Plan (copy/audio/reencode)"| Plan["src/engine/preflight.ts"]
  Mixer -->|"copy / audio (+ optional avc3)"| Copy["src/engine/packetCopy.ts"]
  Mixer -->|"reencode (CFR / fades / gain)"| Reenc["src/engine/reencode.ts"]
  Copy & Reenc --> Target{"Output Target"}
  Target -->|"FileSystemFileHandle.createWritable()"| Disk["Direct-to-Disk StreamTarget"]
  Target -->|"Fallback (Safari/Firefox/Mobile)"| Mem["BufferTarget -> Blob Download"]
  Worker -->|"progress / telemetry / done"| UI
  UI -->|"All levels (info/warn/error)"| Modal["Local Logs Modal (src/telemetry.ts)"]
  UI -->|"level === 'error' only (privacy-tight report, offline-queued)"| API["api/log.ts (Vercel / Upstash / Axiom / GitHub)"]
```

---

## 4. Module-by-Module Technical Guide

### UI, Preview & Interface Layer
- **[index.html](file:///c:/Users/PC/Downloads/git/video-mixing/index.html) & [src/styles.css](file:///c:/Users/PC/Downloads/git/video-mixing/src/styles.css)**
  - Implements Light & Dark HIG tokens, `Simple | Advanced` view toggling (`body[data-ui='simple'] .adv-only`), frosted sticky bottom Merge dock on Simple mobile (`≤ 920px`), two-row responsive touch clip cards (`≤ 640px`), `32px` invisible finger hit areas on trim handles, and `16px` mobile inputs (no iOS auto-zoom).
- **[src/ui/viewMode.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/ui/viewMode.ts)**
  - `resolveInitialUiMode(stored, isMobileViewport)`: defaults first-time mobile visits to `'simple'` and desktop to `'advanced'`.
  - `resolveExportConfig(uiMode, adv)`: enforces clean Full Auto settings in Simple mode without overwriting stored Advanced choices.
- **[src/ui/trimTimeline.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/ui/trimTimeline.ts)**
  - Interactive timeline rail per open clip drawer with kept ranges, non-overlapping drag bounds (`clampDraggedTime`), `Shift`-drag `10×` fine scaling (`scaleDragDeltaSec`), arrow-key handle nudging, amber keyframe-snap ticks (`losslessPartStarts`), hover tooltips, and live-synced `Frame at` vertical playhead line. Updates DOM directly during drag so `renderQueue()` never steals pointer capture.
- **[src/ui/audioPreview.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/ui/audioPreview.ts)**
  - Lazy single-active player (`createAudioPreviewController`) routing `<video>` Blob URL → `GainNode` → `AnalyserNode` (`peakExceedsClipLimit` drives `Peak!` clipping indicator). Supports real-time gain changes while dragging, timeline click-to-seek, and seamless trim-gap skipping (`initialPlayTime`, `stepTrimPlayback`).
- **[src/main.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/main.ts)**
  - Coordinates `clips` state, queue drag-reorder (with capture-phase `pointerdown` guards so sliders/inputs/trim handles never trigger row drag), profile/pin controls, trim drawers, inline/drawer gain controls, normalize/mix/batch jobs, Screen Wake Lock, and YouTube chapter display.

### Compatibility, Planning & Core Media Engine
- **[src/types.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/types.ts)**
  - Defines `ClipMetadata` (including `trimStart`, `trimEnd`, `extraRanges`, `audioGainDb`, `audioMuted`, `normalizedTargetKey`), `CompatibilityReport` (including `canCopyVideo`, `audioMatches`, `inbandVideoOk`, `inbandReason`), `MixSegment`, and telemetry/progress types.
- **[src/probe.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/probe.ts)**
  - `probeVideoFile`: extracts codec parameter strings, display dimensions, average FPS, `videoDescriptionHex`, audio settings, and decodability lazily via `BlobSource`.
  - `analyzeCompatibility`: ranks profiles by total trimmed duration, selects dominant reference clip, detects diffs (`Codec`, `SPS/PPS`, `Res`, `FPS`, `Audio`), and sets `inbandVideoOk` / `inbandReason` via `inbandMismatch`.
- **[src/engine/inband.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/engine/inband.ts)**
  - Parses H.264 `avcC` and SPS (`profileIdc`, `chromaFormatIdc`, bit depths), validates in-band compatibility (`inbandMismatch`), raises `avc3` level to cover all clips (`buildInbandDescription`, `inbandCodecString`), and injects SPS/PPS before sync sample slices (`withInbandParams`) while leaving main-video delta frames zero-copy.
- **[src/engine/preflight.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/engine/preflight.ts)**
  - `chooseMixPlan`: selects `'copy'`, `'audio'`, or `'reencode'` across `mode`, `compat`, `inbandHeaders`, `matchLoudness`, `audioGain`, and `fadeSec`.
  - `preflightMix` & `describeExportPlan`: generates pre-save-dialog validation messages and export badge labels/details (stripping handled `SPS/PPS` clauses from audio mismatch messages and surfacing `inbandReason` when `avc3` cannot apply).
  - Pure gain helpers: `clipGainLinear`, `hasCustomAudioGain`, `formatGainDb` (`-24 dB` to `+12 dB`, clamped and mute-aware).
- **[src/mixer.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/mixer.ts)**, **[src/engine/packetCopy.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/engine/packetCopy.ts)**, **[src/engine/reencode.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/engine/reencode.ts)**
  - `mixVideos`: combines optional BS.1770 `computeLoudnessGains` with manual per-clip `clipGainLinear` multipliers, emits `export_plan_selected` & `export_finalize_done`, and handles `StreamTarget` lock checks safely.
  - `runPacketCopy`: copies video packets (with optional `inband` headers and multi-part keyframe seeking), either copies audio packets or re-encodes audio via `AudioSampleSource` + `resampleAudioSample` (including silent-sample generation for audio-less clips), and logs `packet_copy_clip_done` / `packet_copy_done`.
  - `runWebCodecsReencode`: handles full decode → CFR pacing / boundary fades (`fadeFactor`, `inFadeZone`) / gain scaling → hardware/software encode, inline SW decoder fallback, and logs `encode_clip_done` / `encode_done`.
  - `src/engine/exportErrors.ts`: shared failure handling for the auto-error issues — `GopTimestampGuard` shifts a GOP whose key packet steps before the previous GOP's largest timestamp (packet-copy + large-file remux), `classifyExportError` maps quota/write/decoder failures to plain-language messages with one-tap recovery in the progress sheet (different save place / download retry, software-decoder retry, on-device conversion), `storageQuotaDecision` preflights browser-storage exports (picker files never blocked), and `classifyPinSaveError` names pinned-clip save failures (quota vs private/blocked vs transient, one automatic retry in `storage.ts`).

### Workflow, Hardware, Storage & Telemetry
- **[src/trimRanges.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/trimRanges.ts)**, **[src/engine/keyframes.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/engine/keyframes.ts)**, **[src/thumbnail.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/thumbnail.ts)**: Multi-part trim normalization/expansion (`id#k`), background keyframe-start lookup, and rotated JPG/PNG frame export.
- **[src/profiles.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/profiles.ts)**, **[src/batch.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/batch.ts)**, **[src/chapters.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/chapters.ts)**, **[src/session.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/session.ts)**, **[src/storage.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/storage.ts)**: Named profiles/templates, multi-file batch mixing, YouTube chapter formatting, and IndexedDB persistence for pinned slots + restorable queues (including trims and audio gain/mute).
- **[src/gpu.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/gpu.ts)** & **[src/worker.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/worker.ts)**: GPU hardware capability detection and off-thread worker execution + telemetry forwarding.
- **[src/telemetry.ts](file:///c:/Users/PC/Downloads/git/video-mixing/src/telemetry.ts)** & **[api/log.ts](file:///c:/Users/PC/Downloads/git/video-mixing/api/log.ts)**: Local ring-buffer diagnostics (all levels, shown in **Logs** modal) with **error-only (`level === 'error'`)** syncing of privacy-tight reports (`src/errorReport.ts`: error + app version + coarse browser class + whitelisted context; no file names, IP, geo, UA, or session id) to `/api/log`, queued offline and flushed on reconnect (Vercel logs, optional Upstash Redis, Axiom, webhook, and deduplicated GitHub Issues).

---

## 5. Build, Verification & Known Constraints

1. **Commands (run from repo root):**
   - `npm test`: runs all **18 Vitest suites (114 tests)**.
   - `npm run typecheck`: checks `src/` (`tsc --noEmit`), `api/` (`tsc --noEmit -p api`), and `tests/` (`tsc --noEmit -p tests`).
   - `npm run build`: runs `npm run typecheck && vite build` (this is what CI in [.github/workflows/ci.yml](file:///c:/Users/PC/Downloads/git/video-mixing/.github/workflows/ci.yml) and Vercel execute; note `npx turbo run build` rejects `devEngines.packageManager.version: ">=10"` in `package.json`, so prefer `npm run build`).
2. **In-Band Header Player Caveat (`avc3`):**
   - `avc3` MP4 joins play reliably in Chrome, Edge, VLC, mpv, and YouTube, whereas Safari, QuickTime, and some legacy TV players handle mid-stream SPS/PPS changes poorly; users targeting those players can uncheck `"In-band headers (avc3)"` in Advanced mode.
3. **Browser Streaming Limits on Mobile / Firefox / Safari:**
   - `showSaveFilePicker` (`StreamTarget`) streams directly to disk in Chromium desktop; browsers without it fall back to in-memory `BufferTarget` + Blob download (memory-bounded on very large multi-GB files).
4. **Security Headers & CSP Rollout (`vercel.json`):** Enforcing headers ship now (`nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, COOP `same-origin`, HSTS, and a `Permissions-Policy` denying camera/mic/geolocation/etc. while allowing `screen-wake-lock=(self)`). The CSP ships as **Report-Only** first: it allows `'wasm-unsafe-eval'` (ffmpeg.wasm/transformers), `worker-src 'self' blob:`, blob: media, and Hugging Face hosts for caption-model downloads, plus a sha256 hash for the inline boot script in `index.html` (recompute the hash if that script changes, or externalize it). Before enforcing, exercise export, ffmpeg fallback, captions, and PWA install on the deployed preview and check the browser console for CSP violations (no report endpoint is configured); tighten, then rename the header to `Content-Security-Policy`. Note `style-src` still needs `'unsafe-inline'` for inline style attributes/elements.
5. **Offline Refresh (Service Worker):** The worker is registered from the inline `<head>` boot script in `index.html` (not vite-plugin-pwa's injected script, which waited for window `load` and left a gap where disconnect + refresh hit the browser's "no internet" page; `injectRegister: false` in `vite.config.ts`). **If you edit that inline script, recompute its sha256 in `vercel.json`'s CSP.** Registration timing is adaptive and fully silent (no offline-ready notification, ever — Joel's rule): fast connection + capable device registers immediately in `<head>`; slow connection / data-saver / weak device defers to idle time after load so caching never competes with first paint or media work; anything else registers on load. The decision rules live in `offlineRegistrationTiming()` in `src/offline.ts` (unit-tested) and are mirrored in the inline boot script — keep them in sync. Workbox precaches the shell + JS/CSS/workers; the navigation fallback serves `index.html` for any path except `/api/`; runtime caching covers the ffmpeg core and caption wasm (CacheFirst, first use only) plus a StaleWhileRevalidate backup for static assets. Updates are `autoUpdate` (`skipWaiting` + `clientsClaim`, `/sw.js` served `no-cache`) with a silent update check on reconnect — the app never force-reloads. Caveats to tell users: load once online (on slow connections give the first visit a little time, since caching deliberately waits for idle); a hard refresh bypasses the worker; every preview origin needs its own first online load; private/incognito windows can't keep a worker.
6. **Windows Dual-GPU Laptops (Optimus — Intel/AMD + NVIDIA):**
   - Browser JS cannot override Windows GPU assignment for Chromium's WebCodecs process; users must assign **High Performance (NVIDIA)** to their browser in Windows Display → Graphics settings and restart the browser.

---

## 6. Developer Backlog & Next Ideas

- [ ] **Split Trim Range at Playhead ("Cut Here"):** Add a one-click split button on `.trim-timeline` using `setRanges` so users can remove middle sections directly on the line instead of clicking `+ Add part`.
- [ ] **Light Single-Frame Video Scrub Preview:** Optionally show a debounced single preview thumbnail next to `.trim-timeline` when scrubbing (with `CanvasSink` fallback for MKV/HEVC tracks).
- [ ] **HEVC In-Band (`hev1`) Support:** Extend `src/engine/inband.ts` beyond H.264 (`avc3`) for matching-profile H.265 clips whose VPS/SPS/PPS headers differ.
- [ ] **Automated Browser E2E Suite (Playwright):** Synthesize short MP4/MKV fixtures in CI to exercise Worker packet copy, `avc3` joins, `GainNode` UI, mobile `Simple` mode, and `WritableStream` export end-to-end.
- [ ] **Enable Persistent Vercel Logging Env Vars:** Configure `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `LOGS_ADMIN_TOKEN`, `AXIOM_TOKEN`/`AXIOM_DATASET`, or `ERROR_WEBHOOK_URL` in Vercel for error retention beyond Hobby's ~30-minute runtime log window.
- [ ] **Multi-Audio Track & Subtitle Preservation:** Extend `runPacketCopy` / `probeVideoFile` beyond primary video/audio tracks for multi-language MKV recordings.

## Optional FFmpeg.wasm fallback

`src/engine/ffmpegFallback.ts` is loaded via dynamic `import()` only when `probeVideoFile` throws an unsupported-format error and the user confirms (see `offerFfmpegFallback` in `src/main.ts`). It mounts the file with WORKERFS, converts to H.264/AAC MP4 using the single-threaded core (no COOP/COEP headers needed), and the result goes through the normal probe/join pipeline. The core is cached at runtime by Workbox (`ffmpeg-core` cache), not precached. It also powers the decode fix for undecodable audio (Dolby ec-3/ac-3): video packets copied untouched, audio converted to AAC. That audio-fix has no 2 GB cap — for large files only the AAC track is extracted in FFmpeg and the untouched video is stream-remuxed with it to an OPFS temp file (`clipjoin-converted-*`, deleted when the clip leaves the project; stale ones swept after 24 h). A full re-encode still cannot exceed ~2 GB because its output lives in FFmpeg's in-memory filesystem.

---

## 7. SEO & AI Search (GEO)

ClipJoin competes for simple user-intent searches ("merge videos online free", "join videos no watermark", "extract audio from video"), not technical terms. Winning competitor language is plain: free, no watermark, no sign-up, no upload, 3 steps, FAQ, Reels/Shorts/WhatsApp use cases. Keep all claims honest: audio output is **MP3 by default (192 kbps stereo, surround downmixed) or M4A (AAC, keeps surround; OGG fallback)**; ClipJoin trims for WhatsApp Status but does **not** auto-split; no transitions/text overlays; very large files are device/browser dependent.

### Keyword tiers

- **Primary (world):** merge videos online free · video merger · join videos · combine videos into one · merge MP4 · video joiner · trim video online · extract audio from video · video to audio converter · merge MP3 files online · audio joiner · add intro and outro to video online free.
- **India / mobile:** merge videos for Reels / YouTube Shorts / WhatsApp Status · merge videos without app · video joiner app (no install) · Android Chrome · wedding/birthday/lecture videos · free video editor for beginners · video merger India · join WhatsApp voice messages.
- **Long-tail / AI questions:** best free tool to merge videos without watermark or upload · how to join videos on Android without app · how to extract audio from video free · tool to add intro outro to many YouTube videos · save song/voice from video · merge voice notes / podcast parts / audiobook chapters.

### Where keywords are integrated

- `index.html` head: title (61 chars), meta description (147 chars), keywords, canonical, robots (`max-image-preview:large`), OG/Twitter with `public/og-image.svg` (1200×630), `og:locale en_IN`.
- `index.html` JSON-LD `@graph`: `WebApplication` (free offer INR 0, featureList), `FAQPage` (13 Q&A incl. the AI-question phrasings), `HowTo` (3 steps). No ratings/reviews (none exist — never invent them). FAQ answers must match the visible FAQ text.
- Visible crawlable content (`.seo-content` in `index.html`): H2 + lead, 3 steps, feature/use-case cards, FAQ `<details>`. Visible below the fold on the Easy home (format) screen and in Advanced; hidden on Easy Add/Edit/Preview and in the focused editor so those screens stay one page. Brand H1 carries an sr-only keyword suffix.
- `public/llms.txt`: plain summary for AI assistants — features, how-to, privacy, formats, honest limits, Q&A in users' exact question phrasing. Linked via `<link rel="alternate" type="text/plain">`.
- `public/robots.txt`: allow all + explicit allow for GPTBot, OAI-SearchBot, ChatGPT-User, ClaudeBot, Claude-User, PerplexityBot, Perplexity-User, Google-Extended, CCBot; sitemap line. `public/sitemap.xml`: single URL, keep `lastmod` fresh on meaningful content changes.
- PWA manifest (`vite.config.ts`), `package.json` description, README title/intro: same simple keyword language. README lists suggested GitHub topics — topics can't be set from code; Joel sets them in repo Settings.
- CSP note: the JSON-LD block is a data block (`application/ld+json`), not executed script, so `script-src` and the inline boot-script hash are unaffected. Don't touch the boot script for SEO.

### Joel's manual next steps (outside code)

1. **Google Search Console**: add the property, verify (HTML tag or DNS), submit `sitemap.xml`, request indexing of `/`.
2. **Bing Webmaster Tools**: same (Bing feeds several AI search surfaces).
3. **GitHub repo**: set About description + topics from the README list; homepage URL = live app.
4. **Custom domain** (consider): a short brand domain (e.g. clipjoin.app / clipjoin.in) builds trust and click-through vs a `*.vercel.app` subdomain; keep redirects + canonical updated if adopted.
5. **Backlinks/content later**: genuine listings (Product Hunt, tool directories, India creator communities), and only then real content pages (e.g. `/merge-videos-for-reels`, `/extract-audio-from-video`) with unique helpful content — never thin doorway pages. Update sitemap + llms.txt when adding pages.
6. Re-check Search Console queries monthly; fold real query phrasing back into FAQ/llms.txt.
