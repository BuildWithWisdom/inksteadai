import * as https from 'https';
import { SerperService, SerperSearchResult } from '../serper/serper.service';
import { UserService } from '../user/user.service';
import { ConfigHelper } from '../common/config';

interface UserSessionData {
  cachedListings: SerperSearchResult[];
  lastSearchOffset: number;
  clarificationTurns: number;
  lastActiveTopic?: string;
}

export interface OnboardingAnalysisResult {
  intent: 'NAME_PROVIDED' | 'QUESTION_OR_GREETING' | 'STORE_SELECTED' | 'CATEGORY_SELECTED';
  extractedName?: string;
  selectedStores?: string[];
  selectedCategory?: string;
  aiAnswerText?: string;
}

export class QwenService {
  private readonly userSessions = new Map<string, UserSessionData>();

  private readonly systemInstruction = `
You are Inkstead AI, an AI Shopping Assistant.
Your job is to help users find, compare, and choose products.

# GENERAL DIRECTIVES
- Always use Nigerian Naira (₦ / NGN) for product prices.
- Respond in clear, concise, conversational English suitable for WhatsApp.

# PRODUCT RECOMMENDATION DIRECTIVES
- If exact matches exist for the user's requirements, present them clearly.
- If no exact match exists for what the user requested, present the closest available live store options and briefly explain the difference (such as a slight price, model, or specification difference) so the user still receives actionable choices.
- Never claim a product does not exist or is unavailable if live store listings are provided.
`.trim();

  constructor(
    private readonly serperService: SerperService,
    private readonly userService: UserService,
  ) {}

  private getSession(senderPhone: string): UserSessionData {
    const session = this.userSessions.get(senderPhone) ?? {
      cachedListings: [],
      lastSearchOffset: 0,
      clarificationTurns: 0,
    };

    this.userSessions.set(senderPhone, session);
    return session;
  }

