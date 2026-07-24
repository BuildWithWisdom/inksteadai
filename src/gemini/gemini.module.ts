import { Module } from '@nestjs/common';
import { GeminiService } from './gemini.service';
import { QwenModule } from '../qwen/qwen.module';
import { UserModule } from '../user/user.module';

@Module({
  imports: [QwenModule, UserModule],
  providers: [GeminiService],
  exports: [GeminiService],
})
export class GeminiModule {}
