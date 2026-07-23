import { Test, TestingModule } from '@nestjs/testing';
import { WhatsappController } from './whatsapp.controller';
import { WhatsappService } from './whatsapp.service';

describe('WhatsappController', () => {
  let controller: WhatsappController;
  let service: WhatsappService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [WhatsappController],
      providers: [
        {
          provide: WhatsappService,
          useValue: {
            verifyWebhook: jest.fn().mockReturnValue('test_challenge'),
            handleIncomingWebhook: jest
              .fn()
              .mockResolvedValue({ status: 'success' }),
            sendMessage: jest.fn().mockResolvedValue({ messaging_product: 'whatsapp' }),
          },
        },
      ],
    }).compile();

    controller = module.get<WhatsappController>(WhatsappController);
    service = module.get<WhatsappService>(WhatsappService);
  });

  it('should verify webhook', () => {
    const result = controller.verifyWebhook('subscribe', 'token', 'challenge');
    expect(result).toBe('test_challenge');
    expect(service.verifyWebhook).toHaveBeenCalledWith('subscribe', 'token', 'challenge');
  });

  it('should handle incoming webhook', async () => {
    const payload = { object: 'whatsapp_business_account' };
    const result = await controller.handleWebhook(payload);
    expect(result).toEqual({ status: 'success' });
  });

  it('should send message', async () => {
    const dto = { recipientPhone: '1234567890', messageText: 'Hello' };
    const result = await controller.sendMessage(dto);
    expect(result).toEqual({ messaging_product: 'whatsapp' });
  });
});
