const DAY_MINUTES = 24 * 60;

/** Schedule minutes as a time of day, saying how many days after `dayOffset` it falls. */
export function formatClock(minutes: number, dayOffset: number): string {
  const total = Math.round(minutes);
  const hours = Math.floor(total / 60) % 24;
  const time = `${hours % 12 || 12}:${String(total % 60).padStart(2, '0')} ${hours < 12 ? 'AM' : 'PM'}`;
  const later = Math.floor(total / DAY_MINUTES) - dayOffset;
  return later > 0 ? `${time} (+${later} ${later === 1 ? 'day' : 'days'})` : time;
}

/** `YYYY-MM-DD` as "Fri, May 1". */
export function formatDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}
