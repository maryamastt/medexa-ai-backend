import { Injectable } from '@nestjs/common';
import { TranscriptionService } from './services/transcription.service';
import { SoapGenerationService } from './services/soap-generation.service';

/**
 * Ambient Listening orchestrator (Group C WP-28 / WP-29).
 * Controllers call this or the focused services directly.
 */
@Injectable()
export class AmbientListeningService {
  constructor(
    private readonly transcription: TranscriptionService,
    private readonly soap: SoapGenerationService,
  ) {}

  status() {
    return {
      module: 'ambient-listening',
      status: 'wp28-wp29-ready',
      message:
        'WP-28 transcription + WP-29 SOAP (Bedrock path / stub fallback) active.',
      workPackages: ['WP-28', 'WP-29'],
      endpoints: [
        'POST /encounters/:encounterId/scribe/sessions',
        'POST /scribe/sessions/:sessionId/complete',
        'GET /scribe/sessions/:sessionId',
        'PUT /scribe/sessions/:sessionId/soap-note',
        'POST /scribe/sessions/:sessionId/attest',
      ],
    };
  }

  get transcriptionService() {
    return this.transcription;
  }

  get soapService() {
    return this.soap;
  }
}
