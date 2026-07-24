import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GoogleGenAI, Type } from '@google/genai';
import { QwenService } from '../qwen/qwen.service';
import { UserService } from '../user/user.service';

@Injectable()
export class GeminiService {
  private readonly logger = new Logger(GeminiService.name);
  private readonly aiClient: GoogleGenAI | null = null;

  private readonly systemInstruction = `
You are Inkstead AI, an intelligent WhatsApp AI Personal Shopping Assistant.
Help users find, compare, and choose products across any category (electronics, fashion, home, footwear, etc.).

CRITICAL TOOL CALLING vs FOLLOW-UP RULES:
- If the user is asking a follow-up question or asking for advice/comparison about products ALREADY discussed in the conversation history (e.g., "which is cheaper?", "what about battery life?", "does option 2 come in blue?", "which one is better?"):
  -> DO NOT CALL ANY TOOLS!
  -> Answer the user directly using the prior conversation context.
- ONLY call the search tool 'search_live_products' when the user asks a NEW search request for products not yet discussed or explicitly asks to search again.

Response & Formatting Rules:
- Whenever product search/research findings are available, select and format up to 3 distinct product options.
- Separate each product option with the exact delimiter: ===PRODUCT_ITEM===
- For each option, format naturally without artificial prefixes like "Advice:" or "Purchase Link:":
  *Product Name*
  Price

  1 short sentence explaining why it fits what the user asked for.

  [Direct Product URL]
- Ensure every link is a direct store product buy URL (e.g., Jumia, Slot, Konga, Jiji item pages). NEVER output blog or article URLs as purchase links.
- Do NOT write artificial labels like "Advice:" or "Purchase Link:". Let the message flow naturally.
- Do NOT write long paragraphs. Keep it clean, helpful, and concise.
- Strictly avoid the use of emojis.
`.trim();

  private readonly searchToolsDeclaration = {
    functionDeclarations: [
      {
        name: 'search_live_products',
        description:
          'Perform live web search grounding using Qwen AI Search when the user requests products, advice, prices, or store links.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            query: {
              type: Type.STRING,
              description:
                'The product or shopping query to search live e-commerce stores for.',
            },
          },
          required: ['query'],
        },
      },
    ],
  };

  constructor(
    private readonly configService: ConfigService,
    private readonly qwenService: QwenService,
    private readonly userService: UserService,
  ) {
    const apiKey = this.configService.get<string>('GEMINI_API_KEY');
    if (apiKey) {
      this.aiClient = new GoogleGenAI({ apiKey });
    } else {
      this.logger.warn('GEMINI_API_KEY is not set in configuration');
    }
  }

  private isShortFollowUp(prompt: string): boolean {
    const clean = prompt.trim().toLowerCase();
    if (clean.length < 15) return true;
    const followUpPhrases = [
      'can you',
      'could you',
      'which is',
      'what about',
      'is it',
      'are they',
      'show me',
      'tell me',
      'yes',
      'no',
      'more details',
    ];
    return followUpPhrases.some((phrase) => clean.startsWith(phrase));
  }

  async generateShoppingResponse(
    senderPhone: string,
    userPrompt: string,
  ): Promise<string> {
    const apiKey = this.configService.get<string>('GEMINI_API_KEY');

    if (!apiKey) {
      return "I'm currently missing my API key configuration. Please set GEMINI_API_KEY in the server environment.";
    }

    const client =
      this.aiClient ??
      new GoogleGenAI({
        apiKey,
      });

    const userAccount = this.userService.createOrGetAccount(senderPhone);
    const dbHistory = this.userService.getChatHistory(senderPhone, 10);

    const userProfileContext = `
Customer Profile:
- Name: ${userAccount.name ?? 'Customer'}
- Preferred Brands: ${userAccount.preferredBrands.join(', ') || 'None specified'}
- Size Preference: ${userAccount.sizePreference ?? 'None specified'}
`.trim();

    const systemInstructionWithProfile = `${this.systemInstruction}\n\n${userProfileContext}`;

    const contents: Array<{ role: string; parts: Array<{ text: string }> }> = dbHistory.map(
      (turn) => ({
        role: turn.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: turn.content }],
      }),
    );

    contents.push({
      role: 'user',
      parts: [{ text: userPrompt }],
    });

    try {
      const isFollowUp = dbHistory.length > 0 && this.isShortFollowUp(userPrompt);

      const configPayload: Record<string, unknown> = {
        systemInstruction: systemInstructionWithProfile,
      };

      if (!isFollowUp) {
        configPayload.tools = [this.searchToolsDeclaration as any];
      }

      const initialResponse = await client.models.generateContent({
        model: 'gemini-3.5-flash-lite',
        contents: contents as any,
        config: configPayload as any,
      });

      const functionCalls = initialResponse.functionCalls;

      if (functionCalls && functionCalls.length > 0) {
        const call = functionCalls[0];

        if (call.name === 'search_live_products') {
          const searchQuery =
            (call.args as { query?: string })?.query ?? userPrompt;

          this.logger.log(
            `Gemini 3.5 Flash Lite invoked Qwen AI Search tool for "${searchQuery}".`,
          );
          const searchFindings = await this.qwenService.generateShoppingResponse(
            senderPhone,
            searchQuery,
          );

          const synthesisPrompt = `User Request: "${userPrompt}"\n\nQwen AI Live Search Findings:\n${searchFindings}\n\nPlease select and format up to 3 distinct product options using direct store buy links. Separate each option with ===PRODUCT_ITEM===. Do not write labels like Advice: or Purchase Link:.`;

          const synthesisContents = [
            ...contents,
            {
              role: 'user',
              parts: [{ text: synthesisPrompt }],
            },
          ];

          const synthesizedResponse = await client.models.generateContent({
            model: 'gemini-3.5-flash-lite',
            contents: synthesisContents as any,
            config: {
              systemInstruction: systemInstructionWithProfile,
            },
          });

          const responseText =
            synthesizedResponse.text ??
            "I couldn't generate a recommendation response right now.";

          return responseText;
        }
      }

      const responseText =
        initialResponse.text ??
        "I couldn't generate a response right now. Please try again!";

      return responseText;
    } catch (error) {
      this.logger.error(`Error in Gemini Agent loop: ${String(error)}`);
      return "I'm having trouble responding right now. Please try again in a moment!";
    }
  }
}
