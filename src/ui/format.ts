import type { ClipMetadata } from '../types';

export const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Escape user-controlled text (e.g. file names) before it goes into innerHTML. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
}

export function fmtDuration(sec: number): string {
  const rounded = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(rounded / 3600);
  const m = Math.floor((rounded % 3600) / 60);
  const s = rounded % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

export function fmtTimestampInput(sec: number): string {
  const clamped = Math.max(0, sec);
  const whole = Math.floor(clamped);
  const frac = clamped - whole;
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const base = [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
  return frac >= 0.05 ? `${base}.${Math.round(frac * 10)}` : base;
}

export function parseTimestampInput(raw: string, fallback: number): number {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
  const parts = trimmed.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return fallback;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return fallback;
}

export function fmtSize(bytes: number): string {
  if (!bytes) return '0 MB';
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

export function clipTrimmedDuration(c: ClipMetadata): number {
  return Math.max(0, c.trimEnd - c.trimStart);
}

export function isClipTrimmed(c: ClipMetadata): boolean {
  return c.trimStart > 0.05 || c.trimEnd < c.durationSec - 0.05;
}
