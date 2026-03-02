import { Queue, Worker } from 'bullmq';
import { logger } from '../lib/logger';

const QUEUE_NAME = 'storyflow-processing-jobs';
const queueMode =
  process.env.JOB_QUEUE_MODE || (process.env.REDIS_URL ? 'bullmq' : 'inline');
const redisUrl = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
const workerConcurrency = Math.max(1, Number(process.env.JOB_WORKER_CONCURRENCY || 2));

let queue: Queue | null = null;

const inlinePending: string[] = [];
let inlineBusy = false;
let inlineProcessor: ((jobId: string) => Promise<void>) | null = null;

function getQueue() {
  if (!queue) {
    queue = new Queue(QUEUE_NAME, {
      connection: {
        url: redisUrl,
      },
      defaultJobOptions: {
        removeOnComplete: 200,
        removeOnFail: 500,
      },
    });
  }
  return queue;
}

function runInlineProcessor() {
  if (inlineBusy || !inlineProcessor || inlinePending.length === 0) return;
  const nextJobId = inlinePending.shift();
  if (!nextJobId) return;

  inlineBusy = true;
  void inlineProcessor(nextJobId)
    .catch(() => {
      // Error already handled at processing layer.
    })
    .finally(() => {
      inlineBusy = false;
      runInlineProcessor();
    });
}

export function getQueueMode() {
  return queueMode;
}

export function isBullQueueEnabled() {
  return queueMode === 'bullmq';
}

export function registerInlineProcessor(processor: (jobId: string) => Promise<void>) {
  inlineProcessor = processor;
  runInlineProcessor();
}

export async function enqueueJob(jobId: string) {
  if (isBullQueueEnabled()) {
    await getQueue().add('process', { jobId }, { jobId });
    logger.info({ job_id: jobId, queue_mode: 'bullmq', status: 'queued' }, 'job_enqueued');
    return;
  }

  inlinePending.push(jobId);
  logger.info({ job_id: jobId, queue_mode: 'inline', status: 'queued' }, 'job_enqueued');
  runInlineProcessor();
}

export function createQueueWorker(processor: (jobId: string) => Promise<void>) {
  if (!isBullQueueEnabled()) {
    throw new Error('BullMQ worker requested while queue mode is not bullmq.');
  }

  return new Worker(
    QUEUE_NAME,
    async (job) => {
      const payload = job.data as { jobId?: string };
      if (!payload?.jobId) {
        throw new Error('Invalid queue payload: jobId is required.');
      }
      await processor(payload.jobId);
    },
    {
      connection: {
        url: redisUrl,
      },
      concurrency: workerConcurrency,
    }
  );
}

export async function closeQueueResources() {
  if (queue) {
    await queue.close();
    queue = null;
  }
}
