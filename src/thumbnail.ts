import { ALL_FORMATS, BlobSource, CanvasSink, Input } from 'mediabunny';

export type ThumbnailFormat = 'png' | 'jpeg';

/** "My Video.mp4" at 65.4 s → "My Video_00-01-05.jpg" (no colons: Windows forbids them). */
export function thumbnailFileName(clipName: string, timeSec: number, format: ThumbnailFormat): string {
  const stem = clipName.replace(/\.[^.]+$/, '') || 'frame';
  const t = Math.max(0, Math.floor(timeSec));
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${p(Math.floor(t / 3600))}-${p(Math.floor((t % 3600) / 60))}-${p(t % 60)}`;
  return `${stem}_${stamp}.${format === 'jpeg' ? 'jpg' : 'png'}`;
}

/**
 * Decode the frame shown at `timeSec` (seconds from the clip's start) at full display
 * size, with the file's rotation applied, and return it as an image.
 */
export async function grabFrame(file: File, timeSec: number, format: ThumbnailFormat): Promise<Blob> {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error(`No video track in ${file.name}`);
    if (!(await track.canDecode())) throw new Error(`This browser can't decode the video in ${file.name}`);
    const first = await track.getFirstTimestamp();
    const sink = new CanvasSink(track, { poolSize: 1 });
    const wrapped = (await sink.getCanvas(first + Math.max(0, timeSec))) ?? (await sink.getCanvas(first));
    if (!wrapped) throw new Error(`Could not read a frame at ${timeSec.toFixed(2)} s`);
    const type = format === 'jpeg' ? 'image/jpeg' : 'image/png';
    const canvas = wrapped.canvas;
    if ('convertToBlob' in canvas) return canvas.convertToBlob({ type, quality: 0.92 });
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode the image'))), type, 0.92),
    );
  } finally {
    input.dispose();
  }
}

/**
 * Small preview image for clip cards: one frame, decoded at thumbnail size
 * (never full resolution), as a JPEG blob. Returns null instead of throwing
 * when the browser cannot decode the file, so cards can fall back to an icon.
 */
export async function grabThumbnail(file: File, timeSec: number): Promise<Blob | null> {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) return null;
    const first = await track.getFirstTimestamp();
    const sink = new CanvasSink(track, { poolSize: 1, width: 360 });
    const wrapped = (await sink.getCanvas(first + Math.max(0, timeSec))) ?? (await sink.getCanvas(first));
    if (!wrapped) return null;
    const canvas = wrapped.canvas;
    if ('convertToBlob' in canvas) return await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
    return await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.8),
    );
  } catch {
    return null;
  } finally {
    input.dispose();
  }
}
