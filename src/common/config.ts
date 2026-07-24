import * as dotenv from 'dotenv';
dotenv.config();

export class ConfigHelper {
  private static workerEnv: Record<string, any> = {};

  static setWorkerEnv(env: Record<string, any>): void {
    if (env) {
      ConfigHelper.workerEnv = { ...ConfigHelper.workerEnv, ...env };
    }
  }

  static get(key: string): string | undefined {
    return ConfigHelper.workerEnv[key] ?? process.env[key];
  }

  static getKv(): any {
    return ConfigHelper.workerEnv.INKSTEAD_KV;
  }
}
