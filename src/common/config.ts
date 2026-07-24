import * as dotenv from 'dotenv';
dotenv.config();

export class ConfigHelper {
  static get(key: string): string | undefined {
    return process.env[key];
  }
}
