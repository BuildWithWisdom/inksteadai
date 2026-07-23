import {
  Controller,
  Get,
  Post,
  Body,
  Query,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { WhatsappService } from './whatsapp.service';
import { SendMessageDto } from './dto/send-message.dto';
import type { WhatsAppWebhookPayload } from './interfaces/whatsapp.interface';

@Controller('whatsapp')
export class WhatsappController {
  constructor(private readonly whatsappService: WhatsappService) {}

  @Get('webhook')
  verifyWebhook(
    @Query('hub.mode') mode?: string,
    @Query('hub.verify_token') token?: string,
    @Query('hub.challenge') challenge?: string,
  ): string {
    return this.whatsappService.verifyWebhook(mode, token, challenge);
  }

  @Post('webhook')
  @HttpCode(HttpStatus.OK)
  async handleWebhook(
    @Body() payload: WhatsAppWebhookPayload,
  ): Promise<{ status: string }> {
    return this.whatsappService.handleIncomingWebhook(payload);
  }

  @Post('send')
  async sendMessage(
    @Body() dto: SendMessageDto,
  ): Promise<Record<string, unknown>> {
    return this.whatsappService.sendMessage(dto);
  }
}
