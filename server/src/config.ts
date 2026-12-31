import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface KnoblochiConfig {
  port: number;
  host: string;
  mdnsEnabled: boolean;
  mdnsName: string;
  proxyPortStart: number;
  proxyPortEnd: number;
  dataDir: string;
  rootDir: string;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Works both from server/src (tsx) and dist/server/src (node)
function resolveRootDir(): string {
  const candidates = [
    path.resolve(__dirname, '..', '..'),
    path.resolve(__dirname, '..', '..', '..'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'package.json'))) {
      return c;
    }
  }
  return process.cwd();
}

export function loadConfig(): KnoblochiConfig {
  const rootDir = resolveRootDir();
  const configPath = process.env.KNOBLOCHI_CONFIG
    ? path.resolve(process.env.KNOBLOCHI_CONFIG)
    : path.join(rootDir, 'knoblochi.config.json');

  let fileCfg: Partial<KnoblochiConfig> = {};
  if (fs.existsSync(configPath)) {
    try {
      fileCfg = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    } catch (err) {
      console.warn(`[config] Failed to parse ${configPath}:`, err);
    }
  }

  const dataDirRaw = process.env.KNOBLOCHI_DATA_DIR ?? fileCfg.dataDir ?? './data';
  const dataDir = path.isAbsolute(dataDirRaw) ? dataDirRaw : path.resolve(rootDir, dataDirRaw);

  return {
    port: Number(process.env.KNOBLOCHI_PORT ?? fileCfg.port ?? 8080),
    host: process.env.KNOBLOCHI_HOST ?? fileCfg.host ?? '0.0.0.0',
    mdnsEnabled: process.env.KNOBLOCHI_MDNS !== undefined
      ? process.env.KNOBLOCHI_MDNS === 'true'
      : (fileCfg.mdnsEnabled ?? true),
    mdnsName: process.env.KNOBLOCHI_MDNS_NAME ?? fileCfg.mdnsName ?? 'dashboard',
    proxyPortStart: Number(process.env.KNOBLOCHI_PROXY_PORT_START ?? fileCfg.proxyPortStart ?? 9100),
    proxyPortEnd: Number(process.env.KNOBLOCHI_PROXY_PORT_END ?? fileCfg.proxyPortEnd ?? 9199),
    dataDir,
    rootDir,
  };
}
