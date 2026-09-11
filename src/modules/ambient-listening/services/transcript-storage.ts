import { ScribeLocale } from '../ambient-listening.enums';

export type TranscriptSegment = {
  startMs: number;
  endMs: number;
  speaker: string;
  text: string;
};

export type StoredTranscriptPayload = {
  v: 1;
  text: string;
  segments?: TranscriptSegment[];
  locale?: ScribeLocale;
};

export function packTranscriptRaw(payload: StoredTranscriptPayload): string {
  return JSON.stringify(payload);
}

export function unpackTranscriptRaw(raw: string | null | undefined): {
  text: string;
  segments: TranscriptSegment[];
  locale?: ScribeLocale;
} {
  if (!raw?.trim()) {
    return { text: '', segments: [] };
  }
  try {
    const parsed = JSON.parse(raw) as StoredTranscriptPayload;
    if (parsed?.v === 1 && typeof parsed.text === 'string') {
      return {
        text: parsed.text,
        segments: Array.isArray(parsed.segments) ? parsed.segments : [],
        locale: parsed.locale,
      };
    }
  } catch {
    // legacy plain-text transcript
  }
  return { text: raw, segments: [] };
}
