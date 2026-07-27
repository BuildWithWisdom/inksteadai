import { QwenService } from '../qwen/qwen.service';
import { UserService } from '../user/user.service';
import { ConfigHelper } from '../common/config';
import { WhatsAppWebhookPayload } from './interfaces/whatsapp.interface';

export interface SendMessageDto {
  recipientPhone: string;
  messageText: string;
}

export class WhatsappService {
  private readonly processedMessageIds = new Set<string>();

  constructor(
    private readonly qwenService: QwenService,
    private readonly userService: UserService,
  ) { }

  private async getPublicUrl(): Promise<string> {
    const envUrl = ConfigHelper.get('APP_PUBLIC_URL');
    if (envUrl && envUrl.startsWith('https://')) {
      return envUrl.replace(/\/+$/, '');
    }

    return 'https://inksteadai.aguowisdom.workers.dev';
  }

  async proxyAndConvertImage(imageUrl: string): Promise<{ buffer?: Uint8Array; status: number; contentType: string }> {
    if (!imageUrl) {
      return { status: 400, contentType: 'text/plain' };
    }

    try {
      const response = await fetch(imageUrl, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
          Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
          Referer: 'https://www.google.com/',
        },
      });

      if (!response.ok) {
        console.error(`Failed to fetch original image from ${imageUrl}: ${response.status}`);
        return { status: 404, contentType: 'text/plain' };
      }

      const arrayBuffer = await response.arrayBuffer();
      const inputBytes = new Uint8Array(arrayBuffer);
      const responseContentType = response.headers.get('content-type') || 'image/jpeg';

