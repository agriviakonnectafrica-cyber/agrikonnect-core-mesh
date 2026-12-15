import { Global, Module } from '@nestjs/common';
import { ExternalConfigService } from '../config/config.service';
import { DatabaseService } from '../database/database.module';
import { IdempotencyService, TransactionalOutbox } from './idempotency';

@Global()
@Module({
  providers: [
    {
      provide: TransactionalOutbox,
      inject: [DatabaseService],
      useFactory: (database: DatabaseService) => new TransactionalOutbox(database)
    },
    {
      provide: IdempotencyService,
      inject: [DatabaseService, ExternalConfigService],
      useFactory: (database: DatabaseService, config: ExternalConfigService) => new IdempotencyService(database, config)
    }
  ],
  exports: [TransactionalOutbox, IdempotencyService]
})
export class CoreOutboxModule {}

export { IdempotencyService, TransactionalOutbox } from './idempotency';