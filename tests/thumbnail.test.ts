import { describe, expect, it } from 'vitest';
import { thumbnailFileName } from '../src/thumbnail';

describe('thumbnailFileName', () => {
  it('stamps the time without colons', () => {
    expect(thumbnailFileName('My Video.mp4', 65.4, 'jpeg')).toBe('My Video_00-01-05.jpg');
    expect(thumbnailFileName('talk.mkv', 3725, 'png')).toBe('talk_01-02-05.png');
  });

  it('handles odd names and negative times', () => {
    expect(thumbnailFileName('.mp4', -3, 'png')).toBe('frame_00-00-00.png');
    expect(thumbnailFileName('noext', 0, 'jpeg')).toBe('noext_00-00-00.jpg');
  });
});
