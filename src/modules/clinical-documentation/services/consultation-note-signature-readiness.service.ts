import { Injectable } from '@nestjs/common';

import { Prisma } from '@prisma/client';

import { ConsultationNoteStatus } from '../../ambient-listening/ambient-listening.enums';

import {

  LEGAL_NOTE_KIND,

  LegalNoteSection,

} from '../consultation-note.constants';

import { validatePerformedOrdersForSignature } from '../domain/performed-time-based-signature.validator';

import { ConsultationNoteCompletenessService } from './consultation-note-completeness.service';

import { ConsultationNoteSectionCryptoService } from './consultation-note-section-crypto.service';

import { SigningClinicianLicenceService } from './signing-clinician-licence.service';

import { TimeBasedCptService } from '../../service-orders/services/time-based-cpt.service';



type NoteWithSections = Prisma.ConsultationNoteGetPayload<{ include: { sections: true } }>;

type OrderWithCpt = Prisma.ServiceOrderGetPayload<{ include: { cptCode: true } }>;



export type SignatureReadinessResult = {

  ready: boolean;

  sectionsComplete: boolean;

  serviceTimingValid: boolean;

  clinicianLicenceAvailable: boolean;

  blockingReasons: string[];

};



@Injectable()

export class ConsultationNoteSignatureReadinessService {

  constructor(

    private readonly crypto: ConsultationNoteSectionCryptoService,

    private readonly completeness: ConsultationNoteCompletenessService,

    private readonly timeBasedCpt: TimeBasedCptService,

    private readonly clinicianLicence: SigningClinicianLicenceService,

  ) {}



  async evaluate(

    tenantId: string,

    signerUserId: string,

    note: NoteWithSections,

    encounter: { clinicianId: string },

    serviceOrders: OrderWithCpt[],

  ): Promise<SignatureReadinessResult> {

    const blockingReasons: string[] = [];



    if (note.noteKind !== LEGAL_NOTE_KIND) {

      blockingReasons.push('Note is not a legal consultation note.');

    }

    if (note.status === ConsultationNoteStatus.SIGNED || note.signedAt || note.contentHash) {

      blockingReasons.push('Consultation note is already signed.');

    }



    const rows = note.sections.map((row) => ({

      section: row.section,

      narrative: this.crypto.decryptNarrative(row.bodyEnc).trim(),

    }));

    const evaluated = this.completeness.evaluate(note.id, rows);

    const sectionsComplete = evaluated.complete;

    if (!sectionsComplete) {

      blockingReasons.push(

        `Missing required sections: ${evaluated.missingSections.join(', ')}`,

      );

    }



    const timing = validatePerformedOrdersForSignature(serviceOrders, this.timeBasedCpt);

    const serviceTimingValid = timing.valid;

    blockingReasons.push(...timing.blockingReasons);



    const clinicianLicenceAvailable = await this.clinicianLicence.isLicenceAvailable(

      tenantId,

      signerUserId,

      encounter.clinicianId,

    );

    if (!clinicianLicenceAvailable) {

      blockingReasons.push('Signing clinician DHA licence is missing, invalid, or does not match the encounter.');

    }



    return {

      ready: blockingReasons.length === 0,

      sectionsComplete,

      serviceTimingValid,

      clinicianLicenceAvailable,

      blockingReasons,

    };

  }



  sectionNarratives(note: NoteWithSections): Record<LegalNoteSection, string> {

    const narratives = {} as Record<LegalNoteSection, string>;

    for (const section of Object.values(LegalNoteSection)) {

      const row = note.sections.find((item) => item.section === section);

      narratives[section] = row ? this.crypto.decryptNarrative(row.bodyEnc).trim() : '';

    }

    return narratives;

  }

}
