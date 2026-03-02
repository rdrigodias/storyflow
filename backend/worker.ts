import 'dotenv/config';

import { createQueueWorker, getQueueMode } from './services/jobQueueService';
import { processJobById } from './services/jobProcessingService';
import { closeQueueResources } from './services/jobQueueService';
import { logger } from './lib/logger';

async function startWorker() {
  if (getQueueMode() !== 'bullmq') {
    logger.warn({ queue_mode: getQueueMode() }, 'worker_idle_non_bullmq');
    return;
  }

  const worker = createQueueWorker(processJobById);

  worker.on('ready', () => {
    logger.info({ queue_mode: getQueueMode() }, 'worker_ready');
  });

  worker.on('completed', (job) => {
    logger.info({ job_id: job?.id }, 'worker_job_completed');
  });

  worker.on('failed', (job, err) => {
    logger.error({ job_id: job?.id, error: err?.message || String(err) }, 'worker_job_failed');
  });

  const graceful = async () => {
    await worker.close();
    await closeQueueResources();
    process.exit(0);
  };

  process.on('SIGINT', graceful);
  process.on('SIGTERM', graceful);
}

startWorker().catch((error) => {
  logger.fatal({ error: (error as any)?.message || String(error) }, 'worker_fatal');
  process.exit(1);
});
