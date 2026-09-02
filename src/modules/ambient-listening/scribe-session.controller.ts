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
import { TenancyService } from '../../common/tenancy/tenancy.service';
import { AttestSoapNoteDto } from './dto/attest-soap-note.dto';
import { CompleteTranscriptionDto } from './dto/complete-transcription.dto';
import { StartScribeSessionDto } from './dto/start-scribe-session.dto';
import { UpdateSoapNoteDto } from './dto/update-soap-note.dto';
import { UploadAudioChunkDto } from './dto/upload-audio-chunk.dto';
import { SoapGenerationService } from './services/soap-generation.service';
import { TranscriptionService } from './services/transcription.service';

/**
 * WP-28 + WP-29 routes. Kept inside ambient-listening (no separate scribe module).
 */
@ApiTags('ambient-listening')
@Controller()
export class ScribeSessionController {
  constructor(
    private readonly transcription: TranscriptionService,
    private readonly soap: SoapGenerationService,
    private readonly tenancy: TenancyService,
  ) {}

  @Post('encounters/:encounterId/scribe/sessions')
  @HttpCode(202)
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
    const tenantId = this.tenancy.resolveTenantId(headers);
    return this.transcription.initializeStreamingSession({
      tenantId: tenantId || '',
      encounterId,
      patientId: body.patientId,
      clinicianId: body.clinicianId,
      sessionType: body.sessionType,
    });
  }

  @Post('scribe/sessions/:sessionId/chunks')
  @HttpCode(200)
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
  @ApiOperation({
    summary: 'WP-28 finalize transcription + trigger WP-29 SOAP generation',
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
    const soap = await this.soap.generateSoapNote(sessionId);
    return {
      status: result.status,
      data: {
        ...result.data,
        soapNoteId: soap.noteId,
        soapStatus: soap.status,
        soapStub: soap.stub,
      },
    };
  }

  @Get('scribe/sessions/:sessionId')
  @ApiOperation({
    summary: 'WP-28/29: Read scribe session, transcript, and SOAP if present',
  })
  async getSession(@Param('sessionId', ParseUUIDPipe) sessionId: string) {
    return this.transcription.getScribeSession(sessionId);
  }

  @Put('scribe/sessions/:sessionId/soap-note')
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
  @ApiOperation({ summary: 'WP-29: Clinician attests SOAP note (locks note)' })
  @ApiBody({ type: AttestSoapNoteDto })
  async attest(
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Body() body: AttestSoapNoteDto,
  ) {
    const attested = await this.soap.attestSoapNote(sessionId, body);
    return { data: attested };
  }
}
