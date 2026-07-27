import { ConfigHelper } from '../common/config';

export interface SerperSearchResult {
  title: string;
  link: string;
  snippet: string;
  price?: string;
  source?: string;
  imageUrl?: string;
}

export class SerperService {
  async searchGoogleProducts(
    query: string,
    preferredStores: string[] = [],
  ): Promise<SerperSearchResult[]> {
    const apiKey = ConfigHelper.get('SERPER_API_KEY');

    if (!apiKey) {
      console.warn('[SerperService] SERPER_API_KEY is not set in environment configuration.');
      return [];
    }

    console.log('\n==================== [SERPER STEP 1: EXECUTING GOOGLE SHOPPING SEARCH] ====================');
    console.log(`[SerperService] Querying Google Shopping (NG) for: "${query}", Preferred Stores: ${JSON.stringify(preferredStores)}`);

    let searchQuery = query;
    if (preferredStores.length > 0 && !preferredStores.includes('All Stores')) {
      const storeTerms = preferredStores.join(' OR ');
      searchQuery = `${query} (${storeTerms})`;
    }

    let shoppingResults = await this.executeSerperShopping('/shopping', searchQuery, apiKey, 'ng');

    if (shoppingResults.length === 0 && searchQuery !== query) {
      shoppingResults = await this.executeSerperShopping('/shopping', query, apiKey, 'ng');
    }

    if (shoppingResults.length > 0) {
      console.log(`[SerperService] /shopping endpoint (NG) returned ${shoppingResults.length} real product listings.`);
      this.logResultsSummary(shoppingResults);
      return shoppingResults.slice(0, 15);
    }

    console.log(`[SerperService] /shopping (NG) returned 0 items. Retrying with global Google Shopping (without gl=ng restriction)...`);
    const globalQuery = `${query} Nigeria`;
    shoppingResults = await this.executeSerperShopping('/shopping', globalQuery, apiKey);

    if (shoppingResults.length > 0) {
      console.log(`[SerperService] Global /shopping query returned ${shoppingResults.length} real product listings.`);
      this.logResultsSummary(shoppingResults);
      return shoppingResults.slice(0, 15);
    }

    console.log(`[SerperService] /shopping returned 0 items.`);
    return [];
  }

  private logResultsSummary(results: SerperSearchResult[]): void {
    console.log('\n-------------------- [SERPER SHOPPING PRODUCT CARDS LOADED] --------------------');
    results.slice(0, 6).forEach((item, idx) => {
      console.log(`Shopping Item #${idx + 1}:`);
      console.log(`  Title  : ${item.title}`);
      console.log(`  Price  : ${item.price ?? 'N/A'}`);
      console.log(`  Source : ${item.source ?? 'N/A'}`);
      console.log(`  Image  : ${item.imageUrl ?? 'N/A'}`);
      console.log(`  Link   : ${item.link}`);
    });
    console.log('--------------------------------------------------------------------------------\n');
  }

  private async executeSerperShopping(
    endpointPath: string,
    query: string,
    apiKey: string,
    gl?: string,
  ): Promise<SerperSearchResult[]> {
    const payload: Record<string, unknown> = {
      q: query,
      hl: 'en',
      num: 20,
    };

    if (gl) {
      payload.gl = gl;
    }

    try {
      const response = await fetch(`https://google.serper.dev${endpointPath}`, {
        method: 'POST',
        headers: {
          'X-API-KEY': apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        console.error(`[SerperService] API Error (${endpointPath}): Status ${response.status}`);
        return [];
      }

      const data = (await response.json()) as {
        shopping?: Array<{
          title?: string;
          link?: string;
          price?: string;
          source?: string;
          snippet?: string;
          imageUrl?: string;
        }>;
      };

      const results: SerperSearchResult[] = [];
      const seenUrls = new Set<string>();

      const rawItems = data.shopping ?? [];

      for (const item of rawItems) {
        const link = item.link?.trim();
        const title = item.title?.trim();

        if (!link || !title) {
          continue;
        }

        if (seenUrls.has(link)) {
          continue;
        }
        seenUrls.add(link);

        results.push({
          title,
          link,
          snippet: item.snippet?.trim() ?? title,
          price: item.price?.trim(),
          source: item.source?.trim() ?? 'Online Store',
          imageUrl: item.imageUrl?.trim(),
        });
      }

      return results;
    } catch (err) {
      console.error(`[SerperService] Request Error:`, err);
      return [];
    }
  }
}
