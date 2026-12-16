// Optional metadata from the new queue receiver. Older sites retain their existing path.
export type ReadingQuality = { quality?: string; qualityObservedAt?: string | null };
export function allowsCurrentReading(point: ReadingQuality): boolean {
  return point.quality === undefined || point.quality === 'good';
}
export function readingQualityLabel(point: ReadingQuality): string | null {
  if (point.quality === undefined || point.quality === 'good') return null;
  return ({ invalid: 'Invalid reading', missing: 'Unavailable', stale: 'Stale reading',
    uncommissioned: 'Not commissioned', clock: 'Clock uncertain', unknown: 'Unknown quality' } as Record<string,string>)[point.quality] ?? 'Unknown quality';
}
export function numericCommand(value: number): boolean | null {
  return value === 1 ? true : value === 0 ? false : null;
}
