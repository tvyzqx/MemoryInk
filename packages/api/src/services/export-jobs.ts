import * as crypto from 'node:crypto';
import type { ExportStepProgress } from '@memoryink/pdf-exporter';

// ============================================
// Export jobs
// ============================================
//
// An export takes minutes (Chromium + Ghostscript for PDF/X), but proxies in front of the API
// cut requests that do not answer in time (Cloudflare: 100 s → HTTP 524). So an export runs as
// a job: POST starts it and answers at once with the job id, the client asks for the state
// (GET /export-jobs/:id) until it is done and then downloads the files.
//
// Jobs live in memory only — after a restart of the API they are gone and the client reports
// „Export unterbrochen“ (the files of finished exports stay on disk until their TTL).

export type ExportJobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

/** Error of a failed job, shaped like the error responses of the API */
export interface ExportJobError {
  /** HTTP status the synchronous route would have answered with (422 preflight, 500 …) */
  status: number;
  error: string;
  message: string;
  report?: unknown;
}

/** What GET /export-jobs/:id answers */
export interface ExportJobView {
  id: string;
  status: ExportJobStatus;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  /** Position in the queue (1 = next), only while queued */
  queuePosition?: number;
  /** Current step while running */
  progress?: ExportStepProgress;
  /** Response body of a finished export (pageCount, report, downloadUrls) */
  result?: unknown;
  error?: ExportJobError;
}

interface ExportJob {
  id: string;
  ownerId: string;
  status: ExportJobStatus;
  createdAt: Date;
  startedAt?: Date;
  finishedAt?: Date;
  progress?: ExportStepProgress;
  result?: unknown;
  error?: ExportJobError;
  controller: AbortController;
  /** Starts the job once it has a slot (set while queued) */
  start?: () => void;
}

export interface ExportJobContext {
  signal: AbortSignal;
  onProgress: (progress: ExportStepProgress) => void;
}

export interface ExportJobOptions {
  /** Renders at the same time; more jobs wait in the queue (default 2) */
  maxConcurrent?: number;
  /** Unfinished jobs per user (queued + running); more are refused (default 3) */
  maxPerUser?: number;
  /** How long finished jobs stay queryable (default 30 min) */
  ttlMs?: number;
}

export class TooManyJobsError extends Error {
  constructor(max: number) {
    super(`Es laufen schon ${max} Exporte. Bitte warten, bis einer fertig ist.`);
    this.name = 'TooManyJobsError';
  }
}

export class ExportJobs {
  private readonly jobs = new Map<string, ExportJob>();
  private readonly queue: ExportJob[] = [];
  private running = 0;
  private readonly maxConcurrent: number;
  private readonly maxPerUser: number;
  private readonly ttlMs: number;

  constructor(options: ExportJobOptions = {}) {
    this.maxConcurrent = Math.max(1, options.maxConcurrent ?? 2);
    this.maxPerUser = Math.max(1, options.maxPerUser ?? 3);
    this.ttlMs = options.ttlMs ?? 30 * 60 * 1000;
  }

  /** Exports rendering right now and waiting for a slot (for /metrics) */
  load(): { running: number; waiting: number } {
    return { running: this.running, waiting: this.queue.length };
  }

  /**
   * Start a job for `ownerId`. `run` gets an abort signal (DELETE /export-jobs/:id) and a
   * progress callback; its return value becomes `result`, a thrown error is turned into
   * `error` by `describeError` (null → the job counts as cancelled).
   */
  create(
    ownerId: string,
    run: (ctx: ExportJobContext) => Promise<unknown>,
    describeError: (error: unknown) => ExportJobError | null,
  ): ExportJobView {
    const unfinished = [...this.jobs.values()].filter(
      (j) => j.ownerId === ownerId && (j.status === 'queued' || j.status === 'running'),
    ).length;
    if (unfinished >= this.maxPerUser) throw new TooManyJobsError(this.maxPerUser);

    const job: ExportJob = {
      id: `job-${crypto.randomBytes(12).toString('hex')}`,
      ownerId,
      status: 'queued',
      createdAt: new Date(),
      controller: new AbortController(),
    };
    this.jobs.set(job.id, job);

    job.start = () => {
      job.start = undefined;
      job.status = 'running';
      job.startedAt = new Date();
      this.running++;
      const ctx: ExportJobContext = {
        signal: job.controller.signal,
        onProgress: (progress) => {
          job.progress = progress;
        },
      };
      // run() may throw synchronously — wrap it so the slot is always released
      Promise.resolve()
        .then(() => run(ctx))
        .then(
          (result) => {
            if (job.controller.signal.aborted) {
              job.status = 'cancelled';
            } else {
              job.status = 'done';
              job.result = result;
            }
          },
          (error: unknown) => {
            const described = job.controller.signal.aborted ? null : describeError(error);
            if (described) {
              job.status = 'failed';
              job.error = described;
            } else {
              job.status = 'cancelled';
            }
          },
        )
        .finally(() => {
          this.running--;
          this.finish(job);
          this.next();
        });
    };

    this.queue.push(job);
    this.next();
    return this.view(job);
  }

  /** State of a job of `ownerId`; null if unknown, expired or someone else's */
  get(id: string, ownerId: string): ExportJobView | null {
    const job = this.jobs.get(id);
    return job && job.ownerId === ownerId ? this.view(job) : null;
  }

  /** Cancel a queued or running job of `ownerId`; null if unknown */
  cancel(id: string, ownerId: string): ExportJobView | null {
    const job = this.jobs.get(id);
    if (!job || job.ownerId !== ownerId) return null;
    if (job.status === 'queued') {
      this.queue.splice(this.queue.indexOf(job), 1);
      job.controller.abort();
      job.status = 'cancelled';
      this.finish(job);
    } else if (job.status === 'running') {
      // the export stops at its next checkpoint; the job is marked cancelled then
      job.controller.abort();
    }
    return this.view(job);
  }

  /** Abort everything (server shutdown, tests) */
  abortAll(): void {
    for (const job of this.jobs.values()) job.controller.abort();
    this.queue.length = 0;
  }

  private next(): void {
    while (this.running < this.maxConcurrent && this.queue.length > 0) {
      this.queue.shift()!.start?.();
    }
  }

  private finish(job: ExportJob): void {
    job.finishedAt = new Date();
    job.progress = undefined;
    setTimeout(() => this.jobs.delete(job.id), this.ttlMs).unref();
  }

  private view(job: ExportJob): ExportJobView {
    const position = job.status === 'queued' ? this.queue.indexOf(job) + 1 : 0;
    return {
      id: job.id,
      status: job.status,
      createdAt: job.createdAt.toISOString(),
      ...(job.startedAt ? { startedAt: job.startedAt.toISOString() } : {}),
      ...(job.finishedAt ? { finishedAt: job.finishedAt.toISOString() } : {}),
      ...(position > 0 ? { queuePosition: position } : {}),
      ...(job.status === 'running' && job.progress ? { progress: job.progress } : {}),
      ...(job.status === 'done' ? { result: job.result } : {}),
      ...(job.error ? { error: job.error } : {}),
    };
  }
}
