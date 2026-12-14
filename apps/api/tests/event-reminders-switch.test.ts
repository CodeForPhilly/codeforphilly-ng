/**
 * The event reminder sweep is opt-in per pod: sandbox and production share
 * `published` and the sweep stamps a reminder before sending it, so only the
 * deployment with CFP_EVENT_REMINDERS=true schedules it.
 * Spec: behaviors/events.md#reminders.
 */
import Fastify, { type FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EnvSchema } from '../src/env.js';
import eventRemindersPlugin, { eventRemindersEnabled } from '../src/plugins/event-reminders.js';
import { EventReminderService } from '../src/services/event-reminders.js';

describe('eventRemindersEnabled', () => {
  it('runs only with CFP_EVENT_REMINDERS=true outside tests', () => {
    expect(eventRemindersEnabled({ NODE_ENV: 'production', CFP_EVENT_REMINDERS: 'true' })).toBe(true);
    expect(eventRemindersEnabled({ NODE_ENV: 'production', CFP_EVENT_REMINDERS: 'false' })).toBe(false);
    expect(eventRemindersEnabled({ NODE_ENV: 'test', CFP_EVENT_REMINDERS: 'true' })).toBe(false);
  });

  it('is off when the variable is absent', () => {
    expect(EnvSchema.shape.CFP_EVENT_REMINDERS.parse(undefined)).toBe('false');
  });
});

describe('event reminders plugin', () => {
  let app: FastifyInstance | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    vi.useRealTimers();
  });

  /** The plugin on a bare app with stub dependencies; no event is ever due here. */
  async function boot(config: Record<string, string>): Promise<FastifyInstance> {
    app = Fastify({ logger: false });
    app.decorate('config', config as never);
    app.decorate('inMemoryState', { events: new Map() } as never);
    app.decorate('fts', {} as never);
    app.decorate('store', { private: {} } as never);
    app.decorate('notifier', {} as never);
    await app.register(fp(async () => {}, { name: 'services' }));
    await app.register(eventRemindersPlugin);
    await app.ready();
    return app;
  }

  it('schedules no timer when the switch is absent', async () => {
    await boot({ NODE_ENV: 'production' });
    expect(vi.getTimerCount()).toBe(0);
    expect(app!.eventReminders).toBeDefined();
  });

  it("schedules no timer when the switch is 'false'", async () => {
    await boot({ NODE_ENV: 'production', CFP_EVENT_REMINDERS: 'false' });
    expect(vi.getTimerCount()).toBe(0);
    expect(app!.eventReminders).toBeDefined();
  });

  it("schedules no timer under tests even when the switch is 'true'", async () => {
    await boot({ NODE_ENV: 'test', CFP_EVENT_REMINDERS: 'true' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sweeps at once and schedules the five-minute run when the switch is 'true'", async () => {
    const sweep = vi.spyOn(EventReminderService.prototype, 'sweep');
    await boot({ NODE_ENV: 'production', CFP_EVENT_REMINDERS: 'true' });
    expect(sweep).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
    await app!.close();
    app = undefined;
    expect(vi.getTimerCount()).toBe(0);
    sweep.mockRestore();
  });
});
