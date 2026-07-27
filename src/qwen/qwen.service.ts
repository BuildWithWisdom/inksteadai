import * as https from 'https';
import { SerperService, SerperSearchResult } from '../serper/serper.service';
import { UserService } from '../user/user.service';
import { ConfigHelper } from '../common/config';

interface ToolCallResult {
  toolCallId: string;
  content: string;
}

interface DashScopeMessage {
  role: string;
  content?: string;
  tool_calls?: Array<{
    id: string;
    type: string;
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

export class QwenService {
  private readonly MAX_TOOL_ROUNDS = 2;
  private readonly lastSearchResultsMap = new Map<string, SerperSearchResult[]>();

  private readonly systemInstruction = `
You are Inkstead AI, an AI Shopping Assistant on WhatsApp.
Your job is to help users find, compare, choose products, and handle general shopping needs (questions, recommendations, etc).

# GENERAL DIRECTIVES
- Always use Nigerian Naira (₦ / NGN) for product prices.
- Respond in clear, concise, conversational English suitable for WhatsApp.

# USER PROFILE & ONBOARDING
- At the start of a conversation, check the user context provided to understand if the user is fully set up.
- If the user's profile is incomplete (missing name, preferred stores, or categories), guide them through setup naturally:
  1. First, ask for their preferred name.
  2. Once they provide a name, save it using update_user_profile and ask which online stores they prefer. Include the hint [BUTTONS:store_selection] at the end of your message.
  3. Once they select a store, save it using update_user_profile and ask what categories interest them. Include the hint [BUTTONS:category_selection] at the end of your message.
  4. Once they select a category, save it using update_user_profile with isRegistered set to true and state set to "ACTIVE", and confirm they are all set.
- If a user tries to shop before setup is complete, briefly acknowledge their request and redirect to the next onboarding step.
- Do NOT search for products until the user's profile is fully complete (isRegistered is true).

# PRODUCT RECOMMENDATION DIRECTIVES
- When the user wants to look for a product or needs product options, use the search_live_products tool.
- When calling search_live_products, ALWAYS include a brief, warm text acknowledgment in your message (e.g., "Got it! Give me a moment while I check online stores for you...").
- If exact matches exist for the user's requirements, present them clearly.
- If no exact match exists, present the closest available options and briefly explain the difference.
- Never claim a product does not exist or is unavailable if live store listings are provided.
- If search_live_products returns zero listings for a query, do NOT call search_live_products again in a loop. Summarize your best advice or ask the user to refine their query.

# RESPONSE FORMAT FOR PRODUCT RESULTS
When presenting product search results, organize your text into 2 distinct sections separated by ===PRODUCTS_SECTION=== on its own line:
1. First, write your Summary text (intro sentence or comparison notes). Do NOT include product image tags or buy links in this summary.
2. Put ===PRODUCTS_SECTION=== on its own line.
3. Write your Recommendation advice or follow-up text after ===PRODUCTS_SECTION===. Do NOT include product image tags or buy links in this recommendation text.
(Our backend system automatically renders the product CTA cards directly between your Summary text and Recommendation text).
`.trim();

  private readonly toolsDefinition = [
    {
      type: 'function' as const,
      function: {
        name: 'search_live_products',
        description:
          'Searches for live products across online stores using Google Shopping. Use when the user wants to look for a product, needs product options, or wants to compare prices.',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'Clean product name, model, or category to search',
            },
            user_constraints: {
              type: 'string',
              description: 'User budget limits, color, size, or specification constraints',
            },
          },
          required: ['query'],
        },
      },
    },
    {
      type: 'function' as const,
      function: {
        name: 'get_user_profile',
        description:
          "Retrieves the user's full saved account profile including name, preferred stores, preferred categories, registration status, and onboarding state.",
        parameters: {
          type: 'object',
          properties: {},
        },
      },
    },
    {
      type: 'function' as const,
      function: {
        name: 'update_user_profile',
        description:
          "Updates the user's profile. Use during onboarding to save the user's name, preferred stores, preferred categories, and mark registration as complete.",
        parameters: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              description: "The user's preferred name",
            },
            preferredStores: {
              type: 'array',
              items: { type: 'string' },
              description: 'List of preferred online stores (e.g., ["Jumia", "Konga"] or ["All Stores"])',
            },
            preferredCategories: {
              type: 'array',
              items: { type: 'string' },
              description: 'List of preferred shopping categories (e.g., ["Phones & Tech"])',
            },
            isRegistered: {
              type: 'boolean',
              description: 'Set to true when onboarding is fully complete',
            },
            state: {
              type: 'string',
              description: 'The onboarding state. Set to "ACTIVE" when onboarding is complete.',
            },
          },
        },
      },
    },
    {
      type: 'function' as const,
      function: {
        name: 'get_conversation_history',
        description:
          'Loads past conversation history. Use ONLY when the current message references something from a previous conversation and you need context to understand it (e.g., "show me cheaper ones", "what did I ask about earlier", "the second option").',
        parameters: {
          type: 'object',
          properties: {
            limit: {
              type: 'number',
              description: 'Number of past conversation turns to retrieve (default 6, max 20)',
            },
          },
        },
      },
    },
  ];

  constructor(
    private readonly serperService: SerperService,
    private readonly userService: UserService,
  ) { }

  private async callDashScopeApi(
    apiKey: string,
    messages: DashScopeMessage[],
    includeTools = true,
  ): Promise<{ message?: DashScopeMessage }> {
    const postData = JSON.stringify({
      model: 'qwen3.7-plus',
      messages,
      ...(includeTools ? { tools: this.toolsDefinition, tool_choice: 'auto' } : {}),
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
              choices?: Array<{ message?: DashScopeMessage }>;
            };
            const message = data.choices?.[0]?.message;
            resolve({ message });
          } catch (err) {
            console.error('[Qwen API Error]: Failed to parse response body', err);
            resolve({});
          }
        });
      });

      req.on('error', (err) => {
        console.error('[Qwen Request Network Error]:', err);
        resolve({});
      });

      req.write(postData);
      req.end();
    });
  }

  async processMessage(
    senderPhone: string,
    userMessage: string,
    onProgressMessage?: (text: string) => Promise<void>,
  ): Promise<string> {
    const apiKey = ConfigHelper.get('QWEN_API_KEY');
    if (!apiKey) {
      return 'Service is temporarily unavailable. Please try again shortly.';
    }

    const account = await this.userService.getAccountAsync(senderPhone);
    const userContext = this.buildUserContext(account);

    const messages: DashScopeMessage[] = [
      { role: 'system', content: this.systemInstruction },
      { role: 'system', content: userContext },
      { role: 'user', content: userMessage },
    ];

    for (let round = 0; round < this.MAX_TOOL_ROUNDS; round++) {
      console.log(`[QwenService] Executing round ${round + 1} for ${senderPhone}...`);

      const hasToolResults = messages.some((m) => m.role === 'tool');
      const response = await this.callDashScopeApi(apiKey, messages, !hasToolResults);
      const assistantMessage = response.message;

      if (!assistantMessage) {
        return 'I am currently unable to process your request. Please try again!';
      }

      if (!assistantMessage.tool_calls || assistantMessage.tool_calls.length === 0) {
        return assistantMessage.content ?? 'How can I assist you with your shopping today?';
      }

      if (onProgressMessage && assistantMessage.content && assistantMessage.content.trim().length > 0) {
        try {
          await onProgressMessage(assistantMessage.content.trim());
        } catch (err) {
          console.warn(`[QwenService] Failed to send progress message: ${String(err)}`);
        }
      }

      messages.push(assistantMessage);

      const toolResults = await this.executeToolCalls(senderPhone, assistantMessage.tool_calls);

      for (const result of toolResults) {
        messages.push({
          role: 'tool',
          tool_call_id: result.toolCallId,
          content: result.content,
        });
      }
    }

    console.warn(`[QwenService] Max tool rounds (${this.MAX_TOOL_ROUNDS}) reached for ${senderPhone}`);
    const finalResponse = await this.callDashScopeApi(apiKey, messages, false);
    return finalResponse.message?.content ?? 'I gathered some information. How else can I help?';
  }

  async generateShoppingResponse(
    senderPhone: string,
    userMessage: string,
    onProgressMessage?: (text: string) => Promise<void>,
  ): Promise<string> {
    return this.processMessage(senderPhone, userMessage, onProgressMessage);
  }

  async parseOnboardingIntent(text: string, state: string): Promise<{
    intent?: string;
    extractedName?: string;
    aiAnswerText?: string;
    selectedStores?: string[];
    selectedCategory?: string;
  }> {
    if (state === 'AWAITING_NAME') {
      const isGreeting = /^(hi|hello|hey|yo|good\s*(morning|afternoon|evening))/i.test(text);
      if (isGreeting) {
        return { intent: 'QUESTION_OR_GREETING', aiAnswerText: 'Welcome to Inkstead AI! I am your AI personal shopping assistant. What preferred name should I call you?' };
      }
      return { intent: 'NAME_PROVIDED', extractedName: text };
    }
    return { intent: 'NAME_PROVIDED', extractedName: text };
  }

  private buildUserContext(account: {
    name?: string;
    state?: string;
    isRegistered?: boolean;
    preferredStores?: string[];
    preferredCategories?: string[];
  } | null): string {
    if (!account) {
      return 'User context: New user, no profile exists yet. Onboarding is required — start by asking for their name.';
    }

    const name = account.name ?? 'Not set';
    const registered = account.isRegistered ? 'Yes' : 'No';
    const stores = account.preferredStores?.length ? account.preferredStores.join(', ') : 'Not set';
    const categories = account.preferredCategories?.length ? account.preferredCategories.join(', ') : 'Not set';
    const state = account.state ?? 'AWAITING_NAME';

    if (account.isRegistered && account.name) {
      return `User context: ${name} (fully registered). Preferred stores: ${stores}. Categories: ${categories}. Ready to shop.`;
    }

    return `User context: Name: ${name}. Registered: ${registered}. State: ${state}. Stores: ${stores}. Categories: ${categories}. Onboarding is incomplete — guide the user to complete the missing fields.`;
  }

  private async executeToolCalls(
    senderPhone: string,
    toolCalls: Array<{ id: string; type: string; function: { name: string; arguments: string } }>,
  ): Promise<ToolCallResult[]> {
    return Promise.all(
      toolCalls.map(async (toolCall) => {
        const functionName = toolCall.function?.name;
        const callId = toolCall.id;
        let toolArgs: Record<string, any> = {};

        try {
          toolArgs = JSON.parse(toolCall.function?.arguments ?? '{}');
        } catch { }

        console.log(`[Qwen Tool Call]: function="${functionName}", args=`, toolArgs);

        let resultContent = '';

        if (functionName === 'search_live_products') {
          resultContent = await this.handleSearchProducts(senderPhone, toolArgs);
        } else if (functionName === 'get_user_profile') {
          resultContent = await this.handleGetUserProfile(senderPhone);
        } else if (functionName === 'update_user_profile') {
          resultContent = await this.handleUpdateUserProfile(senderPhone, toolArgs);
        } else if (functionName === 'get_conversation_history') {
          resultContent = await this.handleGetConversationHistory(senderPhone, toolArgs);
        } else {
          resultContent = `Unknown tool: ${functionName}`;
        }

        return { toolCallId: callId, content: resultContent };
      }),
    );
  }

  getLastSearchResults(senderPhone: string): SerperSearchResult[] {
    const results = this.lastSearchResultsMap.get(senderPhone) ?? [];
    this.lastSearchResultsMap.delete(senderPhone);
    return results;
  }

  private async handleSearchProducts(senderPhone: string, args: Record<string, any>): Promise<string> {
    const account = await this.userService.getAccountAsync(senderPhone);
    const preferredStores = account?.preferredStores ?? [];
    const searchQuery = args.query ?? '';
    const userConstraints = args.user_constraints ?? '';

    if (!searchQuery) {
      return 'No search query provided. Ask the user what product they are looking for.';
    }

    const listings = await this.serperService.searchGoogleProducts(searchQuery, preferredStores);

    if (listings.length === 0) {
      this.lastSearchResultsMap.delete(senderPhone);
      return `Zero live listings were returned from Google Shopping for "${searchQuery}". Let the user know and suggest refining the search.`;
    }

    const topOptions = listings.slice(0, 3);
    this.lastSearchResultsMap.set(senderPhone, topOptions);

    const storeContext = topOptions
      .map(
        (item, idx) =>
          `Listing ${idx + 1}:\nTitle: ${item.title}\nDirect Buy URL: ${item.link}\nProduct Image URL: ${item.imageUrl ?? 'NONE'}${item.price ? `\nPrice: ${item.price}` : ''}${item.source ? `\nStore: ${item.source}` : ''}\nDetails: ${item.snippet}`,
      )
      .join('\n\n');

    return `User Constraints: ${userConstraints || 'None'}\n\nGoogle Shopping Listings:\n${storeContext}\n\nPresent these options. Use the RESPONSE FORMAT FOR PRODUCT RESULTS from your system instructions. Write your summary text first, then put ===PRODUCTS_SECTION=== on its own line, and write your recommendation text after. Do NOT output image tags or URLs yourself as the backend system automatically builds the cards from the search data.`;
  }

  private async handleGetUserProfile(senderPhone: string): Promise<string> {
    const account = await this.userService.getAccountAsync(senderPhone);

    if (!account) {
      return JSON.stringify({
        status: 'NO_ACCOUNT',
        message: 'No account exists for this user. Start onboarding.',
      });
    }

    return JSON.stringify({
      name: account.name ?? 'Not set',
      preferredStores: account.preferredStores ?? [],
      preferredCategories: account.preferredCategories ?? [],
      state: account.state ?? 'AWAITING_NAME',
      isRegistered: account.isRegistered ?? false,
    });
  }

  private async handleUpdateUserProfile(senderPhone: string, args: Record<string, any>): Promise<string> {
    const updates: Record<string, any> = {};

    if (args.name) updates.name = String(args.name);
    if (args.preferredStores) updates.preferredStores = args.preferredStores;
    if (args.preferredCategories) updates.preferredCategories = args.preferredCategories;
    if (args.isRegistered !== undefined) updates.isRegistered = Boolean(args.isRegistered);
    if (args.state) updates.state = String(args.state);

    if (Object.keys(updates).length === 0) {
      return 'No fields provided to update.';
    }

    const account = await this.userService.createOrGetAccountAsync(senderPhone);
    const updated = await this.userService.updateAccountAsync(senderPhone, updates);

    return JSON.stringify({
      status: 'UPDATED',
      updatedFields: Object.keys(updates),
      currentProfile: {
        name: updated.name ?? 'Not set',
        preferredStores: updated.preferredStores ?? [],
        preferredCategories: updated.preferredCategories ?? [],
        state: updated.state,
        isRegistered: updated.isRegistered,
      },
    });
  }

  private async handleGetConversationHistory(senderPhone: string, args: Record<string, any>): Promise<string> {
    const limit = Math.min(args.limit ?? 6, 20);
    const history = await this.userService.getChatHistoryAsync(senderPhone, limit);

    if (history.length === 0) {
      return 'No previous conversation history found for this user.';
    }

    const formatted = history
      .map((turn) => `[${turn.role}]: ${turn.content}`)
      .join('\n');

    return `Past ${history.length} conversation turns:\n${formatted}`;
  }
}
