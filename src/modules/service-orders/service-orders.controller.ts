import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/permissions.decorator';
import { TenancyService } from '../../common/tenancy/tenancy.service';
import { currentTenantId, getProductionFallbackTenantId } from '../../common/tenancy/tenant-context';
import { AuthenticatedAccount } from '../accounts/accounts.service';
import { CreateServiceOrderDto } from './dto/create-service-order.dto';
import { CompleteServiceOrderDto } from './dto/complete-service-order.dto';
import { PatientNotificationDto } from './dto/patient-notification.dto';
import { ServiceOrdersService } from './service-orders.service';

@ApiTags('service-orders')
@Controller()
export class ServiceOrdersController {
  constructor(
    private readonly orders: ServiceOrdersService,
    private readonly tenancy: TenancyService,
  ) {}

  private tenantId(req: Request): string {
    const resolved =
      currentTenantId() ??
      this.tenancy.resolveTenantId(req.headers as Record<string, string>) ??
      getProductionFallbackTenantId();
    if (!resolved) {
      throw new BadRequestException('Tenant context is required.');
    }
    return resolved;
  }

  @Post('consultation-notes/:noteId/service-orders')
  @HttpCode(201)
  @RequirePermission('clinical:write')
  @ApiOperation({ summary: 'WP-172: Create service order on legal consultation note' })
  @ApiHeader({ name: 'x-tenant-id', required: false })
  createForNote(
    @Param('noteId', ParseUUIDPipe) noteId: string,
    @Body() body: CreateServiceOrderDto,
    @Req() req: Request,
    @CurrentUser() user: AuthenticatedAccount,
  ) {
    const idempotencyKey = req.header('idempotency-key') ?? body.idempotencyKey;
    return this.orders.createForNote(this.tenantId(req), noteId, user, {
      ...body,
      idempotencyKey,
    });
  }

  @Get('consultation-notes/:noteId/service-orders')
  @ApiOperation({ summary: 'WP-172: List service orders for legal consultation note' })
  listForNote(
    @Param('noteId', ParseUUIDPipe) noteId: string,
    @Req() req: Request,
  ) {
    return this.orders.listForNote(this.tenantId(req), noteId);
  }

  @Get('service-orders/:orderId')
  @ApiOperation({ summary: 'WP-172: Get service order detail' })
  getOrder(
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Req() req: Request,
  ) {
    return this.orders.getOrder(this.tenantId(req), orderId);
  }

  @Post('service-orders/:orderId/start')
  @HttpCode(200)
  @RequirePermission('clinical:write')
  @ApiOperation({ summary: 'WP-172: Record clinician start of actual service performance' })
  startOrder(
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Req() req: Request,
    @CurrentUser() user: AuthenticatedAccount,
  ) {
    return this.orders.startOrder(this.tenantId(req), orderId, user);
  }

  @Post('service-orders/:orderId/complete')
  @HttpCode(200)
  @RequirePermission('clinical:write')
  @ApiOperation({ summary: 'WP-172: Complete service and calculate measured minutes/units' })
  completeOrder(
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() body: CompleteServiceOrderDto,
    @Req() req: Request,
    @CurrentUser() user: AuthenticatedAccount,
  ) {
    return this.orders.completeOrder(this.tenantId(req), orderId, user, body);
  }

  @Post('service-orders/:orderId/patient-notification')
  @HttpCode(200)
  @RequirePermission('clinical:write')
  @ApiOperation({ summary: 'WP-174: Record patient notification and decision before service release' })
  recordPatientNotification(
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() body: PatientNotificationDto,
    @Req() req: Request,
    @CurrentUser() user: AuthenticatedAccount,
  ) {
    return this.orders.recordPatientNotification(this.tenantId(req), orderId, user, body);
  }
}
