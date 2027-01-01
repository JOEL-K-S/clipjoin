# ClipJoin — Merge Videos Online Free (No Watermark, No Upload)

**Live App:** [https://clipjoin-video.vercel.app](https://clipjoin-video.vercel.app/)

**ClipJoin is a free online video merger and video joiner**: combine videos into one MP4, trim and reorder clips, convert video to MP3 or M4A, merge songs and voice notes, or add a saved intro and outro — with **no watermark, no sign-up and no upload**. Files are processed entirely on your device (phone, tablet or computer), it works offline after the first load, and portrait output is ready for Instagram Reels, YouTube Shorts and WhatsApp Status. Under the hood it is a zero-install, offline-capable web app that can also concatenate a saved **Intro** and **Outro** onto a **2-hour main video** losslessly, hosted on **Vercel** with **no Python and no FFmpeg installation required**.

**Suggested GitHub topics:** `video-merger` · `merge-videos` · `video-joiner` · `trim-video` · `extract-audio` · `no-watermark` · `offline` · `pwa` · `webcodecs` · `video-editor`

> **Optional format fallback:** if a file's container isn't readable by your browser, ClipJoin can offer (with your consent) to convert it to MP4 using [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm). The ~31 MB core is downloaded only on first use, then cached for offline use. Full re-encode inputs over 2 GB are not supported, but fixing undecodable audio (e.g. Dolby ec-3) works at any size: only the audio is converted and the video is stream-remuxed to disk untouched. `@ffmpeg/core` is GPL-2.0-or-later licensed.

## How It Works

- **Preview-Free & Zero Upload**: Reads only container headers lazily via `BlobSource` (`file.slice()`), so 2-hour multi-GB videos load in milliseconds without consuming RAM.
- **Direct-to-Disk Streaming**: Uses the browser's File System Access API (`showSaveFilePicker`) + Mediabunny `StreamTarget` to stream the output directly onto your disk chunk-by-chunk (no multi-GB memory buffer limits in Chrome/Edge).
- **Auto Smart Mode**:
  - **Lossless Packet Copy** when clips share matching codecs, resolution, and audio parameters — merges a 2-hour video at disk/stream speed with zero re-encoding.
  - **Hardware WebCodecs Re-encode** when clips have mixed resolutions, FPS, or missing audio tracks.
- **Saved Default Intro & Outro**: Pin Intro/Outro handles in IndexedDB and apply them in one click.
- **Per-Clip Start / End Trim**: Set exact start and end timestamps inline. Opening a clip's trim drawer offers an on-demand source preview (play/pause, seek, skips dropped parts); nothing is decoded until you press play.
- **Quality Presets & Size Estimate**: Choose `Compact`, `Balanced`, or `High` encoding presets with estimated output file size.
- **Background Web Worker & Screen Wake Lock**: Runs mixing off the main UI thread and keeps the display awake during long exports.
- **Privacy-Tight Error Reports**: Only errors are reported, and a report contains only the error itself plus app version/build, screen/mode, coarse browser class (e.g. "Chrome Android") and whitelisted codec/container/count context — never file names/titles, IP address, location, or any personal details. Errors that happen offline queue on the device and send when reconnected. Turn it off in Advanced → Logs.
- **Offline PWA Support**: Load ClipJoin once while online — it quietly prepares itself in the background (promptly on fast connections, in idle time on slow ones, never disturbing your work and never showing a notification) — then it runs **100% offline** on any system (Windows, macOS, Linux, ChromeOS), and a normal refresh works with no internet. On a slow connection, give the first visit a little time before going offline. Two caveats: a **hard refresh** (Ctrl+Shift+R) bypasses the service worker and still needs a connection, and **each address is separate** — a preview URL must be loaded once online before it works offline, just like the main site. The optional FFmpeg converter (~31 MB) and caption engine are cached after their first use, not on first load.

## Development & Build

Requires Node 20+ and npm 10+.

```bash
npm install
npm run dev      # Start local dev server
npm run typecheck # Type-check src/, api/ and tests/
npm test          # Run unit tests (Vitest)
npm run build    # Type-check & build production dist/ + PWA Service Worker
```

## Deploy to Vercel

1. Push this folder to GitHub and import it in [Vercel](https://vercel.com), **or** run:
   ```bash
   npx vercel --prod
   ```
2. Vercel builds `dist/` automatically using `vercel.json` (`npm run build`).
