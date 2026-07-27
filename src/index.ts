import { Hono } from 'hono';
import { SerperService } from './serper/serper.service';
import { UserService } from './user/user.service';
import { QwenService } from './qwen/qwen.service';
import { WhatsappService } from './whatsapp/whatsapp.service';
import { WhatsAppWebhookPayload } from './whatsapp/interfaces/whatsapp.interface';
import { ConfigHelper } from './common/config';

const app = new Hono();

const serperService = new SerperService();
const userService = new UserService();
const qwenService = new QwenService(serperService, userService);
const whatsappService = new WhatsappService(qwenService, userService);

app.use('*', async (c, next) => {
  if (c.env) {
    ConfigHelper.setWorkerEnv(c.env as Record<string, string>);
  }
  await next();
});

app.get('/whatsapp/webhook', (c) => {
  const mode = c.req.query('hub.mode');
  const token = c.req.query('hub.verify_token');
  const challenge = c.req.query('hub.challenge');

  try {
    const result = whatsappService.verifyWebhook(mode, token, challenge);
    return c.text(result);
  } catch (err) {
    return c.text('Forbidden', 403);
  }
});

app.post('/whatsapp/webhook', async (c) => {
  const payload = (await c.req.json()) as WhatsAppWebhookPayload;

  const queue = (c.env as any)?.WHATSAPP_QUEUE;
  if (queue && typeof queue.send === 'function') {
    await queue.send(payload);
  } else if (c.executionCtx && typeof c.executionCtx.waitUntil === 'function') {
    c.executionCtx.waitUntil(whatsappService.handleIncomingWebhook(payload));
  } else {
    void whatsappService.handleIncomingWebhook(payload);
  }

  return c.json({ status: 'EVENT_RECEIVED' });
});

app.get('/whatsapp/reset-user', async (c) => {
  const phone = c.req.query('phone');
  if (!phone) {
    return c.text('Query parameter "phone" is required (e.g. /whatsapp/reset-user?phone=2349064265399)', 400);
  }

  await userService.deleteAccountAsync(phone);
  return c.text(`User account for ${phone} has been wiped cleanly from database.`);
});

app.get('/whatsapp/image-proxy', async (c) => {
  const imageUrl = c.req.query('url');
  if (!imageUrl) {
    return c.text('Image URL query parameter is required', 400);
  }

  const result = await whatsappService.proxyAndConvertImage(imageUrl);
  if (result.status !== 200 || !result.buffer) {
    return c.text('Image conversion error', result.status as any);
  }

  c.header('Content-Type', result.contentType ?? 'image/jpeg');
  c.header('Cache-Control', 'public, max-age=86400');
  return c.body(result.buffer as any);
});

export default {
  fetch: app.fetch,
  async queue(batch: { messages: Array<{ body: WhatsAppWebhookPayload; ack: () => void; retry: () => void }> }, env: any) {
    if (env) {
      ConfigHelper.setWorkerEnv(env);
    }
    for (const message of batch.messages) {
      try {
        console.log('[QueueConsumer] Processing queued WhatsApp message...');
        await whatsappService.handleIncomingWebhook(message.body);
        message.ack();
      } catch (err) {
        console.error('[QueueConsumer] Error processing queued message:', err);
        message.retry();
      }
    }
  },
};
