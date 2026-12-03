import { DEFAULT_PROFILE } from './storage';

/** A named set of saved Intro/Outro clips plus an output file-name template. */
export interface Profile {
  name: string;
  template: string;
}

export interface ProfileState {
  active: string;
  profiles: Profile[];
}

export const DEFAULT_TEMPLATE = '{main}_mixed';
const STORAGE_KEY = 'cj-profiles-v1';

export function defaultState(): ProfileState {
  return { active: DEFAULT_PROFILE, profiles: [{ name: DEFAULT_PROFILE, template: DEFAULT_TEMPLATE }] };
}

/** Repair whatever was stored so the rest of the app can trust it. */
export function sanitizeState(raw: unknown): ProfileState {
  const base = defaultState();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Partial<ProfileState>;
  const seen = new Set<string>();
  const profiles: Profile[] = [];
  for (const p of Array.isArray(r.profiles) ? r.profiles : []) {
    const name = typeof p?.name === 'string' ? p.name.trim().slice(0, 40) : '';
    if (!name || seen.has(name)) continue;
    seen.add(name);
    profiles.push({
      name,
      template: typeof p.template === 'string' && p.template.trim() ? p.template : DEFAULT_TEMPLATE,
    });
  }
  if (!seen.has(DEFAULT_PROFILE)) profiles.unshift(base.profiles[0]);
  const active = typeof r.active === 'string' && seen.has(r.active) ? r.active : DEFAULT_PROFILE;
  return { active, profiles };
}

export function loadProfiles(): ProfileState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return sanitizeState(raw ? JSON.parse(raw) : null);
  } catch {
    return defaultState();
  }
}

export function saveProfiles(state: ProfileState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage blocked: profiles last for this session only
  }
}

export interface NamingContext {
  main: string;
  intro?: string | null;
  outro?: string | null;
  profile: string;
  date: Date;
  clips: number;
}

const ILLEGAL = /[<>:"/\\|?*\u0000-\u001f]/g;

function stem(name: string | null | undefined): string {
  return (name ?? '').replace(/\.[^.]+$/, '');
}

function isoDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Expand a file-name template. Tokens: {main} {intro} {outro} {profile} {date} {time} {clips}.
 * Unknown tokens are left as typed. The result is made safe for Windows/macOS file names.
 */
export function applyNamingTemplate(template: string, ctx: NamingContext, ext: string): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const values: Record<string, string> = {
    main: stem(ctx.main),
    intro: stem(ctx.intro),
    outro: stem(ctx.outro),
    profile: ctx.profile,
    date: isoDate(ctx.date),
    time: `${p(ctx.date.getHours())}${p(ctx.date.getMinutes())}`,
    clips: String(ctx.clips),
  };
  const expanded = (template || DEFAULT_TEMPLATE).replace(/\{(\w+)\}/g, (m, key: string) =>
    key in values ? values[key] : m,
  );
  const safe = expanded
    .replace(ILLEGAL, '_')
    .replace(/\s+/g, ' ')
    .replace(/[_\s]{2,}/g, '_')
    .replace(/^[\s._]+|[\s._]+$/g, '')
    .slice(0, 180);
  return `${safe || stem(ctx.main) || 'clipjoin'}.${ext}`;
}
