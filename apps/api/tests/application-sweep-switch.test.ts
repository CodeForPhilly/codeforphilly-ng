/**
 * The application sweep is opt-in per pod: sandbox and production share
 * `published` and the sweep stamps a notice before sending it, so only the
 * deployment with CFP_APPLICATION_SWEEP=true schedules it.
 * Spec: api/projects-applications.md → Notes (Sweeps).
 */
import Fastify, { type FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EnvSchema } from '../src/env.js';
import applicationSweepPlugin, { applicationSweepEnabled } from '../src/plugins/application-sweep.js';

describe('applicationSweepEnabled', () => {
  it('runs only with CFP_APPLICATION_SWEEP=true outside tests', () => {
    expect(applicationSweepEnabled({ NODE_ENV: 'production', CFP_APPLICATION_SWEEP: 'true' })).toBe(true);
    expect(applicationSweepEnabled({ NODE_ENV: 'production', CFP_APPLICATION_SWEEP: 'false' })).toBe(false);
    expect(applicationSweepEnabled({ NODE_ENV: 'test', CFP_APPLICATION_SWEEP: 'true' })).toBe(false);
  });

  it('is off when the variable is absent', () => {
    expect(EnvSchema.shape.CFP_APPLICATION_SWEEP.parse(undefined)).toBe('false');
  });
});

describe('application sweep plugin', () => {
  let app: FastifyInstance | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    vi.useRealTimers();
  });

  /** The plugin on a bare app with stub dependencies; the sweep never runs here. */
  async function boot(config: Record<string, string>): Promise<FastifyInstance> {
    app = Fastify({ logger: false });
    app.decorate('config', config as never);
    app.decorate('inMemoryState', {} as never);
    app.decorate('fts', {} as never);
    app.decorate('store', { private: {} } as never);
    app.decorate('notifier', {} as never);
    app.decorate('services', { applications: {} } as never);
    await app.register(fp(async () => {}, { name: 'services' }));
    await app.register(applicationSweepPlugin);
    await app.ready();
    return app;
  }

  it('schedules no timer when the switch is absent', async () => {
    await boot({ NODE_ENV: 'production' });
    expect(vi.getTimerCount()).toBe(0);
    expect(app!.applicationSweep).toBeDefined();
  });

  it("schedules no timer when the switch is 'false'", async () => {
    await boot({ NODE_ENV: 'production', CFP_APPLICATION_SWEEP: 'false' });
    expect(vi.getTimerCount()).toBe(0);
    expect(app!.applicationSweep).toBeDefined();
  });

  it("schedules no timer under tests even when the switch is 'true'", async () => {
    await boot({ NODE_ENV: 'test', CFP_APPLICATION_SWEEP: 'true' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("schedules the boot run and the hourly run when the switch is 'true'", async () => {
    await boot({ NODE_ENV: 'production', CFP_APPLICATION_SWEEP: 'true' });
    expect(vi.getTimerCount()).toBe(2);
    await app!.close();
    app = undefined;
    expect(vi.getTimerCount()).toBe(0);
  });
});
