import { describe, expect, it } from 'vitest';
import {
  buildInbandDescription,
  hexToBytes,
  inbandCodecString,
  inbandMismatch,
  inbandParamsFromDescription,
  parseAvcC,
  parseSps,
  withInbandParams,
} from '../src/engine/inband';
import { chooseMixPlan, describeExportPlan, preflightMix, usesInbandHeaders } from '../src/engine/preflight';
import { analyzeCompatibility } from '../src/probe';
import { makeClip } from './helpers';

// Real avcC records from x264: an "OBS-like" main (High, level 3.1, 4 refs, B-frames)
// and a differently encoded intro (High, level 4.2, no B-frames), both 1280×720.
const MAIN_AVCC =
  '0164001fffe1001a6764001facd9405005bb0110000003001000000303c0f183196001000668e9386cb22cfdf8f800';
const INTRO_AVCC =
  '0164002affe1001d6764002aacb402802dd80b50202054000003000400000300f03c60ca8001000468ef09cbfdf8f800';
// High 10 (10-bit), 320×240.
const HI10_AVCC =
  '016e000cffe10019676e000ca6cd94141fb011000003000100000300140f14299601000668ebe3cb22c0fdfafa00';

function lp(nals: number[][], size = 4): Uint8Array {
  const out: number[] = [];
  for (const n of nals) {
    for (let i = size - 1; i >= 0; i--) out.push((n.length >> (8 * i)) & 0xff);
    out.push(...n);
  }
  return new Uint8Array(out);
}

function nalTypes(data: Uint8Array): number[] {
  const types: number[] = [];
  let pos = 0;
  while (pos < data.length) {
    const len = (data[pos] << 24) | (data[pos + 1] << 16) | (data[pos + 2] << 8) | data[pos + 3];
    types.push(data[pos + 4] & 0x1f);
    pos += 4 + len;
  }
  return types;
}

