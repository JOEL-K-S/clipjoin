import { ALL_FORMATS, BlobSource, EncodedPacketSink, Input } from 'mediabunny';
import { getRanges } from '../trimRanges';
import type { ClipMetadata } from '../types';

/**
 * Where lossless packet copy will really start each trim part: the keyframe at or
 * before the requested start (same lookup runPacketCopy uses). Only reads the index.
 */
export async function losslessPartStarts(clip: ClipMetadata): Promise<number[]> {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(clip.file) });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return getRanges(clip).map((r) => r.start);
    const sink = new EncodedPacketSink(track);
    const first = await track.getFirstTimestamp();
    const starts: number[] = [];
    for (const r of getRanges(clip)) {
      if (r.start <= 0.05) {
        starts.push(r.start);
        continue;
      }
      const key = await sink.getKeyPacket(first + r.start, { verifyKeyPackets: true });
      starts.push(key ? Math.max(0, key.timestamp - first) : 0);
    }
    return starts;
  } finally {
    input.dispose();
  }
}