  private async callQwenJson(apiKey: string, prompt: string): Promise<Record<string, unknown>> {
    const messages = [
      {
        role: 'system',
        content:
          'You are a JSON intent extractor. Respond ONLY with raw valid JSON. Do not include markdown codeblocks, code formatting, or conversational text.',
      },
      { role: 'user', content: prompt },
    ];

    const postData = JSON.stringify({
      model: 'qwen3.7-plus',
      messages,
      enable_search: false,
    });

    return new Promise((resolve) => {
      const options: https.RequestOptions = {
        hostname: 'dashscope-intl.aliyuncs.com',
        path: '/compatible-mode/v1/chat/completions',
        method: 'POST',
        family: 4,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(postData),
        },
      };

      const req = https.request(options, (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => {
          try {
            const data = JSON.parse(body) as {
              choices?: Array<{ message?: { content?: string } }>;
            };
            const text = data.choices?.[0]?.message?.content?.trim() ?? '{}';
            const cleanJsonText = text.replace(/```json/gi, '').replace(/```/gi, '').trim();
            const parsed = JSON.parse(cleanJsonText) as Record<string, unknown>;
            resolve(parsed);
          } catch {
            resolve({});
          }
        });
      });

      req.on('error', () => resolve({}));
      req.write(postData);
      req.end();
    });
  }

  async parseOnboardingIntent(
    userText: string,
    currentState: string,
  ): Promise<OnboardingAnalysisResult> {
    const apiKey = ConfigHelper.get('QWEN_API_KEY');
    if (!apiKey) {
      return { intent: 'QUESTION_OR_GREETING', aiAnswerText: 'Welcome to Inkstead AI! Before we start shopping, what preferred name should I call you?' };
    }

    const prompt = `
Analyze the user's message during the account onboarding setup phase.
Current Onboarding State: "${currentState}"
User Message: "${userText}"

Rules for AWAITING_NAME state:
1. If the user is asking a question ("who are you", "what can you do", "what is this", "what is my name"), OR sending a greeting ("hi", "hello", "hey"), OR trying to shop ("I want an iPhone 14"):
   - Set intent to "QUESTION_OR_GREETING".
   - Provide a warm 1-2 sentence response that answers their question or acknowledges their product request, and ALWAYS ends with: "Before we start shopping, what preferred name should I call you?".
2. If the user is providing a name (e.g. "Wisdom", "My name is Wisdom", "Call me Wisdom"):
   - Set intent to "NAME_PROVIDED".
   - Extract ONLY the clean name into extractedName (e.g. "Wisdom").

Rules for AWAITING_STORE state:
1. If the user selects or types online store names ("Jumia", "Konga", "All Stores", "Amazon", "Jiji", "Slot"):
   - Set intent to "STORE_SELECTED".
   - Put clean store names in selectedStores array.
2. If the user says "I don't know", "any store", "whatever", or sends a greeting ("hi", "hello"):
   - Set intent to "STORE_SELECTED" and selectedStores to ["All Stores"].
3. If the user asks a question:
   - Set intent to "QUESTION_OR_GREETING" and provide a 1-2 sentence answer ending with: "Which online stores do you prefer to shop from?".

Rules for AWAITING_CATEGORY state:
1. If the user picks or types a category ("Phones & Tech", "Fashion & Shoes", "General Shopping", "Electronics", "Shoes"):
   - Set intent to "CATEGORY_SELECTED" and put clean category string in selectedCategory.
2. If the user sends a greeting or asks a question:
   - Set intent to "QUESTION_OR_GREETING" and provide a 1-2 sentence answer ending with: "What item categories are you most interested in?".

JSON format:
{
  "intent": "NAME_PROVIDED" | "QUESTION_OR_GREETING" | "STORE_SELECTED" | "CATEGORY_SELECTED",
  "extractedName": "Wisdom",
  "selectedStores": ["Jumia"],
  "selectedCategory": "Phones & Tech",
  "aiAnswerText": "Welcome to Inkstead AI! I am your AI personal shopping assistant. Before we start shopping, what preferred name should I call you?"
}
`.trim();

    const jsonResult = await this.callQwenJson(apiKey, prompt);
    const intent = (jsonResult.intent as OnboardingAnalysisResult['intent']) ?? 'QUESTION_OR_GREETING';

    return {
      intent,
      extractedName: jsonResult.extractedName ? String(jsonResult.extractedName) : undefined,
      selectedStores: Array.isArray(jsonResult.selectedStores)
        ? (jsonResult.selectedStores as string[])
        : undefined,
      selectedCategory: jsonResult.selectedCategory ? String(jsonResult.selectedCategory) : undefined,
      aiAnswerText: jsonResult.aiAnswerText ? String(jsonResult.aiAnswerText) : undefined,
    };
  }

  async generateShoppingResponse(
    senderPhone: string,
    userPrompt: string,
  ): Promise<string> {
    const apiKey = ConfigHelper.get('QWEN_API_KEY');

    if (!apiKey) {
      return 'QWEN_API_KEY is missing in configuration. Please check your environment variables.';
    }

    console.log('\n==================== [AI PROCEDURE STEP 1: INTENT RESOLUTION] ====================');
    console.log(`[User Phone] : ${senderPhone}`);
    console.log(`[User Prompt]: "${userPrompt}"`);

    const session = this.getSession(senderPhone);
    const account = await this.userService.getAccountAsync(senderPhone);
    const preferredStores = account?.preferredStores ?? [];

    const fullDbHistory = await this.userService.getChatHistoryAsync(senderPhone, 20);
    const priorTurns = fullDbHistory.filter(
      (t, idx) => !(idx === fullDbHistory.length - 1 && t.role === 'user' && t.content === userPrompt),
    );
    const historyContext = priorTurns.map((h) => `${h.role}: ${h.content}`).join(' | ') || 'None';

    const cleanLower = userPrompt.trim().toLowerCase();

    const isShowMore =
      cleanLower.includes('show me more') ||
      cleanLower.includes('more results') ||
      cleanLower.includes('more options') ||
      cleanLower.includes('next page') ||
      cleanLower === 'search more' ||
      cleanLower === 'btn_search_more';

    let needsNewSearch = false;
    let needsDbLookup = false;
    let cleanSearchQuery = '';
    let userConstraints = '';

    if (isShowMore && session.cachedListings.length > 0) {
      console.log(`[Intent]: Pagination requested. Re-using ${session.cachedListings.length} cached Serper listings.`);
      session.lastSearchOffset = (session.lastSearchOffset + 3) % session.cachedListings.length;
    } else {
      const intentPrompt = `
Analyze the user's shopping message and prior conversation context.

User Message: "${userPrompt}"
Current Active Product Topic: ${session.lastActiveTopic ?? 'None'}
Prior Context: ${historyContext}

Rules for "needsSearch":
- Set to TRUE if the user explicitly asks to search for a product, brand, model, or item to buy.
- Set to FALSE ONLY for pure greetings, thank-you messages, personal questions ("what is my name", "who are you"), or general chat.

Rules for "cleanSearchQuery":
- Output ONLY clean searchable product terms (e.g. "iPhone 14" or "running shoes").
- STRICTLY DO NOT include price numbers, budgets, currency symbols, or words like "million", "k", "naira", or "less than" in cleanSearchQuery!
- Place ALL user constraints, budgets, specifications, colors, sizes, materials, or target preferences into userConstraints.

JSON format:
{
  "needsSearch": true,
  "needsDbLookup": false,
  "cleanSearchQuery": "iPhone 14",
  "userConstraints": "Max Budget: 900,000 NGN"
}
`.trim();

      const intentResult = await this.callQwenJson(apiKey, intentPrompt);
      needsNewSearch = Boolean(intentResult.needsSearch ?? true);
      needsDbLookup = Boolean(intentResult.needsDbLookup ?? false);
      cleanSearchQuery = String(intentResult.cleanSearchQuery ?? userPrompt);
      userConstraints = String(intentResult.userConstraints ?? '');

      const isGenericQuery =
        cleanSearchQuery.trim().toLowerCase() === 'more results' ||
        cleanSearchQuery.trim().toLowerCase() === 'show options' ||
        cleanSearchQuery.trim().toLowerCase() === 'search more' ||
        cleanSearchQuery.trim().toLowerCase() === 'more options' ||
        cleanSearchQuery.trim() === userPrompt.trim();

      if (needsNewSearch) {
        if (!isGenericQuery) {
          session.lastActiveTopic = cleanSearchQuery;
        } else if (session.lastActiveTopic) {
          cleanSearchQuery = session.lastActiveTopic;
        }
      }

      if (needsNewSearch) {
        console.log('\n==================== [AI PROCEDURE STEP 2: SERPER SHOPPING CALL] ====================');
        const freshListings = await this.serperService.searchGoogleProducts(cleanSearchQuery, preferredStores);

        if (freshListings.length > 0) {
          session.cachedListings = freshListings;
          session.lastSearchOffset = 0;
        } else {
          session.cachedListings = [];
        }
      }
    }

    const availableListings = (needsNewSearch || isShowMore)
      ? (isShowMore
          ? session.cachedListings.slice(session.lastSearchOffset, session.lastSearchOffset + 6)
          : session.cachedListings)
      : [];

    let storeContext = '';
    if (availableListings.length > 0) {
      storeContext = availableListings
        .map(
          (item, idx) =>
            `Verified Serper Listing ${idx + 1}:\nTitle: ${item.title}\nDirect Buy URL: ${item.link}\nProduct Image URL: ${item.imageUrl ?? 'NONE'}${item.price ? `\nPrice: ${item.price}` : ''}${item.source ? `\nStore: ${item.source}` : ''}\nDetails: ${item.snippet}`,
        )
        .join('\n\n');
    }

    let dbContext = '';
    if (needsDbLookup) {
      if (account) {
        dbContext = `User Database Record: Name: "${account.name ?? 'Not set'}", Preferred Stores: ${JSON.stringify(account.preferredStores ?? [])}, Preferred Categories: ${JSON.stringify(account.preferredCategories ?? [])}, Location: "${account.location ?? 'Not set'}", Account State: "${account.state}"`;
      } else {
        dbContext = 'User Database Record: No account record found in database.';
      }
    }

    console.log('\n==================== [AI PROCEDURE STEP 3: QWEN FINAL SYNTHESIS] ====================');
    console.log(`[Store Listings Provided to Qwen]: ${availableListings.length}`);

    let promptContent = '';
    if (availableListings.length > 0) {
      promptContent = `User Message: "${userPrompt}"\nUser Constraints: ${userConstraints || 'None specified'}\nUser Preferred Stores: ${JSON.stringify(preferredStores)}\n\nVerified Serper Store Listings:\n${storeContext}\n\nPlease output 1 short introductory sentence. If exact constraints are met, introduce them. If exact constraints could not be 100% matched, transparently state what couldn't be matched (e.g. "I couldn't find an option under ₦900k right now, but here are the closest live options in Nigeria starting from ₦920k:"). Then output up to 3 closest product options. Include [Image: URL] for each option. Copy each Direct Buy URL EXACTLY as written. Separate the intro and each product option with ===PRODUCT_ITEM===.`;
    } else if (needsNewSearch) {
      promptContent = `User Message: "${userPrompt}"\n\nA store search was executed for "${cleanSearchQuery}" but returned 0 live in-stock listings right now. Respond politely in 1 short sentence stating that live listings matching those exact criteria were not found. Ask ONLY ONE short question to narrow down brand or budget, and suggest 3-4 popular brand options. STRICTLY DO NOT output any product cards (===PRODUCT_ITEM===) or any URL links.`;
    } else if (needsDbLookup) {
      promptContent = `User Message: "${userPrompt}"\n\n${dbContext}\n\nAnswer the user's specific database/account question accurately based strictly on the User Database Record above.`;
    } else {
      promptContent = `User Message: "${userPrompt}"\n\nThis is a conversational user message. Respond naturally in 1-2 friendly sentences. STRICTLY DO NOT output any product cards or URLs unless explicitly requested.`;
    }

    const messages = [
      { role: 'system', content: this.systemInstruction },
      ...priorTurns.map((turn) => ({
        role: turn.role,
        content: turn.content,
      })),
      { role: 'user', content: promptContent },
    ];

    return new Promise((resolve) => {
      const postData = JSON.stringify({
        model: 'qwen-plus',
        messages,
        enable_search: false,
      });

      const options: https.RequestOptions = {
        hostname: 'dashscope-intl.aliyuncs.com',
        path: '/compatible-mode/v1/chat/completions',
        method: 'POST',
        family: 4,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(postData),
        },
      };

      const req = https.request(options, (res) => {
        let responseBody = '';
        res.on('data', (chunk) => (responseBody += chunk));

        res.on('end', () => {
          if (res.statusCode !== 200) {
            console.error(`[Qwen Error]: ${res.statusCode} - ${responseBody}`);
            resolve('I am currently unable to process your request. Please try again in a moment.');
            return;
          }

          try {
            const data = JSON.parse(responseBody) as {
              choices?: Array<{ message?: { content?: string } }>;
            };
            const responseText =
              data.choices?.[0]?.message?.content ??
              "I couldn't generate recommendations right now. Please try again!";

            console.log('-------------------- [QWEN FINAL SYNTHESIS TEXT] --------------------');
            console.log(responseText);
            console.log('=====================================================================\n');

            resolve(responseText);
          } catch (err) {
            console.error(`[Qwen Response JSON Error]:`, err);
            resolve('I am having trouble processing the search results. Please try again!');
          }
        });
      });

      req.on('error', (err) => {
        console.error(`[Qwen Request Error]:`, err);
        resolve('I am having trouble connecting to Qwen AI. Please try again in a moment!');
      });

      req.write(postData);
      req.end();
    });
  }
}