describe('avcC and SPS parsing', () => {
  it('reads the decoder configuration record', () => {
    const cfg = parseAvcC(hexToBytes(MAIN_AVCC))!;
    expect(cfg).toMatchObject({ profile: 100, level: 31, lengthSize: 4 });
    expect(cfg.sps).toHaveLength(1);
    expect(cfg.pps).toHaveLength(1);
    expect(cfg.sps[0][0] & 0x1f).toBe(7);
    expect(cfg.pps[0][0] & 0x1f).toBe(8);
  });

  it('rejects malformed records', () => {
    expect(parseAvcC(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(parseAvcC(hexToBytes(MAIN_AVCC).subarray(0, 20))).toBeNull();
  });

  it('reads profile, chroma format and bit depth from the SPS', () => {
    expect(parseSps(parseAvcC(hexToBytes(MAIN_AVCC))!.sps[0])).toEqual({
      profileIdc: 100,
      levelIdc: 31,
      chromaFormatIdc: 1,
      bitDepthLuma: 8,
      bitDepthChroma: 8,
    });
    expect(parseSps(parseAvcC(hexToBytes(HI10_AVCC))!.sps[0])).toMatchObject({
      profileIdc: 110,
      bitDepthLuma: 10,
      bitDepthChroma: 10,
    });
  });
});

describe('withInbandParams', () => {
  const params = inbandParamsFromDescription(hexToBytes(INTRO_AVCC));
  const idr = [0x65, 1, 2, 3];
  const slice = [0x41, 9, 9];
  const aud = [0x09, 0xf0];

  it('puts SPS and PPS before the first slice of a keyframe', () => {
    expect(nalTypes(withInbandParams(lp([idr]), params, true))).toEqual([7, 8, 5]);
  });

  it('keeps an access unit delimiter first', () => {
    expect(nalTypes(withInbandParams(lp([aud, idr]), params, true))).toEqual([9, 7, 8, 5]);
  });

  it('leaves delta frames and keyframes that already carry an SPS untouched', () => {
    const delta = lp([slice]);
    expect(withInbandParams(delta, params, false)).toBe(delta);
    const withSps = lp([[...params.paramSets[0]], [...params.paramSets[1]], idr]);
    expect(withInbandParams(withSps, params, true)).toBe(withSps);
  });

  it('rewrites 2-byte length prefixes to 4 bytes', () => {
    const p2 = { ...params, lengthSize: 2 };
    const out = withInbandParams(lp([slice], 2), p2, false);
    expect(out).toEqual(lp([slice]));
  });

  it('refuses truncated samples', () => {
    expect(() => withInbandParams(new Uint8Array([0, 0, 0, 9, 0x65]), params, true)).toThrow(/Malformed/);
  });
});

describe('output header', () => {
  it('uses avc3 for MP4 and raises the level to cover every clip', () => {
    expect(inbandCodecString('avc1.64001f', 42, 'avc3')).toBe('avc3.64002a');
    expect(inbandCodecString('avc1.64002a', 31, 'avc1')).toBe('avc1.64002a');
    expect(() => inbandCodecString('hvc1.1.6.L93', 31, 'avc3')).toThrow();
  });

  it('forces 4-byte NAL lengths in the avcC', () => {
    const src = hexToBytes(MAIN_AVCC);
    src[4] = 0xfd; // 2-byte lengths
    const out = buildInbandDescription(src, 42);
    expect(out[4] & 3).toBe(3);
    expect(out[3]).toBe(42);
    expect(parseAvcC(out)?.sps[0]).toEqual(parseAvcC(src)?.sps[0]);
  });
});

describe('in-band compatibility', () => {
  const main = () =>
    makeClip({
      name: 'main.mp4',
      durationSec: 600,
      videoCodecString: 'avc1.64001f',
      videoDescriptionHex: MAIN_AVCC,
    });
  const intro = (o = {}) =>
    makeClip({
      name: 'intro.mp4',
      durationSec: 5,
      videoCodecString: 'avc1.64002a',
      videoDescriptionHex: INTRO_AVCC,
      ...o,
    });

  it('accepts clips that differ only in SPS/PPS or level', () => {
    expect(inbandMismatch(main(), intro())).toBeNull();
    const compat = analyzeCompatibility([intro(), main()]);
    expect(compat.canPacketCopy).toBe(false);
    expect(compat.inbandVideoOk).toBe(true);
    expect(compat.audioMatches).toBe(true);
  });

  it('refuses a different size, bit depth or codec', () => {
    expect(inbandMismatch(main(), intro({ width: 640, height: 360 }))).toMatch(/picture size/);
    expect(inbandMismatch(main(), intro({ videoDescriptionHex: HI10_AVCC }))).toMatch(/profile/);
    expect(inbandMismatch(main(), intro({ videoCodec: 'hevc' }))).toMatch(/H\.264/);
    expect(inbandMismatch(main(), intro({ videoDescriptionHex: null }))).toMatch(/can't read/);
    const compat = analyzeCompatibility([intro({ width: 640, height: 360 }), main()]);
    expect(compat.inbandVideoOk).toBe(false);
    expect(compat.inbandReason).toMatch(/intro\.mp4: picture size/);
  });

  it('copies video losslessly only when the option is on', () => {
    const clips = [intro(), main()];
    const compat = analyzeCompatibility(clips);
    expect(chooseMixPlan('auto', compat)).toBe('reencode');
    expect(chooseMixPlan('auto', compat, { inbandHeaders: true })).toBe('copy');
    expect(usesInbandHeaders('auto', compat, { inbandHeaders: true })).toBe(true);
    expect(usesInbandHeaders('auto', compat, { inbandHeaders: true, fadeSec: 1 })).toBe(false);
    expect(usesInbandHeaders('reencode', compat, { inbandHeaders: true })).toBe(false);
    expect(preflightMix(clips, 'copy', compat)).toMatch(/Lossless mode needs/);
    expect(preflightMix(clips, 'copy', compat, { inbandHeaders: true })).toBeNull();
  });

  it('re-encodes only the audio when that differs too', () => {
    const clips = [intro({ videoCodecString: 'avc1.64001f', sampleRate: 44100 }), main()];
    const compat = analyzeCompatibility(clips);
    expect(compat.reasons[0]).toMatch(/SPS\/PPS/);
    expect(chooseMixPlan('auto', compat, { inbandHeaders: true })).toBe('audio');
    expect(usesInbandHeaders('auto', compat, { inbandHeaders: true })).toBe(true);
    const copyErr = preflightMix(clips, 'copy', compat, { inbandHeaders: true });
    expect(copyErr).toMatch(/can't re-encode the audio/);
    expect(copyErr).not.toMatch(/SPS\/PPS/);
    const copyPlan = describeExportPlan('copy', compat, { inbandHeaders: true });
    expect(copyPlan.label).toBe('Lossless not possible');
    expect(copyPlan.detail).toMatch(/Audio differs/);
    expect(copyPlan.detail).not.toMatch(/SPS\/PPS/);
    expect(describeExportPlan('copy', compat, { inbandHeaders: false }).detail).toMatch(
      /turn on "In-band headers \(avc3\)"/i,
    );
    expect(describeExportPlan('auto', compat, { inbandHeaders: true }).label).toBe(
      'Lossless video (needs avc3), audio re-encoded',
    );
  });

  it('surfaces why in-band headers could not bridge SPS/PPS when disabled by mismatch', () => {
    const compat = analyzeCompatibility([
      intro({ videoDescriptionHex: HI10_AVCC }),
      main(),
    ]);
    const plan = describeExportPlan('copy', compat, { inbandHeaders: true });
    expect(plan.label).toBe('Lossless not possible');
    expect(plan.detail).toMatch(/in-band headers unavailable: .*profile differs/);
  });

  it('labels the badge and points to the option when it would help', () => {
    const compat = analyzeCompatibility([intro(), main()]);
    const off = describeExportPlan('auto', compat);
    expect(off.kind).toBe('reencode');
    expect(off.detail).toMatch(/Turn on "In-band headers \(avc3\)"/);
    const on = describeExportPlan('auto', compat, { inbandHeaders: true });
    expect(on).toMatchObject({ kind: 'lossless', label: 'Lossless (needs avc3)', inband: true });
    expect(on.detail).toMatch(/Safari/);
    expect(describeExportPlan('auto', compat, { inbandHeaders: true, container: 'mkv' }).label).toBe(
      'Lossless (needs in-band headers)',
    );
    // Matching clips never mention avc3.
    const same = analyzeCompatibility([main(), main()]);
    expect(describeExportPlan('auto', same, { inbandHeaders: true }).label).toBe('Instant lossless');
    expect(usesInbandHeaders('auto', same, { inbandHeaders: true })).toBe(false);
  });
});
