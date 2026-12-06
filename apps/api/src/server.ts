import Fastify from 'fastify';
import { devTokenVerifier } from './auth.js';
import { oidcConfigFromEnv, oidcTokenVerifier } from './oidc.js';
import { buildApp } from './routes.js';
import { PostgresRepo } from './pg.js';

export async function startServer() {
  const app = Fastify({ logger: true });
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required');
  }
  const repo = new PostgresRepo(databaseUrl);
  const oidc = oidcConfigFromEnv();
  buildApp(app, repo, oidc ? oidcTokenVerifier(oidc) : devTokenVerifier());
  await app.listen({ port: Number(process.env.PORT ?? 3000), host: '0.0.0.0' });
  return app;
}

if (process.env.NODE_ENV !== 'test') {
  startServer().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
