import { existsSync } from 'node:fs';
import Fastify, { type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import { z } from 'zod';
import { NettingError } from '../shared/netting.js';
import { openDb } from './db.js';
import { ApiError, createRoundsService, type ServiceConfig } from './rounds.js';

export interface AppOptions extends ServiceConfig {
  dbPath: string;
  staticDir?: string;
  logger?: boolean;
}

const b64 = z.string().regex(/^[A-Za-z0-9_-]+$/).max(400);
const schemas = {
  create: z.object({ mode: z.enum(['simulation', 'testnet']).default('simulation') }),
  join: z.object({ invite: z.string().min(1).max(100), publicKey: b64 }),
  position: z.object({ position: z.string().max(20), address: z.string().max(300), signature: b64 }),
  approval: z.object({ decision: z.enum(['approve', 'reject']), planHash: z.string().length(64), signature: b64 }),
  payment: z.object({ txid: z.string().max(100) }),
  receipt: z.object({
    method: z.enum(['recipient_confirmed', 'simulation']),
    signature: b64,
    fields: z.object({
      network: z.string().max(20), shielded: z.boolean(), receiver: z.string().max(300), memo: z.string().max(512),
      units: z.string().max(20), txid: z.string().max(100), confirmations: z.number().int().min(0).max(1_000_000),
    }),
  }),
};

const bearer = (req: FastifyRequest) => /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];

export function buildApp(opts: AppOptions) {
  const app = Fastify({ logger: opts.logger ?? false });
  const db = openDb(opts.dbPath);
  const rounds = createRoundsService(db, opts);
  app.addHook('onClose', async () => db.close());

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ApiError) return reply.status(err.status).send({ error: err.code, message: err.message });
    if (err instanceof NettingError) return reply.status(400).send({ error: err.code, message: err.message });
    if (err instanceof z.ZodError) return reply.status(400).send({ error: 'BAD_REQUEST', issues: err.issues });
    const e = err as { statusCode?: number; message?: string };
    if (e.statusCode && e.statusCode < 500) return reply.status(e.statusCode).send({ error: 'BAD_REQUEST', message: e.message });
    app.log.error(err);
    return reply.status(500).send({ error: 'INTERNAL' });
  });

  type P = { Params: { id: string } };
  const role = (req: FastifyRequest<P>) => rounds.authenticate(req.params.id, bearer(req));

  app.get('/api/config', async () => ({
    network: 'testnet',
    testnetAvailable: !!opts.testnetBAddress,
    testnetBAddress: opts.testnetBAddress,
  }));
  app.post('/api/rounds', async (req) => rounds.createRound(schemas.create.parse(req.body ?? {}).mode));
  app.post<P>('/api/rounds/:id/join', async (req) => {
    const b = schemas.join.parse(req.body);
    return rounds.join(req.params.id, b.invite, b.publicKey);
  });
  app.get<P>('/api/rounds/:id', async (req) => rounds.view(req.params.id, role(req)));
  app.post<P>('/api/rounds/:id/positions', async (req) => rounds.submitPosition(req.params.id, role(req), schemas.position.parse(req.body)));
  app.post<P>('/api/rounds/:id/approvals', async (req) => rounds.submitApproval(req.params.id, role(req), schemas.approval.parse(req.body)));
  app.post<P>('/api/rounds/:id/payment', async (req) => rounds.recordPayment(req.params.id, role(req), schemas.payment.parse(req.body)));
  app.post<P>('/api/rounds/:id/receipt', async (req) => rounds.submitReceipt(req.params.id, role(req), schemas.receipt.parse(req.body)));
  app.get<P>('/api/rounds/:id/export', async (req) => {
    role(req);
    return rounds.exportRecord(req.params.id);
  });
  // Coordinator's own view of the stored round. The server listens on loopback only.
  app.get<P>('/api/rounds/:id/coordinator', async (req) => rounds.view(req.params.id));

  if (opts.staticDir && existsSync(opts.staticDir)) {
    app.register(fastifyStatic, { root: opts.staticDir });
    app.setNotFoundHandler((req, reply) =>
      req.url.startsWith('/api/') ? reply.status(404).send({ error: 'NOT_FOUND' }) : reply.sendFile('index.html'));
  }
  return app;
}
