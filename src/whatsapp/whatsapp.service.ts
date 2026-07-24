import {
  Injectable,
  Logger,
  InternalServerErrorException,
  ForbiddenException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import sharp from 'sharp';
import { QwenService } from '../qwen/qwen.service';
import { UserService } from '../user/user.service';
import { SendMessageDto } from './dto/send-message.dto';
import { WhatsAppWebhookPayload } from './interfaces/whatsapp.interface';

@Injectable()
export class WhatsappService {
  private readonly logger = new Logger(WhatsappService.name);
  private readonly processedMessageIds = new Set<string>();

  constructor(
    private readonly configService: ConfigService,
    private readonly qwenService: QwenService,
    private readonly userService: UserService,
  ) {}

  private async getPublicUrl(): Promise<string> {
    const envUrl = this.configService.get<string>('APP_PUBLIC_URL');
    if (envUrl) {
      return envUrl.replace(/\/+$/, '');
    }

    try {
      const res = await fetch('http://127.0.0.1:4040/api/tunnels');
      if (res.ok) {
        const data = (await res.json()) as {
          tunnels?: Array<{ public_url?: string }>;
        };
        const httpsTunnel = data.tunnels?.find((t) =>
          t.public_url?.startsWith('https://'),
        );
        if (httpsTunnel?.public_url) {
          return httpsTunnel.public_url.replace(/\/+$/, '');
        }
      }
    } catch {
      // Fallback if ngrok API is unreachable
    }

    return 'http://localhost:3000';
  }

  async proxyAndConvertImage(imageUrl: string, res: Response): Promise<void> {
    if (!imageUrl) {
      res.status(400).send('Image URL query parameter is required');
      return;
    }

    try {
      const response = await fetch(imageUrl, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        },
      });

      if (!response.ok) {
        this.logger.error(`Failed to fetch original image from ${imageUrl}: ${response.status}`);
        res.status(404).send('Original image not found');
        return;
      }

      const arrayBuffer = await response.arrayBuffer();
      const inputBuffer = Buffer.from(arrayBuffer);

      const jpegBuffer = await sharp(inputBuffer)
        .jpeg({ quality: 85 })
        .toBuffer();

      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(jpegBuffer);
    } catch (err) {
      this.logger.error(`Error converting WebP image to JPEG: ${String(err)}`);
      res.status(500).send('Error processing image');
    }
  }

  verifyWebhook(mode?: string, token?: string, challenge?: string): string {
    const verifyToken = this.configService.get<string>('WHATSAPP_VERIFY_TOKEN');

    if (mode === 'subscribe' && token === verifyToken) {
      this.logger.log('WhatsApp webhook verified successfully.');
      return challenge ?? '';
    }

    this.logger.warn('WhatsApp webhook verification failed: Token mismatch.');
    throw new ForbiddenException('Webhook verification failed: Invalid verify token');
  }

  async markMessageAsReadAndType(messageId: string): Promise<void> {
    const token = this.configService.get<string>('WHATSAPP_TOKEN');
    const phoneNumberId = this.configService.get<string>('WHATSAPP_PHONE_NUMBER_ID');
    const apiVersion = this.configService.get<string>('WHATSAPP_API_VERSION') ?? 'v25.0';

    if (!token || !phoneNumberId || !messageId) {
      return;
    }

    const url = `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`;

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          status: 'read',
          message_id: messageId,
          typing_indicator: {
            type: 'text',
          },
        }),
      });

      const data = (await response.json()) as Record<string, unknown>;
      if (response.ok) {
        this.logger.log(`Marked WhatsApp message ${messageId} as read & typing indicator: ${JSON.stringify(data)}`);
      } else {
        this.logger.warn(`WhatsApp read/typing API returned error ${response.status}: ${JSON.stringify(data)}`);
      }
    } catch (err) {
      this.logger.warn(`Failed to mark message as read and typing: ${String(err)}`);
    }
  }

  async handleIncomingWebhook(
    payload: WhatsAppWebhookPayload,
  ): Promise<{ status: string }> {
    try {
      const entry = payload.entry?.[0];
      const change = entry?.changes?.[0];
      const value = change?.value;
      const message = value?.messages?.[0];

      if (!message) {
        return { status: 'NO_MESSAGE' };
      }

      const sender = message.from;

      if (message.id) {
        if (this.processedMessageIds.has(message.id)) {
          this.logger.log(`Ignoring duplicate WhatsApp message ID: ${message.id}`);
          return { status: 'DUPLICATE_MESSAGE' };
        }
        this.processedMessageIds.add(message.id);

        if (this.processedMessageIds.size > 1000) {
          const first = this.processedMessageIds.values().next().value;
          if (first) {
            this.processedMessageIds.delete(first);
          }
        }

        await this.markMessageAsReadAndType(message.id);
      }

      const text = message.text?.body?.trim() ?? (message as any).interactive?.button_reply?.id ?? '';
      const buttonId = (message as any).interactive?.button_reply?.id;
      const contactName = value?.contacts?.[0]?.profile?.name ?? 'User';

      this.logger.log(`Received text message from ${sender}: ${text}`);

      const account = this.userService.createOrGetAccount(sender);

      if (account.state === 'AWAITING_NAME') {
        const userName = text.length > 0 ? text : contactName;
        this.userService.updateAccount(sender, {
          name: userName,
          state: 'ACTIVE',
        });

        await this.sendInteractiveButtons(
          sender,
          `Nice to meet you, ${userName}! Your Inkstead account is all set up. What items or brands do you usually shop for?`,
          [
            { id: 'btn_phones_tech', title: 'Phones & Tech' },
            { id: 'btn_fashion_shoes', title: 'Fashion & Shoes' },
            { id: 'btn_skip_onboarding', title: 'Skip for now' },
          ],
        );
        return { status: 'EVENT_RECEIVED' };
      }

      if (
        buttonId === 'btn_phones_tech' ||
        buttonId === 'btn_fashion_shoes' ||
        buttonId === 'btn_skip_onboarding' ||
        text === 'Phones & Tech' ||
        text === 'Fashion & Shoes' ||
        text === 'Skip for now'
      ) {
        let categoryPreference = 'General Shopping';
        if (buttonId === 'btn_phones_tech' || text === 'Phones & Tech') {
          categoryPreference = 'Phones & Tech';
        } else if (buttonId === 'btn_fashion_shoes' || text === 'Fashion & Shoes') {
          categoryPreference = 'Fashion & Shoes';
        }

        const existingCategories = account.preferredCategories ?? [];
        if (!existingCategories.includes(categoryPreference) && categoryPreference !== 'General Shopping') {
          existingCategories.push(categoryPreference);
        }

        this.userService.updateAccount(sender, {
          isRegistered: true,
          preferredCategories: existingCategories,
        });

        const welcomeName = account.name ?? 'there';
        const confirmMsg =
          categoryPreference !== 'General Shopping'
            ? `Awesome, ${welcomeName}! I've saved your preference for ${categoryPreference}. What product can I help you find today?`
            : `All set, ${welcomeName}! What product can I help you find today?`;

        await this.sendMessage({
          recipientPhone: sender,
          messageText: confirmMsg,
        });
        return { status: 'EVENT_RECEIVED' };
      }

      this.userService.addChatTurn(sender, 'user', text);

      const aiResponse = await this.qwenService.generateShoppingResponse(sender, text);

      this.userService.addChatTurn(sender, 'assistant', aiResponse);

      const productItems = aiResponse
        .split('===PRODUCT_ITEM===')
        .map((item) => item.trim())
        .filter((item) => item.length > 0);

      if (productItems.length > 1) {
        const introMessage = productItems[0];
        await this.sendMessage({
          recipientPhone: sender,
          messageText: introMessage,
        });

        await new Promise((resolve) => setTimeout(resolve, 500));

        for (let i = 1; i < productItems.length; i++) {
          const rawBlock = productItems[i];

          let imageUrl: string | undefined;
          const imageMatch = rawBlock.match(/\[Image:\s*(https?:\/\/[^\s\]]+)\]/i);
          if (imageMatch) {
            imageUrl = imageMatch[1].trim();
          }

          let buyUrl: string | undefined;
          const urlMatches = Array.from(rawBlock.matchAll(/(https?:\/\/[^\s\]]+)/gi));
          for (const match of urlMatches) {
            const foundUrl = match[1].trim();
            if (foundUrl !== imageUrl) {
              buyUrl = foundUrl;
            }
          }

          let bodyText = rawBlock
            .replace(/\[Image:[^\]]*\]/gi, '')
            .trim();

          if (buyUrl) {
            bodyText = bodyText.replace(buyUrl, '').trim();
          }

          if (buyUrl) {
            await this.sendCtaUrlMessage(sender, bodyText, 'Visit Store', buyUrl, imageUrl);
          } else {
            await this.sendMessage({
              recipientPhone: sender,
              messageText: bodyText,
            });
          }

          if (i < productItems.length - 1) {
            await new Promise((resolve) => setTimeout(resolve, 600));
          }
        }

        await new Promise((resolve) => setTimeout(resolve, 600));

        await this.sendInteractiveButtons(
          sender,
          'How would you like to proceed with your shopping?',
          [
            { id: 'btn_search_more', title: 'Search More' },
            { id: 'btn_compare_prices', title: 'Compare Prices' },
            { id: 'btn_help', title: 'Contact Support' },
          ],
        );
      } else {
        await this.sendMessage({
          recipientPhone: sender,
          messageText: aiResponse,
        });
      }

      return { status: 'EVENT_RECEIVED' };
    } catch (error) {
      this.logger.error(`Error processing AI reply: ${String(error)}`);
      return { status: 'ERROR' };
    }
  }

  async sendCtaUrlMessage(
    recipientPhone: string,
    bodyText: string,
    buttonText: string,
    url: string,
    imageUrl?: string,
  ): Promise<Record<string, unknown>> {
    const token = this.configService.get<string>('WHATSAPP_TOKEN');
    const phoneNumberId = this.configService.get<string>('WHATSAPP_PHONE_NUMBER_ID');
    const apiVersion = this.configService.get<string>('WHATSAPP_API_VERSION') ?? 'v25.0';

    if (!token || !phoneNumberId) {
      throw new InternalServerErrorException(
        'WhatsApp API credentials are missing in configuration',
      );
    }

    const formattedPhone = recipientPhone.replace(/[^\d]/g, '');
    const apiUrl = `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`;

    const interactivePayload: Record<string, unknown> = {
      type: 'cta_url',
      body: {
        text: bodyText,
      },
      action: {
        name: 'cta_url',
        parameters: {
          display_text: buttonText,
          url: url,
        },
      },
    };

    if (imageUrl && (imageUrl.startsWith('http://') || imageUrl.startsWith('https://'))) {
      const publicBase = await this.getPublicUrl();
      const proxyUrl = `${publicBase}/whatsapp/image-proxy?url=${encodeURIComponent(imageUrl)}`;

      interactivePayload.header = {
        type: 'image',
        image: {
          link: proxyUrl,
        },
      };
    }

    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: formattedPhone,
        type: 'interactive',
        interactive: interactivePayload,
      }),
    });

    const responseData = (await response.json()) as Record<string, unknown>;

    if (!response.ok) {
      if (interactivePayload.header) {
        this.logger.warn(`CTA URL message with image header failed. Retrying without image header...`);
        delete interactivePayload.header;

        const retryResponse = await fetch(apiUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            to: formattedPhone,
            type: 'interactive',
            interactive: interactivePayload,
          }),
        });

        const retryData = (await retryResponse.json()) as Record<string, unknown>;
        if (retryResponse.ok) {
          this.logger.log(`WhatsApp CTA URL message sent successfully without image header to ${formattedPhone}`);
          return retryData;
        }
      }

      this.logger.error(`Failed to send CTA URL message: ${JSON.stringify(responseData)}`);
      return this.sendMessage({ recipientPhone, messageText: `${bodyText}\n\n${url}` });
    }

    this.logger.log(`WhatsApp CTA URL message sent successfully to ${formattedPhone}`);
    return responseData;
  }

  async sendInteractiveButtons(
    recipientPhone: string,
    bodyText: string,
    buttons: Array<{ id: string; title: string }>,
  ): Promise<Record<string, unknown>> {
    const token = this.configService.get<string>('WHATSAPP_TOKEN');
    const phoneNumberId = this.configService.get<string>('WHATSAPP_PHONE_NUMBER_ID');
    const apiVersion = this.configService.get<string>('WHATSAPP_API_VERSION') ?? 'v25.0';

    if (!token || !phoneNumberId) {
      throw new InternalServerErrorException(
        'WhatsApp API credentials are missing in configuration',
      );
    }

    const formattedPhone = recipientPhone.replace(/[^\d]/g, '');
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
        type: 'interactive',
        interactive: {
          type: 'button',
          body: {
            text: bodyText,
          },
          action: {
            buttons: buttons.map((btn) => ({
              type: 'reply',
              reply: {
                id: btn.id,
                title: btn.title,
              },
            })),
          },
        },
      }),
    });

    const responseData = (await response.json()) as Record<string, unknown>;

    if (!response.ok) {
      this.logger.error(`Failed to send interactive buttons: ${JSON.stringify(responseData)}`);
      throw new InternalServerErrorException(
        `Meta API error: ${(responseData as { error?: { message?: string } }).error?.message ?? 'Unknown error'}`,
      );
    }

    this.logger.log(`Interactive buttons sent successfully to ${formattedPhone}`);
    return responseData;
  }

  async sendMessage(
    dto: SendMessageDto,
  ): Promise<Record<string, unknown>> {
    const token = this.configService.get<string>('WHATSAPP_TOKEN');
    const phoneNumberId = this.configService.get<string>('WHATSAPP_PHONE_NUMBER_ID');
    const apiVersion = this.configService.get<string>('WHATSAPP_API_VERSION') ?? 'v25.0';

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
      this.logger.error(`Failed to send message: ${JSON.stringify(responseData)}`);
      throw new InternalServerErrorException(
        `Meta API error: ${(responseData as { error?: { message?: string } }).error?.message ?? 'Unknown error'}`,
      );
    }

    this.logger.log(`WhatsApp message sent successfully to ${formattedPhone}`);
    return responseData;
  }
}
