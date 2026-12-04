/**
 * In-band H.264 parameter sets ("avc3" in MP4, in-band SPS/PPS in MKV).
 *
 * A normal MP4 (avc1) keeps one SPS/PPS pair in the file header, so every joined clip
 * has to carry byte-for-byte the same headers. When each sync sample carries its own
 * SPS/PPS instead, decoders switch settings at every keyframe, so a re-encoded intro
 * can be joined to an untouched main video as long as the picture format matches
 * (codec, profile, chroma format, bit depth, size and frame rate).
 */
import type { ClipMetadata } from '../types';

const NAL_SPS = 7;
const NAL_PPS = 8;
const NAL_AUD = 9;

/** Profiles whose SPS carries chroma_format_idc and bit depths (H.264 7.3.2.1.1). */
const HIGH_PROFILES = new Set([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135]);

export interface AvcConfig {
  profile: number;
  compatibility: number;
  level: number;
  /** Bytes in each NAL unit length prefix (1, 2 or 4). */
  lengthSize: number;
  sps: Uint8Array[];
  pps: Uint8Array[];
}

export interface SpsInfo {
  profileIdc: number;
  levelIdc: number;
  chromaFormatIdc: number;
  bitDepthLuma: number;
  bitDepthChroma: number;
}

export function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

export function toBytes(src: AllowSharedBufferSource): Uint8Array {
  return ArrayBuffer.isView(src)
    ? new Uint8Array(src.buffer, src.byteOffset, src.byteLength)
    : new Uint8Array(src);
}

/** Parses an AVCDecoderConfigurationRecord (ISO 14496-15 5.3.3.1). Returns null if malformed. */
export function parseAvcC(bytes: Uint8Array): AvcConfig | null {
  if (bytes.length < 7 || bytes[0] !== 1) return null;
  const lengthSize = (bytes[4] & 0x03) + 1;
  if (lengthSize === 3) return null;
  let pos = 5;
  const readSets = (count: number): Uint8Array[] | null => {
    const sets: Uint8Array[] = [];
    for (let i = 0; i < count; i++) {
      if (pos + 2 > bytes.length) return null;
      const len = (bytes[pos] << 8) | bytes[pos + 1];
      pos += 2;
      if (len === 0 || pos + len > bytes.length) return null;
      sets.push(bytes.slice(pos, pos + len));
      pos += len;
    }
    return sets;
  };
  const sps = readSets(bytes[pos++] & 0x1f);
  if (!sps || pos >= bytes.length) return null;
  const pps = readSets(bytes[pos++]);
  if (!pps || sps.length === 0 || pps.length === 0) return null;
  return { profile: bytes[1], compatibility: bytes[2], level: bytes[3], lengthSize, sps, pps };
}

/** Removes emulation-prevention bytes (00 00 03 → 00 00). */
function toRbsp(nal: Uint8Array): Uint8Array {
  const out = new Uint8Array(nal.length);
  let n = 0;
  let zeros = 0;
  for (let i = 0; i < nal.length; i++) {
    const b = nal[i];
    if (zeros >= 2 && b === 3) {
      zeros = 0;
      continue;
    }
    out[n++] = b;
    zeros = b === 0 ? zeros + 1 : 0;
  }
  return out.subarray(0, n);
}

class BitReader {
  private bit = 0;
  constructor(private readonly data: Uint8Array) {}
  readBit(): number {
    const byte = this.data[this.bit >> 3];
    if (byte === undefined) throw new Error('SPS ended early');
    const v = (byte >> (7 - (this.bit & 7))) & 1;
    this.bit++;
    return v;
  }
  readBits(n: number): number {
    let v = 0;
    for (let i = 0; i < n; i++) v = (v << 1) | this.readBit();
    return v;
  }
  readUe(): number {
    let zeros = 0;
    while (this.readBit() === 0) {
      if (++zeros > 31) throw new Error('Bad Exp-Golomb code');
    }
    return (1 << zeros) - 1 + this.readBits(zeros);
  }
}

/** Reads the fields that must match for an in-band splice. `sps` includes the NAL header byte. */
export function parseSps(sps: Uint8Array): SpsInfo | null {
  if (sps.length < 4 || (sps[0] & 0x1f) !== NAL_SPS) return null;
  try {
    const r = new BitReader(toRbsp(sps.subarray(1)));
    const profileIdc = r.readBits(8);
    r.readBits(8); // constraint flags
    const levelIdc = r.readBits(8);
    r.readUe(); // seq_parameter_set_id
    let chromaFormatIdc = 1;
    let bitDepthLuma = 8;
    let bitDepthChroma = 8;
    if (HIGH_PROFILES.has(profileIdc)) {
      chromaFormatIdc = r.readUe();
      if (chromaFormatIdc === 3) r.readBit(); // separate_colour_plane_flag
      bitDepthLuma = r.readUe() + 8;
      bitDepthChroma = r.readUe() + 8;
    }
    return { profileIdc, levelIdc, chromaFormatIdc, bitDepthLuma, bitDepthChroma };
  } catch {
    return null;
  }
}

function configOf(clip: ClipMetadata): { config: AvcConfig; sps: SpsInfo } | null {
  if (clip.videoCodec !== 'avc' || !clip.videoDescriptionHex) return null;
  const config = parseAvcC(hexToBytes(clip.videoDescriptionHex));
  const sps = config ? parseSps(config.sps[0]) : null;
  return config && sps ? { config, sps } : null;
}

