import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import { ApiBody, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '../../common/decorators/permissions.decorator';
import { TenancyService } from '../../common/tenancy/tenancy.service';
import { currentTenantId, getProductionFallbackTenantId } from '../../common/tenancy/tenant-context';
import { AttestSoapNoteDto } from './dto/attest-soap-note.dto';
import { CompleteTranscriptionDto } from './dto/complete-transcription.dto';
import { StartScribeSessionDto } from './dto/start-scribe-session.dto';
import { UpdateSoapNoteDto } from './dto/update-soap-note.dto';
import { UploadAudioChunkDto } from './dto/upload-audio-chunk.dto';
import { CodingSuggestionService } from './services/coding-suggestion.service';
import { SoapGenerationService } from './services/soap-generation.service';
import { TranscriptionService } from './services/transcription.service';

/**
 * WP-28 + WP-29 + WP-30 routes. Kept inside ambient-listening (no separate scribe module).
 */
@ApiTags('ambient-listening')
@Controller()
export class ScribeSessionController {
  constructor(
    private readonly transcription: TranscriptionService,
    private readonly soap: SoapGenerationService,
    private readonly coding: CodingSuggestionService,
    private readonly tenancy: TenancyService,
  ) {}

  @Post('encounters/:encounterId/scribe/sessions')
  @HttpCode(201)
  @RequirePermission('clinical:write')
  @ApiOperation({
    summary: 'WP-28: Open scribe session and return streaming credentials',
  })
  @ApiHeader({ name: 'x-tenant-id', required: false })
  @ApiBody({ type: StartScribeSessionDto })
  async startSession(
    @Param('encounterId', ParseUUIDPipe) encounterId: string,
    @Body() body: StartScribeSessionDto,
    @Headers() headers: Record<string, string | string[] | undefined>,
  ) {
    const tenantId =
      currentTenantId() ??
      this.tenancy.resolveTenantId(headers) ??
      getProductionFallbackTenantId();
    return this.transcription.initializeStreamingSession({
      tenantId: tenantId || '',
      encounterId,
      patientId: body.patientId,
      clinicianId: body.clinicianId,
      sessionType: body.sessionType,
      consentReference: body.consentReference,
      locale: body.locale,
    });
  }

  @Post('scribe/sessions/:sessionId/chunks')
  @HttpCode(200)
  @RequirePermission('clinical:write')
  @ApiOperation({ summary: 'WP-28: Upload an audio chunk for a scribe session' })
  @ApiHeader({ name: 'x-stream-token', required: false })
  @ApiBody({ type: UploadAudioChunkDto })
  async uploadChunk(
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Body() body: UploadAudioChunkDto,
    @Headers('x-stream-token') streamToken?: string,
  ) {
    const buffer = Buffer.from(body.audioContentBase64, 'base64');
    return this.transcription.receiveAudioChunk(
      sessionId,
      body.chunkSequence,
      buffer,
      body.audioContentType,
      streamToken,
    );
  }

  @Post('scribe/sessions/:sessionId/complete')
  @HttpCode(202)
  @RequirePermission('clinical:write')
  @ApiOperation({
    summary: 'WP-28 finalize transcription + WP-29 SOAP + WP-30 coding suggestions',
  })
  @ApiBody({ type: CompleteTranscriptionDto, required: false })
  async complete(
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Body() body: CompleteTranscriptionDto,
  ) {
    const result = await this.transcription.finalizeTranscription(
      sessionId,
      body ?? {},
    );

    try {
      const soap = await this.soap.generateSoapNote(sessionId);
      let coding: Awaited<
        ReturnType<CodingSuggestionService['generateCodingSuggestions']>
      > | null = null;
      let codingFailed = false;
      let codingFailureReason: string | undefined;

      try {
        coding = await this.coding.generateCodingSuggestions(sessionId);
      } catch (codingErr) {
        codingFailed = true;
        codingFailureReason =
          codingErr instanceof Error
            ? codingErr.message
            : 'Coding suggestion generation failed';
        await this.coding.recordGenerationFailure(sessionId, codingFailureReason);
      }

      return {
        status: result.status,
        data: {
          ...result.data,
          soapNoteId: soap.noteId,
          soapStatus: soap.status,
          soapStub: soap.stub,
          codingSuggestionsReady: Boolean(coding),
          claimsReadinessScore: coding?.claimsReadinessScore ?? null,
          codingStub: coding?.stub ?? null,
          codingGenerationFailed: codingFailed,
          codingFailureReason,
        },
      };
    } catch (err) {
      const reason =
        err instanceof Error ? err.message : 'SOAP generation failed';
      await this.soap.recordGenerationFailure(sessionId, reason);
      return {
        status: result.status,
        data: {
          ...result.data,
          soapGenerationFailed: true,
          soapFailureReason: reason,
        },
      };
    }
  }

  @Get('scribe/sessions/:sessionId')
  @RequirePermission('clinical:read')
  @ApiOperation({
    summary: 'WP-28/29/30: Read scribe session, transcript, SOAP, coding suggestions',
  })
  async getSession(@Param('sessionId', ParseUUIDPipe) sessionId: string) {
    return this.transcription.getScribeSession(sessionId);
  }

  @Put('scribe/sessions/:sessionId/soap-note')
  @RequirePermission('clinical:write')
  @ApiOperation({ summary: 'WP-29: Clinician edits SOAP note sections' })
  @ApiBody({ type: UpdateSoapNoteDto })
  async updateSoap(
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Body() body: UpdateSoapNoteDto,
  ) {
    const updated = await this.soap.updateSoapNote(sessionId, body);
    return {
      data: {
        noteId: updated.noteId,
        status: updated.status,
        editCount: updated.editCount,
        message: 'SOAP note updated. Ready for attestation.',
      },
    };
  }

  @Post('scribe/sessions/:sessionId/attest')
  @HttpCode(200)
  @RequirePermission('clinical:sign')
  @ApiOperation({ summary: 'WP-29: Clinician attests SOAP note (locks note)' })
  @ApiBody({ type: AttestSoapNoteDto })
  async attest(
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Body() body: AttestSoapNoteDto,
  ) {
    const attested = await this.soap.attestSoapNote(sessionId, body);

    try {
      await this.coding.generateCodingSuggestions(sessionId);
    } catch (err) {
      const reason =
        err instanceof Error ? err.message : 'Coding refresh after attestation failed';
      await this.coding.recordGenerationFailure(sessionId, reason);
    }

    return { data: attested };
  }
}
