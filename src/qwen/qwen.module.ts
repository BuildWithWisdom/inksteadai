import { Module } from '@nestjs/common';
import { QwenService } from './qwen.service';
import { SerperModule } from '../serper/serper.module';
import { UserModule } from '../user/user.module';

@Module({
  imports: [SerperModule, UserModule],
  providers: [QwenService],
  exports: [QwenService],
})
export class QwenModule {}
