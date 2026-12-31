import { getFirstEncodableVideoCodec, type VideoCodec } from 'mediabunny';
import type { GpuCapabilities } from './types';

interface NavigatorGpuAdapterInfo {
  vendor?: string;
  architecture?: string;
  device?: string;
  description?: string;
}

interface NavigatorGpuAdapter {
  info?: NavigatorGpuAdapterInfo;
}

interface NavigatorWithGpu extends Navigator {
  gpu?: {
    requestAdapter(options?: { powerPreference?: 'low-power' | 'high-performance' }): Promise<NavigatorGpuAdapter | null>;
  };
}

const TEST_CODEC_STRINGS: Partial<Record<VideoCodec, string[]>> = {
  avc: ['avc1.640028', 'avc1.42e01e'],
  hevc: ['hvc1.1.6.L120.90', 'hev1.1.6.L120.90'],
  vp9: ['vp09.00.41.08'],
  av1: ['av01.0.08M.08'],
};

function cleanRendererName(raw: string | null): string | null {
  if (!raw) return null;
  const angleMatch = raw.match(/ANGLE\s*\([^,]+,\s*([^,)]+)/i);
  const extracted = angleMatch ? angleMatch[1] : raw;
  return extracted
    .replace(/\bDirect3D\d+.*$/i, '')
    .replace(/\bOpenGL.*$/i, '')
    .replace(/\bVulkan.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function isHardwareEncodeSupported(
  codec: VideoCodec,
  width: number,
  height: number,
): Promise<boolean> {
  if (typeof VideoEncoder === 'undefined') return false;
  const candidates = TEST_CODEC_STRINGS[codec] ?? [];
  const w = Math.max(16, Math.round(width || 1920));
  const h = Math.max(16, Math.round(height || 1080));

  for (const codecStr of candidates) {
    try {
      const support = await VideoEncoder.isConfigSupported({
        codec: codecStr,
        width: w,
        height: h,
        bitrate: 4_000_000,
        framerate: 30,
        hardwareAcceleration: 'prefer-hardware',
      });
      if (!support.supported) continue;

      if (typeof navigator !== 'undefined' && navigator.mediaCapabilities?.encodingInfo) {
        try {
          const mc = await navigator.mediaCapabilities.encodingInfo({
            type: 'webrtc',
            video: {
              contentType: `video/${codec === 'avc' ? 'H264' : codec.toUpperCase()}`,
              width: w,
              height: h,
              bitrate: 4_000_000,
              framerate: 30,
            },
          });
          if (mc.supported && mc.powerEfficient) return true;
        } catch {
          // Ignore MediaCapabilities codec-string mismatch and fall back to WebCodecs check
        }
      }

      if (support.config?.hardwareAcceleration === 'prefer-hardware') {
        return true;
      }
    } catch {
      // Try next codec profile string
    }
  }
  return false;
}

export async function selectBestVideoCodec(
  preferredCodecs: VideoCodec[],
  width: number,
  height: number,
): Promise<{ codec: VideoCodec | null; preferHardware: boolean }> {
  for (const codec of preferredCodecs) {
    if (await isHardwareEncodeSupported(codec, width, height)) {
      return { codec, preferHardware: true };
    }
  }
  const fallback = await getFirstEncodableVideoCodec(preferredCodecs, { width, height });
  // Null means this browser truly cannot encode at this size — callers must
  // say so plainly instead of failing obscurely mid-export.
  return { codec: fallback, preferHardware: false };
}

/** True when the browser can encode any preferred codec at exactly this size. */
export async function canEncodeVideoSize(width: number, height: number): Promise<boolean> {
  try {
    const codec = await getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1'], {
      width,
      height,
    });
    return codec !== null;
  } catch {
    return false;
  }
}

export async function detectGpuCapabilities(): Promise<GpuCapabilities> {
  let adapterName: string | null = null;
  let vendor: string | null = null;

  try {
    const navGpu = (navigator as NavigatorWithGpu).gpu;
    if (navGpu) {
      const adapter =
        (await navGpu.requestAdapter({ powerPreference: 'high-performance' })) ??
        (await navGpu.requestAdapter());
      const info = adapter?.info;
      if (info) {
        vendor = info.vendor || null;
        adapterName = info.description || info.device || info.architecture || null;
      }
    }
  } catch {
    // WebGPU unavailable or blocked
  }

  if (!adapterName && typeof document !== 'undefined') {
    try {
      const canvas = document.createElement('canvas');
      const gl =
        canvas.getContext('webgl2', { powerPreference: 'high-performance' }) ||
        canvas.getContext('webgl', { powerPreference: 'high-performance' }) ||
        canvas.getContext('webgl2') ||
        canvas.getContext('webgl');
      if (gl) {
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        if (dbg) {
          const rawRenderer = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) as string | null;
          const rawVendor = gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) as string | null;
          adapterName = cleanRendererName(rawRenderer) ?? rawRenderer;
          if (!vendor && rawVendor) vendor = cleanRendererName(rawVendor) ?? rawVendor;
        }
      }
    } catch {
      // WebGL blocked
    }
  }

  const codecsToProbe: VideoCodec[] = ['avc', 'hevc', 'vp9', 'av1'];
  const supportedHardwareCodecs: VideoCodec[] = [];
  for (const codec of codecsToProbe) {
    if (await isHardwareEncodeSupported(codec, 1920, 1080)) {
      supportedHardwareCodecs.push(codec);
    }
  }

  const combined = `${vendor ?? ''} ${adapterName ?? ''}`.toLowerCase();
  const isWindows =
    typeof navigator !== 'undefined' && navigator.userAgent.toLowerCase().includes('windows');
  const optimusHint =
    isWindows &&
    !combined.includes('nvidia') &&
    (combined.includes('intel') || combined.includes('radeon') || combined.includes('amd'));

  return {
    adapterName,
    vendor,
    isHardwareLikely: supportedHardwareCodecs.length > 0,
    supportedHardwareCodecs,
    optimusHint,
  };
}