      try {
        const { PhotonImage } = await import('@cf-wasm/photon/workerd');
        const inputImage = PhotonImage.new_from_byteslice(inputBytes);
        const jpegBytes = inputImage.get_bytes_jpeg(85);
        inputImage.free();

        return {
          buffer: jpegBytes,
          status: 200,
          contentType: 'image/jpeg',
        };
      } catch (wasmErr) {
        console.warn(`[WhatsappService] WASM image conversion fallback: ${String(wasmErr)}`);
        return {
          buffer: inputBytes,
          status: 200,
          contentType: responseContentType,
        };
      }
    } catch (err) {
      console.error(`Error proxying image: ${String(err)}`);
      return { status: 500, contentType: 'text/plain' };
    }
  }

  verifyWebhook(mode?: string, token?: string, challenge?: string): string {
    const verifyToken = ConfigHelper.get('WHATSAPP_VERIFY_TOKEN');

    if (mode === 'subscribe' && token === verifyToken) {
      console.log('[WhatsappService] WhatsApp webhook verified successfully.');
      return challenge ?? '';
    }

    console.warn('[WhatsappService] WhatsApp webhook verification failed: Token mismatch.');
    throw new Error('Webhook verification failed: Invalid verify token');
  }

  async markMessageAsReadAndType(messageId: string): Promise<void> {
    const token = ConfigHelper.get('WHATSAPP_TOKEN');
    const phoneNumberId = ConfigHelper.get('WHATSAPP_PHONE_NUMBER_ID');
    const apiVersion = ConfigHelper.get('WHATSAPP_API_VERSION') ?? 'v25.0';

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
        console.log(`[WhatsappService] Marked WhatsApp message ${messageId} as read & typing indicator: ${JSON.stringify(data)}`);
      } else {
        console.warn(`[WhatsappService] WhatsApp read/typing API returned error ${response.status}: ${JSON.stringify(data)}`);
      }
    } catch (err) {
      console.warn(`[WhatsappService] Failed to mark message as read and typing: ${String(err)}`);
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
          console.log(`[WhatsappService] Ignoring duplicate WhatsApp message ID: ${message.id}`);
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

      const buttonId = (message as any).interactive?.button_reply?.id;
      const buttonTitle = (message as any).interactive?.button_reply?.title;
      const rawText = message.text?.body?.trim() ?? '';
      const text = buttonTitle ?? rawText;
      const contactName = value?.contacts?.[0]?.profile?.name ?? 'User';

      console.log(`[WhatsappService] Received message from ${sender} (${contactName}): text="${text}", buttonId="${buttonId ?? 'none'}"`);

      let account = await this.userService.getAccountAsync(sender);

      if (!account || !account.isRegistered) {
        if (!account) {
          account = await this.userService.createOrGetAccountAsync(sender);
        }

        const analysis = await this.qwenService.parseOnboardingIntent(text, account.state);

        if (account.state === 'AWAITING_NAME') {
          if (analysis.intent === 'NAME_PROVIDED' && analysis.extractedName) {
            const userName = analysis.extractedName;
            account = await this.userService.updateAccountAsync(sender, {
              name: userName,
              state: 'AWAITING_STORE',
            });

            await this.sendInteractiveButtons(
              sender,
              `Nice to meet you, ${userName}! Which online stores do you prefer to shop from?`,
              [
                { id: 'btn_store_jumia', title: 'Jumia' },
                { id: 'btn_store_konga', title: 'Konga' },
                { id: 'btn_store_all', title: 'All Stores' },
              ],
            );
            return { status: 'EVENT_RECEIVED' };
          } else {
            const replyMsg =
              analysis.aiAnswerText ??
              'Welcome to Inkstead AI! I am your AI personal shopping assistant. What preferred name should I call you?';

            await this.sendMessage({
              recipientPhone: sender,
              messageText: replyMsg,
            });
            return { status: 'EVENT_RECEIVED' };
          }
        }

        if (account.state === 'AWAITING_STORE') {
          if (analysis.intent === 'QUESTION_OR_GREETING' && analysis.aiAnswerText) {
            await this.sendMessage({
              recipientPhone: sender,
              messageText: analysis.aiAnswerText,
            });
            await new Promise((resolve) => setTimeout(resolve, 500));
            await this.sendInteractiveButtons(
              sender,
              'Which online stores do you prefer to shop from?',
              [
                { id: 'btn_store_jumia', title: 'Jumia' },
                { id: 'btn_store_konga', title: 'Konga' },
                { id: 'btn_store_all', title: 'All Stores' },
              ],
            );
            return { status: 'EVENT_RECEIVED' };
          }

          let preferredStores: string[] = [];
          if (buttonId === 'btn_store_jumia' || text.toLowerCase() === 'jumia') {
            preferredStores = ['Jumia'];
          } else if (buttonId === 'btn_store_konga' || text.toLowerCase() === 'konga') {
            preferredStores = ['Konga'];
          } else if (buttonId === 'btn_store_all' || text.toLowerCase() === 'all stores' || text.toLowerCase().includes('don') || text.toLowerCase().includes('any')) {
            preferredStores = ['All Stores'];
          } else if (analysis.selectedStores && analysis.selectedStores.length > 0) {
            preferredStores = analysis.selectedStores;
          } else {
            preferredStores = ['All Stores'];
          }

          account = await this.userService.updateAccountAsync(sender, {
            preferredStores,
            state: 'AWAITING_CATEGORY',
          });

          await this.sendInteractiveButtons(
            sender,
            'Got it! What item categories are you most interested in?',
            [
              { id: 'btn_phones_tech', title: 'Phones & Tech' },
              { id: 'btn_fashion_shoes', title: 'Fashion & Shoes' },
              { id: 'btn_skip_onboarding', title: 'Skip for now' },
            ],
          );
          return { status: 'EVENT_RECEIVED' };
        }

        if (account.state === 'AWAITING_CATEGORY') {
          const isSkip =
            buttonId === 'btn_skip_onboarding' ||
            analysis.intent === 'SKIP_ONBOARDING' ||
            text.toLowerCase().includes('skip');

          let categoryPreference = 'General Shopping';
          if (!isSkip) {
            if (buttonId === 'btn_phones_tech' || text.toLowerCase().includes('phone') || text.toLowerCase().includes('tech')) {
              categoryPreference = 'Phones & Tech';
            } else if (buttonId === 'btn_fashion_shoes' || text.toLowerCase().includes('fashion') || text.toLowerCase().includes('shoe')) {
              categoryPreference = 'Fashion & Shoes';
            } else if (analysis.selectedCategory) {
              categoryPreference = analysis.selectedCategory;
            }
          }

          const existingCategories = account.preferredCategories ?? [];
          if (!isSkip && !existingCategories.includes(categoryPreference) && categoryPreference !== 'General Shopping') {
            existingCategories.push(categoryPreference);
          }

          account = await this.userService.updateAccountAsync(sender, {
            isRegistered: true,
            state: 'ACTIVE',
            preferredCategories: existingCategories,
          });

          const userName = account.name ?? contactName;
          const confirmMsg = `All set, ${userName}! What product can I help you find today?`;

          await this.sendMessage({
            recipientPhone: sender,
            messageText: confirmMsg,
          });
          return { status: 'EVENT_RECEIVED' };
        }
      }

      await this.userService.addChatTurnAsync(sender, 'user', text);

      const aiResponse = await this.qwenService.generateShoppingResponse(
        sender,
        text,
        async (progressText) => {
          await this.sendMessage({
            recipientPhone: sender,
            messageText: progressText,
          });
        },
      );

      await this.userService.addChatTurnAsync(sender, 'assistant', aiResponse);

      const searchResults = this.qwenService.getLastSearchResults(sender);

      if (searchResults && searchResults.length > 0) {
        const parts = aiResponse.split('===PRODUCTS_SECTION===').map((p) => p.trim());
        const summaryText = parts[0] || '';
        const recommendationText = parts[1] || '';

        if (summaryText.length > 0) {
          await this.sendMessage({
            recipientPhone: sender,
            messageText: summaryText,
          });
          await new Promise((resolve) => setTimeout(resolve, 500));
        }

        for (let i = 0; i < searchResults.length; i++) {
          const item = searchResults[i];
          const title = item.title;
          const priceStr = item.price ? `\nPrice: ${item.price}` : '';
          const sourceStr = item.source ? `\nStore: ${item.source}` : '';
          const bodyText = `${title}${priceStr}${sourceStr}`;
          const imageUrl = item.imageUrl && item.imageUrl !== 'NONE' ? item.imageUrl : undefined;
          const buyUrl = item.link;

          await this.sendCtaUrlMessage(sender, bodyText, 'Visit Store', buyUrl, imageUrl);

          if (i < searchResults.length - 1) {
            await new Promise((resolve) => setTimeout(resolve, 600));
          }
        }

        if (recommendationText.length > 0) {
          await new Promise((resolve) => setTimeout(resolve, 600));
          await this.sendMessage({
            recipientPhone: sender,
            messageText: recommendationText,
          });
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
      console.error(`[WhatsappService] Error processing AI reply: ${String(error)}`);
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
    const token = ConfigHelper.get('WHATSAPP_TOKEN');
    const phoneNumberId = ConfigHelper.get('WHATSAPP_PHONE_NUMBER_ID');
    const apiVersion = ConfigHelper.get('WHATSAPP_API_VERSION') ?? 'v25.0';

    if (!token || !phoneNumberId) {
      throw new Error('WhatsApp API credentials are missing in configuration');
    }

    const formattedPhone = recipientPhone.replace(/[^\d]/g, '');
    const apiUrl = `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`;

    const cleanButtonText = buttonText.slice(0, 20);
    const cleanUrl = url.trim();
    const cleanBodyText = bodyText.slice(0, 1024);

    const interactivePayload: Record<string, unknown> = {
      type: 'cta_url',
      body: {
        text: cleanBodyText,
      },
      action: {
        name: 'cta_url',
        parameters: {
          display_text: cleanButtonText,
          url: cleanUrl,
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
        console.warn(`[WhatsappService] CTA URL message with image header failed. Retrying without image header...`);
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
          console.log(`[WhatsappService] WhatsApp CTA URL message sent successfully without image header to ${formattedPhone}`);
          return retryData;
        }
      }

      console.error(`[WhatsappService] Failed to send CTA URL message: ${JSON.stringify(responseData)}`);
      return this.sendMessage({ recipientPhone, messageText: `${bodyText}\n\n${url}` });
    }

    console.log(`[WhatsappService] WhatsApp CTA URL message sent successfully to ${formattedPhone}`);
    return responseData;
  }

  async sendInteractiveButtons(
    recipientPhone: string,
    bodyText: string,
    buttons: Array<{ id: string; title: string }>,
  ): Promise<Record<string, unknown>> {
    const token = ConfigHelper.get('WHATSAPP_TOKEN');
    const phoneNumberId = ConfigHelper.get('WHATSAPP_PHONE_NUMBER_ID');
    const apiVersion = ConfigHelper.get('WHATSAPP_API_VERSION') ?? 'v25.0';

    if (!token || !phoneNumberId) {
      throw new Error('WhatsApp API credentials are missing in configuration');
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
      console.error(`[WhatsappService] Failed to send interactive buttons: ${JSON.stringify(responseData)}`);
      throw new Error(`Meta API error: ${(responseData as { error?: { message?: string } }).error?.message ?? 'Unknown error'}`);
    }

    console.log(`[WhatsappService] Interactive buttons sent successfully to ${formattedPhone}`);
    return responseData;
  }

  async sendMessage(
    dto: SendMessageDto,
  ): Promise<Record<string, unknown>> {
    const token = ConfigHelper.get('WHATSAPP_TOKEN');
    const phoneNumberId = ConfigHelper.get('WHATSAPP_PHONE_NUMBER_ID');
    const apiVersion = ConfigHelper.get('WHATSAPP_API_VERSION') ?? 'v25.0';

    if (!token || !phoneNumberId) {
      throw new Error('WhatsApp API credentials are missing in configuration');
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
      console.error(`[WhatsappService] Failed to send message: ${JSON.stringify(responseData)}`);
      throw new Error(`Meta API error: ${(responseData as { error?: { message?: string } }).error?.message ?? 'Unknown error'}`);
    }

    console.log(`[WhatsappService] WhatsApp message sent successfully to ${formattedPhone}`);
    return responseData;
  }
}
