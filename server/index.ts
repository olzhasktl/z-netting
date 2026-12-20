import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildApp } from './app.js';

// Optional local .env (gitignored) holding ZN_B_ADDRESS, B's verified testnet address.
if (existsSync('.env')) process.loadEnvFile('.env');

const port = Number(process.env.PORT ?? 8787);
const address = process.env.ZN_B_ADDRESS?.trim() || null;
const app = buildApp({
  dbPath: process.env.ZN_DB ?? resolve('data/znetting.sqlite'),
  staticDir: resolve('dist/client'),
  testnetBAddress: address,
  logger: true,
});

// Loopback only: the coordinator is a local prototype, not a public service.
await app.listen({ host: '127.0.0.1', port });
console.log(`Z-Netting on http://127.0.0.1:${port}  testnet B address: ${address ? 'configured' : 'not set (simulation only)'}`);
