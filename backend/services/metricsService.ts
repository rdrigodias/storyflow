import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

const register = new Registry();
collectDefaultMetrics({ register });

const httpRequestDurationMs = new Histogram({
  name: 'storyflow_http_request_duration_ms',
  help: 'HTTP request latency in milliseconds',
  labelNames: ['method', 'route', 'status_code'] as const,
  buckets: [5, 10, 25, 50, 100, 250, 500, 1000, 3000, 10000],
  registers: [register],
});

const processingJobsTotal = new Counter({
  name: 'storyflow_processing_jobs_total',
  help: 'Processing jobs grouped by type and status transitions',
  labelNames: ['type', 'status'] as const,
  registers: [register],
});

const processingJobFailuresTotal = new Counter({
  name: 'storyflow_processing_job_failures_total',
  help: 'Processing job failures grouped by type and error type',
  labelNames: ['type', 'error_type'] as const,
  registers: [register],
});

const userUsageTotal = new Counter({
  name: 'storyflow_user_usage_total',
  help: 'Usage count per user and heavy job type (BYOK model, no credits)',
  labelNames: ['user_id', 'job_type'] as const,
  registers: [register],
});

const storyboardGenerationDurationSeconds = new Histogram({
  name: 'storyflow_storyboard_generation_duration_seconds',
  help: 'Storyboard generation total processing time in seconds',
  labelNames: ['status'] as const,
  buckets: [0.5, 1, 2, 5, 10, 20, 30, 60, 120, 300, 600],
  registers: [register],
});

const processingJobsInFlight = new Gauge({
  name: 'storyflow_processing_jobs_in_flight',
  help: 'Current number of processing jobs in-flight grouped by type',
  labelNames: ['type'] as const,
  registers: [register],
});

export function recordHttpRequest(method: string, route: string, statusCode: number, durationMs: number) {
  httpRequestDurationMs
    .labels(method.toUpperCase(), route || 'unknown', String(statusCode))
    .observe(durationMs);
}

export function recordProcessingJobStatus(type: string, status: string) {
  processingJobsTotal.labels(type, status).inc();
}

export function recordProcessingJobFailure(type: string, errorType: string) {
  processingJobFailuresTotal.labels(type, errorType).inc();
}

export function recordUserUsage(userId: string, jobType: string) {
  userUsageTotal.labels(userId, jobType).inc();
}

export function recordStoryboardGenerationDuration(durationSeconds: number, status: 'completed' | 'failed') {
  storyboardGenerationDurationSeconds.labels(status).observe(durationSeconds);
}

export function incrementJobsInFlight(type: string) {
  processingJobsInFlight.labels(type).inc();
}

export function decrementJobsInFlight(type: string) {
  processingJobsInFlight.labels(type).dec();
}

export async function getMetricsPayload() {
  return register.metrics();
}

export function getMetricsContentType() {
  return register.contentType;
}
