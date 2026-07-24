import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as https from 'https';

export interface SerperSearchResult {
  title: string;
  link: string;
  snippet: string;
  price?: string;
  source?: string;
  imageUrl?: string;
}

@Injectable()
export class SerperService {
  private readonly logger = new Logger(SerperService.name);

  constructor(private readonly configService: ConfigService) {}

  async searchGoogleProducts(query: string): Promise<SerperSearchResult[]> {
    const apiKey = this.configService.get<string>('SERPER_API_KEY');

    if (!apiKey) {
      this.logger.warn('SERPER_API_KEY is not set in environment configuration.');
      return [];
    }

    console.log('\n==================== [SERPER STEP 1: EXECUTING GOOGLE SHOPPING SEARCH] ====================');
    console.log(`[SerperService] Querying Google Shopping (NG) for: "${query}"`);

    let shoppingResults = await this.executeSerperShopping('/shopping', query, apiKey, 'ng');
    if (shoppingResults.length > 0) {
      console.log(`[SerperService] /shopping endpoint (NG) returned ${shoppingResults.length} real product listings.`);
      this.logResultsSummary(shoppingResults);
      return shoppingResults.slice(0, 15);
    }

    console.log(`[SerperService] /shopping (NG) returned 0 items. Retrying global /shopping search...`);
    shoppingResults = await this.executeSerperShopping('/shopping', query, apiKey);
    if (shoppingResults.length > 0) {
      console.log(`[SerperService] Global /shopping endpoint returned ${shoppingResults.length} real product listings.`);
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

    const postData = JSON.stringify(payload);

    return new Promise((resolve) => {
      const options: https.RequestOptions = {
        hostname: 'google.serper.dev',
        path: endpointPath,
        method: 'POST',
        family: 4,
        headers: {
          'X-API-KEY': apiKey,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(postData),
        },
      };

      const req = https.request(options, (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });

        res.on('end', () => {
          if (res.statusCode !== 200) {
            console.error(`[SerperService] API Error (${endpointPath}): Status ${res.statusCode} - ${body}`);
            resolve([]);
            return;
          }

          try {
            const data = JSON.parse(body) as {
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

            resolve(results);
          } catch (err) {
            console.error(`[SerperService] JSON Parse Error:`, err);
            resolve([]);
          }
        });
      });

      req.on('error', (err) => {
        console.error(`[SerperService] Request Error:`, err);
        resolve([]);
      });

      req.write(postData);
      req.end();
    });
  }
}
