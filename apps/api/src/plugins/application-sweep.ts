/**
 * Application sweep plugin — specs/api/projects-applications.md → Notes
 * (Sweeps): runs shortly after boot and then hourly, the same shape as the
 * event reminder sweep. In-process on purpose: its bookkeeping writes go
 * through the store's single writer.
 */
import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';

import { APPLICATION_SWEEP_INTERVAL_MS, ApplicationSweepService } from '../services/application-notices.js';

declare module 'fastify' {
  interface FastifyInstance {
    applicationSweep: ApplicationSweepService;
  }
}

async function applicationSweepPlugin(fastify: FastifyInstance): Promise<void> {
  const service = new ApplicationSweepService({
    state: fastify.inMemoryState,
    fts: fastify.fts,
    store: fastify.store,
    privateStore: fastify.store.private,
    get notifier() {
      return fastify.notifier;
    },
    log: fastify.log,
    applications: fastify.services.applications,
  });
  fastify.decorate('applicationSweep', service);

  const run = (): void => {
    void service.sweep().catch((err) => {
      fastify.log.error({ err }, 'application sweep failed');
    });
  };

  let interval: ReturnType<typeof setInterval> | undefined;
  let first: ReturnType<typeof setTimeout> | undefined;
  fastify.addHook('onReady', async () => {
    // Tests boot many apps; the sweep is exercised directly there.
    if (fastify.config.NODE_ENV === 'test') return;
    first = setTimeout(run, 30_000);
    interval = setInterval(run, APPLICATION_SWEEP_INTERVAL_MS);
  });
  fastify.addHook('onClose', async () => {
    if (first) clearTimeout(first);
    if (interval) clearInterval(interval);
  });
}

export default fp(applicationSweepPlugin, {
  name: 'application-sweep',
  fastify: '5.x',
  dependencies: ['services'],
});
