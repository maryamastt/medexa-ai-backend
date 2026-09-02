import { createHash } from 'crypto';
import { Injectable } from '@nestjs/common';
import {
  LEGAL_NOTE_KIND,
  LEGAL_NOTE_SECTIONS,
  LegalNoteSection,
} from '../consultation-note.constants';

export type CanonicalServiceOrderSlice = {
  id: string;
  code: string;
  startedAt: string | null;
  endedAt: string | null;
  measuredMinutes: number | null;
  units: number | null;
};

export type CanonicalNoteContentInput = {
  noteId: string;
  tenantId: string;
  visitId: string;
  encounterId: string;
  noteKind: string;
  sectionNarratives: Record<LegalNoteSection, string>;
  serviceOrders: CanonicalServiceOrderSlice[];
};

/**
 * WP-171 — deterministic canonical serializer for legal consultation note signing.
 * Same legal content must always produce the same SHA-256 digest.
 */
@Injectable()
export class ConsultationNoteContentHashService {
  buildCanonicalPayload(input: CanonicalNoteContentInput): string {
    const lines: string[] = [
      'WP171/v1',
      `noteId=${input.noteId}`,
      `tenantId=${input.tenantId}`,
      `visitId=${input.visitId}`,
      `encounterId=${input.encounterId}`,
      `noteKind=${input.noteKind || LEGAL_NOTE_KIND}`,
    ];

    for (const section of LEGAL_NOTE_SECTIONS) {
      lines.push(`section:${section}=${input.sectionNarratives[section] ?? ''}`);
    }

    const orders = [...input.serviceOrders].sort((a, b) => a.id.localeCompare(b.id));
    for (const order of orders) {
      lines.push(
        [
          'serviceOrder',
          order.id,
          order.code,
          order.startedAt ?? '',
          order.endedAt ?? '',
          order.measuredMinutes == null ? '' : String(order.measuredMinutes),
          order.units == null ? '' : String(order.units),
        ].join('|'),
      );
    }

    return lines.join('\n');
  }

  digestCanonicalPayload(canonical: string): Buffer {
    return createHash('sha256').update(canonical, 'utf8').digest();
  }

  hashNoteContent(input: CanonicalNoteContentInput): Buffer {
    return this.digestCanonicalPayload(this.buildCanonicalPayload(input));
  }
}
