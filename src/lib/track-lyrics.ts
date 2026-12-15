export const MAX_LYRICS_LENGTH = 12_000;

const timestamp = /^\[(\d{1,3}):([0-5]\d)(?:\.(\d{1,3}))?\]\s*(.*)$/;

export type TimedLyric = { seconds: number; text: string };

export function parseTrackLyrics(value: string) {
  if (value.length > MAX_LYRICS_LENGTH || value.includes('\0')) return null;
  const text = value.replace(/\r\n?/g, '\n').trim();
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  if (!lines.some((line) => /^\[\d+:/.test(line))) return { text, cues: [] as TimedLyric[] };

  const cues: TimedLyric[] = [];
  for (const line of lines) {
    const match = timestamp.exec(line);
    if (!match || !match[4]) return null;
    const seconds = Number(match[1]) * 60 + Number(`${match[2]}.${match[3] ?? 0}`);
    if (cues.length && seconds <= cues[cues.length - 1].seconds) return null;
    cues.push({ seconds, text: match[4] });
  }
  return { text, cues };
}

export function activeLyricIndex(cues: readonly TimedLyric[], seconds: number) {
  let low = 0;
  let high = cues.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (cues[middle].seconds <= seconds) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}