/**
 * Why `clip` can't be spliced onto `ref` with in-band headers, or null when it can.
 * Only video is checked here; audio is handled by the audio plan.
 */
export function inbandMismatch(ref: ClipMetadata, clip: ClipMetadata): string | null {
  if (ref.videoCodec !== 'avc' || clip.videoCodec !== 'avc') return 'in-band headers need H.264 video';
  const a = configOf(ref);
  const b = configOf(clip);
  if (!a) return `can't read the H.264 headers of ${ref.name}`;
  if (!b) return `can't read the H.264 headers of ${clip.name}`;
  if (clip.width !== ref.width || clip.height !== ref.height) return 'picture size differs';
  if (clip.fps && ref.fps && Math.abs(clip.fps - ref.fps) > 1.0) return 'frame rate differs';
  if (a.sps.profileIdc !== b.sps.profileIdc) return 'H.264 profile differs';
  if (a.sps.chromaFormatIdc !== b.sps.chromaFormatIdc) return 'chroma format differs';
  if (a.sps.bitDepthLuma !== b.sps.bitDepthLuma || a.sps.bitDepthChroma !== b.sps.bitDepthChroma) {
    return 'bit depth differs';
  }
  return null;
}

export interface InbandParams {
  /** The clip's length prefix size, used to read its packets. */
  lengthSize: number;
  /** SPS then PPS NAL units, each with its NAL header byte. */
  paramSets: Uint8Array[];
}

export function inbandParamsFromDescription(description: AllowSharedBufferSource | undefined): InbandParams {
  const config = description ? parseAvcC(toBytes(description)) : null;
  if (!config) throw new Error('Missing or unreadable H.264 decoder configuration (avcC).');
  return { lengthSize: config.lengthSize, paramSets: [...config.sps, ...config.pps] };
}

/**
 * The header for the output track: the first clip's avcC with 4-byte length prefixes
 * and the highest level of all clips, so the declared level covers every part.
 */
export function buildInbandDescription(first: AllowSharedBufferSource, maxLevel: number): Uint8Array {
  const out = toBytes(first).slice();
  if (!parseAvcC(out)) throw new Error('Unreadable H.264 decoder configuration (avcC).');
  out[3] = Math.max(out[3], maxLevel);
  out[4] = 0xfc | 3;
  return out;
}

/** e.g. avc1.640028 → avc3.64002a (sample entry 'avc3', level raised to `maxLevel`). */
export function inbandCodecString(
  refCodecString: string,
  maxLevel: number,
  sampleEntry: 'avc1' | 'avc3',
): string {
  const m = refCodecString.match(/^avc[13]\.([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) throw new Error(`Unexpected H.264 codec string '${refCodecString}'.`);
  const level = Math.max(parseInt(m[3], 16), maxLevel);
  return `${sampleEntry}.${m[1]}${m[2]}${level.toString(16).padStart(2, '0')}`.toLowerCase();
}

export function maxClipLevel(clips: ClipMetadata[]): number {
  let level = 0;
  for (const c of clips) {
    const cfg = c.videoDescriptionHex ? parseAvcC(hexToBytes(c.videoDescriptionHex)) : null;
    if (cfg) level = Math.max(level, cfg.level);
  }
  return level;
}

/**
 * Rewrites one length-prefixed H.264 sample to 4-byte length prefixes. For sync
 * samples, the clip's SPS/PPS are inserted before the first slice (after an access
 * unit delimiter, if any) unless the sample already carries an SPS.
 * Returns the input untouched when nothing has to change, so the main video's
 * delta frames are never copied.
 */
export function withInbandParams(data: Uint8Array, params: InbandParams, isKey: boolean): Uint8Array {
  const { lengthSize } = params;
  if (!isKey && lengthSize === 4) return data;

  const nals: Uint8Array[] = [];
  let hasSps = false;
  let pos = 0;
  while (pos < data.length) {
    if (pos + lengthSize > data.length) throw new Error('Malformed H.264 sample (truncated length prefix).');
    let len = 0;
    for (let i = 0; i < lengthSize; i++) len = len * 256 + data[pos + i];
    pos += lengthSize;
    if (pos + len > data.length) throw new Error('Malformed H.264 sample (NAL unit runs past the end).');
    const nal = data.subarray(pos, pos + len);
    if (len > 0 && (nal[0] & 0x1f) === NAL_SPS) hasSps = true;
    nals.push(nal);
    pos += len;
  }

  const insert = isKey && !hasSps ? params.paramSets : [];
  if (insert.length === 0 && lengthSize === 4) return data;

  const at = nals.length > 0 && nals[0].length > 0 && (nals[0][0] & 0x1f) === NAL_AUD ? 1 : 0;
  const ordered = [...nals.slice(0, at), ...insert, ...nals.slice(at)];
  let size = 0;
  for (const n of ordered) size += 4 + n.length;
  const out = new Uint8Array(size);
  let o = 0;
  for (const n of ordered) {
    out[o] = (n.length >>> 24) & 0xff;
    out[o + 1] = (n.length >>> 16) & 0xff;
    out[o + 2] = (n.length >>> 8) & 0xff;
    out[o + 3] = n.length & 0xff;
    out.set(n, o + 4);
    o += 4 + n.length;
  }
  return out;
}

export { NAL_PPS, NAL_SPS };
