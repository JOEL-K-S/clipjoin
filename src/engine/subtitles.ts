import { Output, TextSubtitleSource } from 'mediabunny';
import { formatVttCueBlocks, hasAnyMixCaptions, remapClipSegmentCaptions } from '../captions';
import type { ClipMetadata } from '../types';

/**
 * Streams WebVTT cues across sequential joined segments into a Mediabunny Output track.
 * Closes the track as soon as no later clip carries captions so muxers like MKV can
 * keep interleaving immediately without buffering trailing clips.
 */
export class SubtitleFeeder {
  private readonly source: TextSubtitleSource;
  private readonly clips: ClipMetadata[];
  private sentHeader = false;
  private closed = false;
  private minStartSec = 0;

  constructor(output: Output, clips: ClipMetadata[], languageCode = 'und', name = 'Captions') {
    this.clips = clips;
    this.source = new TextSubtitleSource('webvtt');
    output.addSubtitleTrack(this.source, { languageCode, name });
  }

  static createIfNeeded(output: Output, clips: ClipMetadata[], enabled = true): SubtitleFeeder | undefined {
    if (!enabled || !hasAnyMixCaptions(clips)) return undefined;
    return new SubtitleFeeder(output, clips);
  }

  async pushSegment(
    clipIndex: number,
    segStartSec: number,
    rangeStartSec: number,
    rangeEndSec: number,
  ): Promise<void> {
    if (this.closed) return;
    const clip = this.clips[clipIndex];
    if (!clip) return;

    const rangeDur = Math.max(0, rangeEndSec - rangeStartSec);
    const mapped = remapClipSegmentCaptions(
      clip.captions,
      { start: rangeStartSec, end: rangeEndSec },
      { startSec: segStartSec, endSec: segStartSec + rangeDur },
      this.minStartSec,
    );

    if (mapped.length > 0) {
      const blocks = formatVttCueBlocks(mapped);
      if (blocks) {
        this.minStartSec = mapped[mapped.length - 1].startSec;
        const chunk = this.sentHeader ? blocks : `WEBVTT\n\n${blocks}`;
        this.sentHeader = true;
        await this.source.add(chunk);
      }
    }

    if (!hasAnyMixCaptions(this.clips.slice(clipIndex + 1))) {
      await this.close();
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (!this.sentHeader) {
      await this.source.add('WEBVTT\n\n');
      this.sentHeader = true;
    }
    await this.source.close();
  }
}
