import { formatDistance, formatDuration } from './format';

describe('route formatting', () => {
  it('shows miles and hours', () => {
    expect(formatDistance(8_046.72)).toBe('5 mi');
    expect(formatDistance(1_931_212.8)).toBe('1,200 mi');
    expect(formatDuration(59)).toBe('1 min');
    expect(formatDuration(7200)).toBe('2 h');
    expect(formatDuration(7500)).toBe('2 h 5 min');
  });
});
