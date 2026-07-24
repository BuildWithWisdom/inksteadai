import {
  Controller,
  Get,
  Post,
  Body,
  Query,
  Res,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import type { Response } from 'express';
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
  handleWebhook(@Body() payload: WhatsAppWebhookPayload): { status: string } {
    void this.whatsappService.handleIncomingWebhook(payload);
    return { status: 'EVENT_RECEIVED' };
  }

  @Get('image-proxy')
  async proxyImage(
    @Query('url') imageUrl: string,
    @Res() res: Response,
  ): Promise<void> {
    await this.whatsappService.proxyAndConvertImage(imageUrl, res);
  }

  @Post('send')
  async sendMessage(
    @Body() dto: SendMessageDto,
  ): Promise<Record<string, unknown>> {
    return this.whatsappService.sendMessage(dto);
  }
}
