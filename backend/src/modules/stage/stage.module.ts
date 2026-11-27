import { Global, Module } from '@nestjs/common';
import { StageController } from './stage.controller';
import { StageStoreService } from './stage-store.service';

@Global()
@Module({
  controllers: [StageController],
  providers: [StageStoreService],
  exports: [StageStoreService],
})
export class StageModule {}
