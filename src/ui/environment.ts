import { detectGpuCapabilities } from '../gpu';
import { logEvent } from '../telemetry';
import type { GpuCapabilities } from '../types';
import { gpuBadge, netBadge, setStatusChip, streamBadge } from './dom';

export function updateEnvironmentBadges(onGpuDetected: (gpu: GpuCapabilities) => void): void {
  const hasDiskStream = typeof window.showSaveFilePicker === 'function';
  if (hasDiskStream) {
    setStatusChip(streamBadge, 'Disk Stream', 'ok');
    streamBadge.title = 'Direct-to-disk streaming supported via File System Access API';
  } else {
    setStatusChip(streamBadge, 'Memory Save', 'warn');
    streamBadge.title = 'Use Chrome or Edge for 2h+ multi-GB direct-to-disk streaming';
  }

  const updateNet = () => {
    if (navigator.onLine) {
      setStatusChip(netBadge, 'Offline Ready', 'ok');
    } else {
      setStatusChip(netBadge, 'Offline Active', 'ok');
    }
  };
  updateNet();
  window.addEventListener('online', updateNet);
  window.addEventListener('offline', updateNet);

  const gpuStart = performance.now();
  void detectGpuCapabilities().then((gpu) => {
    onGpuDetected(gpu);
    const gpuProbeMs = Math.round(performance.now() - gpuStart);
    const codecs = gpu.supportedHardwareCodecs.map((c) => c.toUpperCase()).join('/');

    if (gpu.isHardwareLikely) {
      const label = gpu.adapterName ? `HW: ${gpu.adapterName}` : `HW ${codecs}`;
      setStatusChip(gpuBadge, label.length > 26 ? `${label.slice(0, 25)}…` : label, 'ok');
      gpuBadge.title =
        `GPU: ${gpu.adapterName ?? 'Detected'} | Hardware encode: ${codecs}` +
        (gpu.optimusHint
          ? ' (Dual-GPU Windows tip: click for steps to switch Chrome/Edge to NVIDIA NVENC)'
          : '');
    } else {
      setStatusChip(gpuBadge, 'CPU Encode', 'warn');
      gpuBadge.title = `GPU: ${gpu.adapterName ?? 'Unknown'} — WebCodecs hardware encode not reported; click for GPU setup tips.`;
    }

    gpuBadge.style.cursor = 'pointer';
    gpuBadge.onclick = () => {
      const base =
        `Active Browser GPU: ${gpu.adapterName ?? 'Unknown'}\n` +
        `Hardware Codecs (1080p): ${codecs || 'None reported (CPU fallback)'}`;
      const tip = gpu.optimusHint
        ? `\n\nUsing a laptop with NVIDIA?\nWindows forces browsers onto the integrated GPU by default (so WebCodecs uses Intel/AMD instead of NVIDIA NVENC).\n\nTo enable NVIDIA:\n1. Open Windows Settings → System → Display → Graphics\n2. Select Chrome or Edge → Options → "High performance" (NVIDIA GPU)\n3. Fully quit Chrome/Edge (Task Manager / chrome://restart) and reopen ClipJoin.`
        : '';
      alert(base + tip);
    };

    void logEvent({
      event: 'session_start',
      timings: { gpuProbeMs },
      context: {
        gpuAdapter: gpu.adapterName,
        gpuVendor: gpu.vendor,
        hwCodecs: gpu.supportedHardwareCodecs,
        hardwareReady: gpu.isHardwareLikely,
        diskStream: hasDiskStream,
        online: navigator.onLine,
        viewport: `${window.innerWidth}x${window.innerHeight}`,
        screen: `${window.screen.width}x${window.screen.height}`,
      },
    });
  });
}
