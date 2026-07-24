import { Module } from '@nestjs/common';
import { WhatsappController } from './whatsapp.controller';
import { WhatsappService } from './whatsapp.service';
import { GeminiModule } from '../gemini/gemini.module';
import { QwenModule } from '../qwen/qwen.module';
import { UserModule } from '../user/user.module';

@Module({
  imports: [GeminiModule, QwenModule, UserModule],
  controllers: [WhatsappController],
  providers: [WhatsappService],
  exports: [WhatsappService],
})
export class WhatsappModule {}
