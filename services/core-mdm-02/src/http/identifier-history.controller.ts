import { Controller, Get, Inject, Param, UseGuards } from '@nestjs/common';
import { OidcAuthGuard, RequireScopes } from '@agrikonnect/core-common';
import { requireUuidV7 } from './http.support';
import { HistoryService } from '../mapping/history.service';
import { IdentifierMappingHistoryResponse, IdentifierMappingValidationResponse } from '../domain/mapping.types';

/**
 * Consultation de premier niveau — `GET /identifier-mapping-history/{id}` et
 * `GET /identifier-mapping-validations/{id}` (contrat OpenAPI MDM-02).
 * Lecture seule, scope `core_mdm_02.read`.
 */
@Controller('api/v1/identifier-mapping-history')
export class IdentifierMappingHistoryController {
  constructor(@Inject(HistoryService) private readonly history: HistoryService) {}

  @Get(':id')
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_mdm_02.read')
  get(@Param('id') id: string): Promise<IdentifierMappingHistoryResponse> {
    return this.history.getHistory(requireUuidV7(id));
  }
}

@Controller('api/v1/identifier-mapping-validations')
export class IdentifierMappingValidationController {
  constructor(@Inject(HistoryService) private readonly history: HistoryService) {}

  @Get(':id')
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_mdm_02.read')
  get(@Param('id') id: string): Promise<IdentifierMappingValidationResponse> {
    return this.history.getValidation(requireUuidV7(id));
  }
}
