import { describe, expect, it } from 'vitest';
import { applyNamingTemplate, DEFAULT_TEMPLATE, sanitizeState } from '../src/profiles';

const ctx = {
  main: 'Lecture 05.mp4',
  intro: 'intro.mov',
  outro: null,
  profile: 'Course Modules',
  date: new Date(2026, 11, 3, 9, 5),
  clips: 3,
};

describe('applyNamingTemplate', () => {
  it('keeps the old default name', () => {
    expect(applyNamingTemplate(DEFAULT_TEMPLATE, ctx, 'mp4')).toBe('Lecture 05_mixed.mp4');
  });

  it('expands tokens', () => {
    expect(applyNamingTemplate('{date}_{profile}_{main}', ctx, 'mkv')).toBe(
      '2026-12-03_Course Modules_Lecture 05.mkv',
    );
    expect(applyNamingTemplate('{main}-{time}-{clips}clips', ctx, 'mp4')).toBe('Lecture 05-0905-3clips.mp4');
  });

  it('leaves unknown tokens and cleans empty ones', () => {
    expect(applyNamingTemplate('{main}_{outro}_{nope}', ctx, 'mp4')).toBe('Lecture 05_{nope}.mp4');
  });

  it('removes characters Windows and macOS reject', () => {
    expect(applyNamingTemplate('a<b>:c"d/e\\f|g?h*', ctx, 'mp4')).toBe('a_b_c_d_e_f_g_h.mp4');
  });

  it('falls back to the main name when the template expands to nothing', () => {
    expect(applyNamingTemplate('{outro}', ctx, 'mp4')).toBe('Lecture 05.mp4');
    expect(applyNamingTemplate('', ctx, 'mp4')).toBe('Lecture 05_mixed.mp4');
  });
});

describe('sanitizeState', () => {
  it('always has a Default profile and a valid active one', () => {
    expect(sanitizeState(null)).toEqual({
      active: 'Default',
      profiles: [{ name: 'Default', template: DEFAULT_TEMPLATE }],
    });
    const s = sanitizeState({
      active: 'Gone',
      profiles: [
        { name: 'A', template: '' },
        { name: 'A', template: 'x' },
        { name: '  ', template: 'y' },
        { nope: 1 },
      ],
    });
    expect(s.active).toBe('Default');
    expect(s.profiles.map((p) => p.name)).toEqual(['Default', 'A']);
    expect(s.profiles[1].template).toBe(DEFAULT_TEMPLATE);
  });
});
