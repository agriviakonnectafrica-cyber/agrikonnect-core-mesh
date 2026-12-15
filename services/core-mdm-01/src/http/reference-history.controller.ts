import { Controller, Get, Param, Query } from '@nestjs/common';
import { RequireScopes } from '@agrikonnect/core-common';
import { ReferenceHistoryService } from '../history/reference-history.service';
import { Page, ReferenceChangeHistoryResponse } from '../domain/reference.types';
import { requireUuidV7 } from './http.support';

/**
 * Historique en consultation immuable : lecture seule, aucun verbe d'écriture.
 * `previousValue` / `newValue` restent en base et ne sont jamais exposés.
 */
@Controller('/api/v1/reference-change-history')
export class ReferenceHistoryController {
  constructor(private readonly history: ReferenceHistoryService) {}

  @Get()
  @RequireScopes('core_mdm_01.read')
  list(@Query() query: Record<string, string | undefined>): Promise<Page<ReferenceChangeHistoryResponse>> {
    return this.history.list(query);
  }

  @Get(':id')
  @RequireScopes('core_mdm_01.read')
  get(@Param('id') id: string): Promise<ReferenceChangeHistoryResponse> {
    return this.history.get(requireUuidV7(id));
  }
}
