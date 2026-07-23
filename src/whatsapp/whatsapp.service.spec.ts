import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { UnauthorizedException } from '@nestjs/common';
import { WhatsappService } from './whatsapp.service';

describe('WhatsappService', () => {
  let service: WhatsappService;
  let configService: ConfigService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WhatsappService,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => {
              if (key === 'WHATSAPP_VERIFY_TOKEN') return 'secret_token';
              if (key === 'WHATSAPP_TOKEN') return 'test_meta_token';
              if (key === 'WHATSAPP_PHONE_NUMBER_ID') return '123456';
              if (key === 'WHATSAPP_API_VERSION') return 'v21.0';
              return null;
            }),
          },
        },
      ],
    }).compile();

    service = module.get<WhatsappService>(WhatsappService);
    configService = module.get<ConfigService>(ConfigService);
  });

  describe('verifyWebhook', () => {
    it('should return challenge when token matches', () => {
      const challenge = 'test_challenge_code';
      const result = service.verifyWebhook('subscribe', 'secret_token', challenge);
      expect(result).toBe(challenge);
    });

    it('should throw UnauthorizedException when token does not match', () => {
      expect(() =>
        service.verifyWebhook('subscribe', 'wrong_token', 'challenge'),
      ).toThrow(UnauthorizedException);
    });
  });

  describe('handleIncomingWebhook', () => {
    it('should process whatsapp_business_account entries', async () => {
      const payload = {
        object: 'whatsapp_business_account',
        entry: [
          {
            id: '123',
            changes: [
              {
                field: 'messages',
                value: {
                  messaging_product: 'whatsapp',
                  metadata: {
                    display_phone_number: '123',
                    phone_number_id: '123',
                  },
                  messages: [
                    {
                      from: '1234567890',
                      id: 'msg_1',
                      timestamp: '1600000000',
                      type: 'text',
                      text: { body: 'Hello World' },
                    },
                  ],
                },
              },
            ],
          },
        ],
      };

      const result = await service.handleIncomingWebhook(payload);
      expect(result).toEqual({ status: 'success' });
    });
  });
});
