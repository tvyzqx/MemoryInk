import { describe, it, expect } from 'vitest';
import { ExportJobs, TooManyJobsError, type ExportJobContext } from './export-jobs.js';

/** A job body that waits until it is resolved/rejected from the test */
function controllable() {
  let resolve!: (v: unknown) => void;
  let reject!: (e: unknown) => void;
  let ctx: ExportJobContext | null = null;
  let markStarted!: () => void;
  const started = new Promise<void>((r) => {
    markStarted = r;
  });
  const run = (c: ExportJobContext): Promise<unknown> => {
    ctx = c;
    markStarted();
    return new Promise((res, rej) => {
      resolve = res;
      reject = rej;
      c.signal.addEventListener('abort', () => rej(new Error('aborted')));
    });
  };
  return {
    run,
    started,
    resolve: (v: unknown) => resolve(v),
    reject: (e: unknown) => reject(e),
    ctx: () => ctx!,
  };
}

const describeError = (e: unknown) => ({ status: 500, error: 'Export failed', message: String((e as Error).message) });
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('ExportJobs', () => {
  it('runs a job and keeps its result for the owner only', async () => {
    const jobs = new ExportJobs();
    const a = controllable();
    const job = jobs.create('alice', a.run, describeError);
    expect(job.id).toMatch(/^job-[0-9a-f]{24}$/);
    await a.started;
    expect(jobs.get(job.id, 'alice')?.status).toBe('running');
    expect(jobs.get(job.id, 'bob')).toBeNull();

    a.ctx().onProgress({ step: 'convert', part: 'content' });
    expect(jobs.get(job.id, 'alice')?.progress).toEqual({ step: 'convert', part: 'content' });

    a.resolve({ pageCount: 3 });
    await tick();
    const done = jobs.get(job.id, 'alice')!;
    expect(done.status).toBe('done');
    expect(done.result).toEqual({ pageCount: 3 });
    expect(done.progress).toBeUndefined();
    expect(done.finishedAt).toBeDefined();
  });

  it('queues beyond the concurrency limit and reports the position', async () => {
    const jobs = new ExportJobs({ maxConcurrent: 1, maxPerUser: 10 });
    const first = controllable();
    const second = controllable();
    const third = controllable();
    const j1 = jobs.create('u', first.run, describeError);
    const j2 = jobs.create('u', second.run, describeError);
    const j3 = jobs.create('u', third.run, describeError);
    await first.started;
    expect(jobs.load()).toEqual({ running: 1, waiting: 2 });
    expect(jobs.get(j2.id, 'u')).toMatchObject({ status: 'queued', queuePosition: 1 });
    expect(jobs.get(j3.id, 'u')).toMatchObject({ status: 'queued', queuePosition: 2 });

    first.resolve('ok');
    await second.started;
    expect(jobs.get(j1.id, 'u')?.status).toBe('done');
    expect(jobs.get(j2.id, 'u')?.status).toBe('running');
    expect(jobs.get(j3.id, 'u')).toMatchObject({ status: 'queued', queuePosition: 1 });
  });

  it('turns errors into `error` and keeps the queue going', async () => {
    const jobs = new ExportJobs({ maxConcurrent: 1 });
    const failing = controllable();
    const next = controllable();
    const j1 = jobs.create('u', failing.run, describeError);
    jobs.create('u', next.run, describeError);
    await failing.started;
    failing.reject(new Error('gs kaputt'));
    await next.started;
    expect(jobs.get(j1.id, 'u')).toMatchObject({
      status: 'failed',
      error: { status: 500, error: 'Export failed', message: 'gs kaputt' },
    });
  });

  it('releases the slot when the job body throws synchronously', async () => {
    const jobs = new ExportJobs({ maxConcurrent: 1 });
    const j1 = jobs.create('u', () => {
      throw new Error('sofort');
    }, describeError);
    const after = controllable();
    jobs.create('u', after.run, describeError);
    await after.started;
    expect(jobs.get(j1.id, 'u')?.status).toBe('failed');
  });

  it('cancels queued and running jobs (owner only)', async () => {
    const jobs = new ExportJobs({ maxConcurrent: 1 });
    const running = controllable();
    const waiting = controllable();
    const j1 = jobs.create('u', running.run, describeError);
    const j2 = jobs.create('u', waiting.run, describeError);
    await running.started;

    expect(jobs.cancel(j2.id, 'other')).toBeNull();
    expect(jobs.cancel(j2.id, 'u')?.status).toBe('cancelled');
    expect(jobs.load().waiting).toBe(0);

    jobs.cancel(j1.id, 'u');
    expect(running.ctx().signal.aborted).toBe(true);
    await tick();
    // the abort error is not reported as a failure
    expect(jobs.get(j1.id, 'u')).toMatchObject({ status: 'cancelled' });
    expect(jobs.get(j1.id, 'u')?.error).toBeUndefined();
    expect(jobs.load()).toEqual({ running: 0, waiting: 0 });
  });

  it('treats errors described as null as cancelled', async () => {
    const jobs = new ExportJobs();
    const j = jobs.create('u', async () => {
      throw new Error('abgebrochen');
    }, () => null);
    await tick();
    await tick();
    expect(jobs.get(j.id, 'u')?.status).toBe('cancelled');
  });

  it('limits unfinished jobs per user', async () => {
    const jobs = new ExportJobs({ maxConcurrent: 1, maxPerUser: 2 });
    const a = controllable();
    jobs.create('u', a.run, describeError);
    jobs.create('u', controllable().run, describeError);
    expect(() => jobs.create('u', controllable().run, describeError)).toThrow(TooManyJobsError);
    // other users are not affected
    expect(() => jobs.create('v', controllable().run, describeError)).not.toThrow();
    await a.started;
    a.resolve('ok');
    await tick();
    expect(() => jobs.create('u', controllable().run, describeError)).not.toThrow();
  });

  it('forgets finished jobs after the TTL', async () => {
    const jobs = new ExportJobs({ ttlMs: 20 });
    const j = jobs.create('u', async () => 'ok', describeError);
    await tick();
    await tick();
    expect(jobs.get(j.id, 'u')?.status).toBe('done');
    await new Promise((r) => setTimeout(r, 40));
    expect(jobs.get(j.id, 'u')).toBeNull();
  });
});
