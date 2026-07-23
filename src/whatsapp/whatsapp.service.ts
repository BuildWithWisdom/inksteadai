import {
  Injectable,
  UnauthorizedException,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SendMessageDto } from './dto/send-message.dto';
import type { WhatsAppWebhookPayload } from './interfaces/whatsapp.interface';

@Injectable()
export class WhatsappService {
  private readonly logger = new Logger(WhatsappService.name);

  constructor(private readonly configService: ConfigService) {}

  verifyWebhook(mode?: string, token?: string, challenge?: string): string {
    const verifyToken = this.configService.get<string>('WHATSAPP_VERIFY_TOKEN');

    if (mode === 'subscribe' && token === verifyToken) {
      this.logger.log('Webhook subscription verified successfully');
      return challenge ?? '';
    }

    this.logger.error('Webhook verification failed: token mismatch');
    throw new UnauthorizedException('Invalid verify token');
  }

  async handleIncomingWebhook(
    payload: WhatsAppWebhookPayload,
  ): Promise<{ status: string }> {
    if (payload.object !== 'whatsapp_business_account') {
      return { status: 'ignored' };
    }

    const entries = payload.entry ?? [];
    for (const entry of entries) {
      for (const change of entry.changes) {
        const value = change.value;
        const messages = value.messages ?? [];

        for (const message of messages) {
          const sender = message.from;
          const text = message.text?.body ?? '';
          this.logger.log(`Received WhatsApp message from ${sender}: ${text}`);
        }
      }
    }

    return { status: 'success' };
  }

  async sendMessage(
    dto: SendMessageDto,
  ): Promise<Record<string, unknown>> {
    const token = this.configService.get<string>('WHATSAPP_TOKEN');
    const phoneNumberId = this.configService.get<string>(
      'WHATSAPP_PHONE_NUMBER_ID',
    );
    const apiVersion =
      this.configService.get<string>('WHATSAPP_API_VERSION') ?? 'v21.0';

    if (!token || !phoneNumberId) {
      throw new InternalServerErrorException(
        'WhatsApp API credentials are missing in configuration',
      );
    }

    const formattedPhone = dto.recipientPhone.replace(/[^\d]/g, '');
    const url = `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`;

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: formattedPhone,
        type: 'text',
        text: {
          preview_url: false,
          body: dto.messageText,
        },
      }),
    });

    const responseData = (await response.json()) as Record<string, unknown>;

    if (!response.ok) {
      this.logger.error(
        `Failed to send message: ${JSON.stringify(responseData)}`,
      );
      throw new InternalServerErrorException(
        `Meta API error: ${(responseData as { error?: { message?: string } }).error?.message ?? 'Unknown error'}`,
      );
    }

    this.logger.log(`WhatsApp message sent successfully to ${formattedPhone}`);
    return responseData;
  }
}
