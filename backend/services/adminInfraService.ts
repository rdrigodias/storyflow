import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import { ProcessingJobStatus, ProcessingJobType, Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';

const execFileAsync = promisify(execFile);
const DAY_MS = 24 * 60 * 60 * 1000;
const HISTORY_RETENTION_MS = 30 * DAY_MS;
const MAX_AUDIT_LOGS = 2_000;

type TimeRange = '24h' | '7d' | '30d';
type Severity = 'ok' | 'warning' | 'critical' | 'emergency';
type AlertStatus = 'active' | 'acknowledged' | 'silenced' | 'resolved';

interface MetricPoint {
  ts: number;
  value: number;
}

interface InfraSnapshot {
  capturedAtMs: number;
  cpuPct: number;
  ramPct: number;
  diskUsedPct: number;
  diskFreeGb: number;
  dockerReclaimableGb: number;
  tmpStoryflowGb: number;
  dbSizeGb: number;
  dbDailyGrowthGb: number;
  topTables: Array<{
    table: string;
    sizeGb: number;
    growth24hGb: number;
    growth7dGb: number;
  }>;
}

interface AlertCandidate {
  id: string;
  metric: string;
  severity: Exclude<Severity, 'ok'>;
  currentValue: number;
  threshold: number;
  message: string;
}

interface AlertStateRecord {
  id: string;
  metric: string;
  severity: Exclude<Severity, 'ok'>;
  currentValue: number;
  threshold: number;
  message: string;
  startedAt: string;
  status: AlertStatus;
  owner: string | null;
  silencedUntilMs: number | null;
  updatedAt: string;
}

interface InfraAuditRecord {
  id: string;
  createdAt: string;
  userEmail: string;
  action: string;
  target: string;
  result: 'success' | 'failed';
  ip: string | null;
}

const metricHistory = new Map<string, MetricPoint[]>();
const diskHistory: Array<{ ts: number; usedPct: number }> = [];
const alertState = new Map<string, AlertStateRecord>();
const infraAuditLogs: InfraAuditRecord[] = [];
const userEmailCache = new Map<string, string>();

function nowIso() {
  return new Date().toISOString();
}

function toNumber(value: unknown) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function bytesToGb(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  return bytes / (1024 ** 3);
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function severityFromUpperThresholds(
  value: number,
  warning: number,
  critical: number,
  emergency: number
): Severity {
  if (value >= emergency) return 'emergency';
  if (value >= critical) return 'critical';
  if (value >= warning) return 'warning';
  return 'ok';
}

function severityFromLowerThresholds(
  value: number,
  warning: number,
  critical: number,
  emergency: number
): Severity {
  if (value <= emergency) return 'emergency';
  if (value <= critical) return 'critical';
  if (value <= warning) return 'warning';
  return 'ok';
}

function pushHistory(metricId: string, value: number, ts: number) {
  const current = metricHistory.get(metricId) || [];
  current.push({ ts, value });
  const thresholdTs = ts - HISTORY_RETENTION_MS;
  while (current.length > 0 && current[0].ts < thresholdTs) {
    current.shift();
  }
  metricHistory.set(metricId, current);
}

function pushDiskHistory(usedPct: number, ts: number) {
  diskHistory.push({ ts, usedPct });
  const thresholdTs = ts - HISTORY_RETENTION_MS;
  while (diskHistory.length > 0 && diskHistory[0].ts < thresholdTs) {
    diskHistory.shift();
  }
}

function getSparkline(metricId: string, take = 5) {
  const current = metricHistory.get(metricId) || [];
  return current.slice(-take).map((point) => Number(point.value.toFixed(2)));
}

function getTrendPct(metricId: string) {
  const current = metricHistory.get(metricId) || [];
  if (current.length < 2) return 0;
  const first = current[0].value;
  const last = current[current.length - 1].value;
  if (!Number.isFinite(first) || Math.abs(first) < 0.000001) {
    return 0;
  }
  return ((last - first) / Math.abs(first)) * 100;
}

function rangeToMs(range: TimeRange) {
  if (range === '7d') return 7 * DAY_MS;
  if (range === '30d') return 30 * DAY_MS;
  return DAY_MS;
}

function rangeToStartDate(range: TimeRange) {
  return new Date(Date.now() - rangeToMs(range));
}

async function runCommand(command: string, args: string[], timeoutMs = 5_000) {
  try {
    const { stdout } = await execFileAsync(command, args, {
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
    });
    return String(stdout || '').trim();
  } catch {
    return '';
  }
}

function parseByteSize(raw: string) {
  const normalized = String(raw || '').trim();
  if (!normalized) return 0;

  const onlyValue = normalized.split(/\s+/)[0];
  const match = onlyValue.match(/^([0-9]+(?:\.[0-9]+)?)\s*([A-Za-z]+)$/);
  if (!match) return 0;

  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return 0;

  const unit = match[2].toUpperCase();
  if (unit === 'B') return amount;
  if (unit === 'KB' || unit === 'KIB') return amount * 1024;
  if (unit === 'MB' || unit === 'MIB') return amount * 1024 ** 2;
  if (unit === 'GB' || unit === 'GIB') return amount * 1024 ** 3;
  if (unit === 'TB' || unit === 'TIB') return amount * 1024 ** 4;
  return 0;
}

async function getDockerReclaimableGb() {
  const output = await runCommand('docker', ['system', 'df', '--format', '{{.Reclaimable}}']);
  if (!output) return 0;

  const bytes = output
    .split('\n')
    .map((line) => parseByteSize(line))
    .reduce((sum, value) => sum + value, 0);
  return bytesToGb(bytes);
}

async function getTmpStoryflowGb() {
  const output = await runCommand('du', ['-sk', '/tmp/storyflow-video-jobs']);
  if (!output) return 0;
  const firstToken = output.split(/\s+/)[0];
  const kb = Number(firstToken);
  if (!Number.isFinite(kb) || kb <= 0) return 0;
  return kb / (1024 ** 2);
}

async function getRootDiskStats() {
  try {
    const stat = await fs.statfs('/');
    const totalBytes = toNumber(stat.bsize) * toNumber(stat.blocks);
    const freeBytes = toNumber(stat.bsize) * toNumber(stat.bavail);
    const usedBytes = Math.max(0, totalBytes - freeBytes);

    const usedPct = totalBytes > 0 ? (usedBytes / totalBytes) * 100 : 0;
    return {
      usedPct: clamp(usedPct, 0, 100),
      freeGb: bytesToGb(freeBytes),
    };
  } catch {
    return {
      usedPct: 0,
      freeGb: 0,
    };
  }
}

async function getDbSizeGb() {
  try {
    const rows = await prisma.$queryRaw<Array<{ bytes: unknown }>>`
      SELECT pg_database_size(current_database())::bigint AS bytes
    `;
    return bytesToGb(toNumber(rows?.[0]?.bytes));
  } catch {
    return 0;
  }
}

async function getTopTableSizes() {
  const rows = await prisma.$queryRaw<Array<{ table_name: string; bytes: unknown }>>`
    SELECT relname AS table_name, pg_total_relation_size(relid)::bigint AS bytes
    FROM pg_catalog.pg_statio_user_tables
    WHERE schemaname = 'public'
    ORDER BY bytes DESC
    LIMIT 20
  `;

  return (rows || []).map((row) => ({
    table: String(row.table_name || ''),
    sizeGb: bytesToGb(toNumber(row.bytes)),
  }));
}

async function getProjectVersionsGrowth(range: '24h' | '7d') {
  const intervalSql =
    range === '24h' ? Prisma.sql`INTERVAL '24 hours'` : Prisma.sql`INTERVAL '7 days'`;
  const rows = await prisma.$queryRaw<Array<{ bytes: unknown }>>`
    SELECT COALESCE(SUM(pg_column_size(snapshot_json))::bigint, 0) AS bytes
    FROM public.project_versions
    WHERE created_at >= NOW() - ${intervalSql}
  `;
  return bytesToGb(toNumber(rows?.[0]?.bytes));
}

async function getProcessingJobsGrowth(range: '24h' | '7d') {
  const intervalSql =
    range === '24h' ? Prisma.sql`INTERVAL '24 hours'` : Prisma.sql`INTERVAL '7 days'`;
  const rows = await prisma.$queryRaw<Array<{ bytes: unknown }>>`
    SELECT COALESCE(
      SUM(
        COALESCE(pg_column_size(result), 0) +
        COALESCE(pg_column_size(payload_json), 0)
      )::bigint,
      0
    ) AS bytes
    FROM public.processing_jobs
    WHERE created_at >= NOW() - ${intervalSql}
  `;
  return bytesToGb(toNumber(rows?.[0]?.bytes));
}

async function getStoryboardProjectGrowth(range: '24h' | '7d') {
  const intervalSql =
    range === '24h' ? Prisma.sql`INTERVAL '24 hours'` : Prisma.sql`INTERVAL '7 days'`;
  const rows = await prisma.$queryRaw<Array<{ bytes: unknown }>>`
    SELECT COALESCE(
      SUM(
        COALESCE(pg_column_size("resultJson"), 0) +
        COALESCE(pg_column_size("inputJson"), 0)
      )::bigint,
      0
    ) AS bytes
    FROM public."StoryboardProject"
    WHERE "updatedAt" >= NOW() - ${intervalSql}
  `;
  return bytesToGb(toNumber(rows?.[0]?.bytes));
}

async function collectInfraSnapshot(): Promise<InfraSnapshot> {
  const capturedAtMs = Date.now();
  const cpuCount = Math.max(1, os.cpus().length);
  const cpuPct = clamp((os.loadavg()[0] / cpuCount) * 100, 0, 100);
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const ramPct = totalMem > 0 ? clamp(((totalMem - freeMem) / totalMem) * 100, 0, 100) : 0;

  const [diskStats, dockerReclaimableGb, tmpStoryflowGb, dbSizeGb, topTables] =
    await Promise.all([
      getRootDiskStats(),
      getDockerReclaimableGb(),
      getTmpStoryflowGb(),
      getDbSizeGb(),
      getTopTableSizes(),
    ]);

  const [projectVersions24h, projectVersions7d, processingJobs24h, processingJobs7d, storyboard24h, storyboard7d] =
    await Promise.all([
      getProjectVersionsGrowth('24h').catch(() => 0),
      getProjectVersionsGrowth('7d').catch(() => 0),
      getProcessingJobsGrowth('24h').catch(() => 0),
      getProcessingJobsGrowth('7d').catch(() => 0),
      getStoryboardProjectGrowth('24h').catch(() => 0),
      getStoryboardProjectGrowth('7d').catch(() => 0),
    ]);

  const growthByTable: Record<string, { growth24hGb: number; growth7dGb: number }> = {
    project_versions: {
      growth24hGb: projectVersions24h,
      growth7dGb: projectVersions7d,
    },
    processing_jobs: {
      growth24hGb: processingJobs24h,
      growth7dGb: processingJobs7d,
    },
    StoryboardProject: {
      growth24hGb: storyboard24h,
      growth7dGb: storyboard7d,
    },
  };

  const enrichedTopTables = topTables.map((table) => ({
    table: table.table,
    sizeGb: table.sizeGb,
    growth24hGb: growthByTable[table.table]?.growth24hGb || 0,
    growth7dGb: growthByTable[table.table]?.growth7dGb || 0,
  }));

  const dbDailyGrowthGb =
    (growthByTable.project_versions?.growth24hGb || 0) +
    (growthByTable.processing_jobs?.growth24hGb || 0) +
    (growthByTable.StoryboardProject?.growth24hGb || 0);

  return {
    capturedAtMs,
    cpuPct,
    ramPct,
    diskUsedPct: diskStats.usedPct,
    diskFreeGb: diskStats.freeGb,
    dockerReclaimableGb,
    tmpStoryflowGb,
    dbSizeGb,
    dbDailyGrowthGb,
    topTables: enrichedTopTables.slice(0, 10),
  };
}

function buildAlertCandidates(snapshot: InfraSnapshot): AlertCandidate[] {
  const candidates: AlertCandidate[] = [];

  const diskUsedSeverity = severityFromUpperThresholds(snapshot.diskUsedPct, 70, 80, 90);
  if (diskUsedSeverity !== 'ok') {
    candidates.push({
      id: 'disk_used_pct',
      metric: 'disk_used_pct',
      severity: diskUsedSeverity,
      currentValue: Number(snapshot.diskUsedPct.toFixed(2)),
      threshold: diskUsedSeverity === 'emergency' ? 90 : diskUsedSeverity === 'critical' ? 80 : 70,
      message: 'Uso de disco acima do limite recomendado.',
    });
  }

  const diskFreeSeverity = severityFromLowerThresholds(snapshot.diskFreeGb, 30, 20, 10);
  if (diskFreeSeverity !== 'ok') {
    candidates.push({
      id: 'disk_free_gb',
      metric: 'disk_free_gb',
      severity: diskFreeSeverity,
      currentValue: Number(snapshot.diskFreeGb.toFixed(2)),
      threshold: diskFreeSeverity === 'emergency' ? 10 : diskFreeSeverity === 'critical' ? 20 : 30,
      message: 'Espaço livre em disco abaixo do recomendado.',
    });
  }

  const dbGrowthSeverity = severityFromUpperThresholds(snapshot.dbDailyGrowthGb, 2, 4, 6);
  if (dbGrowthSeverity !== 'ok') {
    candidates.push({
      id: 'db_growth_day_gb',
      metric: 'db_growth_day_gb',
      severity: dbGrowthSeverity,
      currentValue: Number(snapshot.dbDailyGrowthGb.toFixed(3)),
      threshold: dbGrowthSeverity === 'emergency' ? 6 : dbGrowthSeverity === 'critical' ? 4 : 2,
      message: 'Crescimento diário do banco acima do esperado.',
    });
  }

  const tmpSeverity = severityFromUpperThresholds(snapshot.tmpStoryflowGb, 10, 20, 30);
  if (tmpSeverity !== 'ok') {
    candidates.push({
      id: 'tmp_storyflow_gb',
      metric: 'tmp_storyflow_gb',
      severity: tmpSeverity,
      currentValue: Number(snapshot.tmpStoryflowGb.toFixed(2)),
      threshold: tmpSeverity === 'emergency' ? 30 : tmpSeverity === 'critical' ? 20 : 10,
      message: 'Diretório temporário de render está ocupando muito espaço.',
    });
  }

  const dockerSeverity = severityFromUpperThresholds(snapshot.dockerReclaimableGb, 20, 40, 60);
  if (dockerSeverity !== 'ok') {
    candidates.push({
      id: 'docker_reclaimable_gb',
      metric: 'docker_reclaimable_gb',
      severity: dockerSeverity,
      currentValue: Number(snapshot.dockerReclaimableGb.toFixed(2)),
      threshold: dockerSeverity === 'emergency' ? 60 : dockerSeverity === 'critical' ? 40 : 20,
      message: 'Espaço reclaimable do Docker elevado.',
    });
  }

  return candidates;
}

function reconcileAlertState(candidates: AlertCandidate[]) {
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const activeIds = new Set<string>();

  for (const candidate of candidates) {
    activeIds.add(candidate.id);
    const existing = alertState.get(candidate.id);
    const startedAt = existing?.startedAt || now;
    const owner = existing?.owner || null;
    const silencedUntilMs = existing?.silencedUntilMs || null;

    const isSilenced = silencedUntilMs != null && silencedUntilMs > nowMs;
    const baseStatus = existing?.status === 'acknowledged' ? 'acknowledged' : 'active';
    const status: AlertStatus = isSilenced ? 'silenced' : baseStatus;

    alertState.set(candidate.id, {
      id: candidate.id,
      metric: candidate.metric,
      severity: candidate.severity,
      currentValue: candidate.currentValue,
      threshold: candidate.threshold,
      message: candidate.message,
      startedAt,
      status,
      owner,
      silencedUntilMs: isSilenced ? silencedUntilMs : null,
      updatedAt: now,
    });
  }

  for (const [id, existing] of alertState.entries()) {
    if (activeIds.has(id)) continue;
    if (existing.status === 'resolved') continue;
    alertState.set(id, {
      ...existing,
      status: 'resolved',
      silencedUntilMs: null,
      updatedAt: now,
    });
  }
}

function listAlertState() {
  const severityOrder: Record<Severity, number> = {
    emergency: 0,
    critical: 1,
    warning: 2,
    ok: 3,
  };

  return [...alertState.values()].sort((a, b) => {
    const sevDiff = severityOrder[a.severity] - severityOrder[b.severity];
    if (sevDiff !== 0) return sevDiff;
    return new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime();
  });
}

async function getUserEmailById(userId: string) {
  if (userEmailCache.has(userId)) return userEmailCache.get(userId)!;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true },
  });
  const resolved = user?.email || userId;
  userEmailCache.set(userId, resolved);
  return resolved;
}

export async function recordInfraAudit(input: {
  userId: string;
  action: string;
  target: string;
  result: 'success' | 'failed';
  ip?: string | null;
}) {
  const userEmail = await getUserEmailById(input.userId).catch(() => input.userId);
  const item: InfraAuditRecord = {
    id: `audit-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    createdAt: nowIso(),
    userEmail,
    action: input.action,
    target: input.target,
    result: input.result,
    ip: input.ip || null,
  };
  infraAuditLogs.unshift(item);
  if (infraAuditLogs.length > MAX_AUDIT_LOGS) {
    infraAuditLogs.length = MAX_AUDIT_LOGS;
  }
}

async function getQueueAndFailureSummary() {
  const types = [
    ProcessingJobType.STORYBOARD_GENERATION,
    ProcessingJobType.VIDEO_RENDER,
    ProcessingJobType.BATCH_PROCESSING,
  ];
  const since24h = new Date(Date.now() - DAY_MS);

  const queueByType: Record<string, number> = {};
  const failure24hByType: Record<string, number> = {};

  await Promise.all(
    types.map(async (type) => {
      const [queued, failed24h] = await Promise.all([
        prisma.processingJob.count({
          where: { type, status: ProcessingJobStatus.QUEUED },
        }),
        prisma.processingJob.count({
          where: {
            type,
            status: ProcessingJobStatus.FAILED,
            createdAt: { gte: since24h },
          },
        }),
      ]);
      queueByType[type] = queued;
      failure24hByType[type] = failed24h;
    })
  );

  return { queueByType, failure24hByType };
}

export async function getInfraOverview(range: TimeRange = '24h') {
  const snapshot = await collectInfraSnapshot();
  const { queueByType, failure24hByType } = await getQueueAndFailureSummary();
  const queuedTotal = Object.values(queueByType).reduce((sum, value) => sum + value, 0);

  pushHistory('cpu', snapshot.cpuPct, snapshot.capturedAtMs);
  pushHistory('ram', snapshot.ramPct, snapshot.capturedAtMs);
  pushHistory('disk_used', snapshot.diskUsedPct, snapshot.capturedAtMs);
  pushHistory('disk_free', snapshot.diskFreeGb, snapshot.capturedAtMs);
  pushHistory('db_size', snapshot.dbSizeGb, snapshot.capturedAtMs);
  pushHistory('jobs_queue', queuedTotal, snapshot.capturedAtMs);
  pushDiskHistory(snapshot.diskUsedPct, snapshot.capturedAtMs);

  const candidates = buildAlertCandidates(snapshot);
  reconcileAlertState(candidates);
  const activeAlerts = listAlertState().filter((item) => item.status === 'active').length;

  const metrics = [
    {
      id: 'cpu',
      label: 'CPU',
      value: Number(snapshot.cpuPct.toFixed(2)),
      unit: '%',
      severity: severityFromUpperThresholds(snapshot.cpuPct, 70, 85, 95),
      trendPct: Number(getTrendPct('cpu').toFixed(2)),
      sparkline: getSparkline('cpu'),
      updatedAt: new Date(snapshot.capturedAtMs).toISOString(),
    },
    {
      id: 'ram',
      label: 'RAM',
      value: Number(snapshot.ramPct.toFixed(2)),
      unit: '%',
      severity: severityFromUpperThresholds(snapshot.ramPct, 75, 90, 96),
      trendPct: Number(getTrendPct('ram').toFixed(2)),
      sparkline: getSparkline('ram'),
      updatedAt: new Date(snapshot.capturedAtMs).toISOString(),
    },
    {
      id: 'disk_used',
      label: 'Disk /',
      value: Number(snapshot.diskUsedPct.toFixed(2)),
      unit: '%',
      severity: severityFromUpperThresholds(snapshot.diskUsedPct, 70, 80, 90),
      trendPct: Number(getTrendPct('disk_used').toFixed(2)),
      sparkline: getSparkline('disk_used'),
      updatedAt: new Date(snapshot.capturedAtMs).toISOString(),
    },
    {
      id: 'disk_free',
      label: 'Disk Livre',
      value: Number(snapshot.diskFreeGb.toFixed(2)),
      unit: 'GB',
      severity: severityFromLowerThresholds(snapshot.diskFreeGb, 30, 20, 10),
      trendPct: Number(getTrendPct('disk_free').toFixed(2)),
      sparkline: getSparkline('disk_free'),
      updatedAt: new Date(snapshot.capturedAtMs).toISOString(),
    },
    {
      id: 'db_size',
      label: 'DB Size',
      value: Number(snapshot.dbSizeGb.toFixed(3)),
      unit: 'GB',
      severity: severityFromUpperThresholds(snapshot.dbSizeGb, 10, 20, 40),
      trendPct: Number(getTrendPct('db_size').toFixed(2)),
      sparkline: getSparkline('db_size'),
      updatedAt: new Date(snapshot.capturedAtMs).toISOString(),
    },
    {
      id: 'jobs_queue',
      label: 'Jobs em Fila',
      value: queuedTotal,
      unit: 'count',
      severity: severityFromUpperThresholds(queuedTotal, 20, 50, 100),
      trendPct: Number(getTrendPct('jobs_queue').toFixed(2)),
      sparkline: getSparkline('jobs_queue'),
      updatedAt: new Date(snapshot.capturedAtMs).toISOString(),
    },
  ];

  return {
    range,
    metrics,
    activeAlerts,
    queueByType,
    failure24hByType,
    updatedAt: new Date(snapshot.capturedAtMs).toISOString(),
  };
}

export async function getInfraStorage(range: TimeRange = '7d') {
  const snapshot = await collectInfraSnapshot();
  pushDiskHistory(snapshot.diskUsedPct, snapshot.capturedAtMs);

  const rangeMs = rangeToMs(range);
  const minTs = Date.now() - rangeMs;
  const diskTrend = diskHistory
    .filter((point) => point.ts >= minTs)
    .map((point) => ({
      ts: new Date(point.ts).toISOString(),
      usedPct: Number(point.usedPct.toFixed(2)),
    }));

  const safeTrend =
    diskTrend.length > 0
      ? diskTrend
      : [{ ts: new Date(snapshot.capturedAtMs).toISOString(), usedPct: Number(snapshot.diskUsedPct.toFixed(2)) }];

  const forecastDaysTo80Pct =
    snapshot.dbDailyGrowthGb > 0
      ? Math.max(
          0,
          Math.round(((80 - snapshot.diskUsedPct) / (snapshot.dbDailyGrowthGb / 5)) * 10) / 10
        )
      : null;

  return {
    diskUsedPct: Number(snapshot.diskUsedPct.toFixed(2)),
    diskFreeGb: Number(snapshot.diskFreeGb.toFixed(3)),
    dockerReclaimableGb: Number(snapshot.dockerReclaimableGb.toFixed(3)),
    tmpStoryflowGb: Number(snapshot.tmpStoryflowGb.toFixed(3)),
    dbSizeGb: Number(snapshot.dbSizeGb.toFixed(3)),
    dbDailyGrowthGb: Number(snapshot.dbDailyGrowthGb.toFixed(4)),
    forecastDaysTo80Pct:
      forecastDaysTo80Pct == null || !Number.isFinite(forecastDaysTo80Pct)
        ? null
        : Math.max(0, Math.round(forecastDaysTo80Pct)),
    topTables: snapshot.topTables.map((table) => ({
      table: table.table,
      sizeGb: Number(table.sizeGb.toFixed(4)),
      growth24hGb: Number(table.growth24hGb.toFixed(4)),
      growth7dGb: Number(table.growth7dGb.toFixed(4)),
    })),
    diskTrend: safeTrend,
    updatedAt: new Date(snapshot.capturedAtMs).toISOString(),
  };
}

export async function listInfraAlerts(args: {
  status?: AlertStatus;
  severity?: Severity;
  page?: number;
  limit?: number;
}) {
  const snapshot = await collectInfraSnapshot();
  const candidates = buildAlertCandidates(snapshot);
  reconcileAlertState(candidates);

  let items = listAlertState();
  if (args.status) {
    items = items.filter((item) => item.status === args.status);
  }
  if (args.severity) {
    items = items.filter((item) => item.severity === args.severity);
  }

  const page = Math.max(1, args.page || 1);
  const limit = Math.max(1, Math.min(100, args.limit || 20));
  const start = (page - 1) * limit;
  const paged = items.slice(start, start + limit);

  return {
    items: paged.map((item) => ({
      id: item.id,
      severity: item.severity,
      status: item.status,
      metric: item.metric,
      currentValue: item.currentValue,
      threshold: item.threshold,
      startedAt: item.startedAt,
      message: item.message,
      owner: item.owner,
    })),
    page,
    limit,
    total: items.length,
    updatedAt: nowIso(),
  };
}

export async function acknowledgeInfraAlert(alertId: string, owner: string | null) {
  const existing = alertState.get(alertId);
  if (!existing) {
    throw new Error('Alerta não encontrado.');
  }

  const updated: AlertStateRecord = {
    ...existing,
    status: 'acknowledged',
    owner,
    silencedUntilMs: null,
    updatedAt: nowIso(),
  };
  alertState.set(alertId, updated);

  return {
    success: true,
    message: 'Alerta reconhecido.',
  };
}

export async function silenceInfraAlert(alertId: string, minutes: number, owner: string | null) {
  const existing = alertState.get(alertId);
  if (!existing) {
    throw new Error('Alerta não encontrado.');
  }

  const untilMs = Date.now() + minutes * 60 * 1000;
  const updated: AlertStateRecord = {
    ...existing,
    status: 'silenced',
    owner,
    silencedUntilMs: untilMs,
    updatedAt: nowIso(),
  };
  alertState.set(alertId, updated);

  return {
    success: true,
    message: `Alerta silenciado por ${minutes} minutos.`,
  };
}

export async function getInfraOps() {
  const snapshot = await collectInfraSnapshot();
  const now = new Date(snapshot.capturedAtMs).toISOString();

  const routines = [
    {
      id: 'ops-clean-tmp',
      name: 'Limpeza /tmp/storyflow-video-jobs',
      status: severityFromUpperThresholds(snapshot.tmpStoryflowGb, 10, 20, 30),
      lastRunAt: now,
      durationMs: null,
      freedGb: 0,
      success: snapshot.tmpStoryflowGb < 10,
      message:
        snapshot.tmpStoryflowGb < 10
          ? 'Volume temporário sob controle.'
          : 'Agendar limpeza de diretório temporário.',
    },
    {
      id: 'ops-docker-prune',
      name: 'Docker prune semanal',
      status: severityFromUpperThresholds(snapshot.dockerReclaimableGb, 20, 40, 60),
      lastRunAt: null,
      durationMs: null,
      freedGb: 0,
      success: snapshot.dockerReclaimableGb < 20,
      message:
        snapshot.dockerReclaimableGb < 20
          ? 'Reclaimable em nível saudável.'
          : 'Recomendado executar prune em janela de manutenção.',
    },
    {
      id: 'ops-retention-db',
      name: 'Retenção de jobs/versionamento',
      status: severityFromUpperThresholds(snapshot.dbDailyGrowthGb, 2, 4, 6),
      lastRunAt: null,
      durationMs: null,
      freedGb: 0,
      success: snapshot.dbDailyGrowthGb < 2,
      message:
        snapshot.dbDailyGrowthGb < 2
          ? 'Crescimento diário dentro do esperado.'
          : 'Ajustar política de retenção para conter crescimento.',
    },
  ];

  return {
    routines,
    updatedAt: now,
  };
}

async function getP95DurationMsForType(type: string, since: Date) {
  const rows = await prisma.$queryRaw<Array<{ p95: unknown }>>`
    SELECT percentile_cont(0.95) WITHIN GROUP (
      ORDER BY EXTRACT(EPOCH FROM (
        COALESCE(completed_at, updated_at) - COALESCE(started_at, created_at)
      )) * 1000
    ) AS p95
    FROM public.processing_jobs
    WHERE type::text = ${type}
      AND created_at >= ${since}
      AND status::text IN ('COMPLETED', 'FAILED')
      AND COALESCE(completed_at, updated_at) >= COALESCE(started_at, created_at)
  `;
  const raw = toNumber(rows?.[0]?.p95);
  if (!Number.isFinite(raw) || raw <= 0) return null;
  return Math.round(raw);
}

export async function getInfraJobs(range: TimeRange = '24h') {
  const since = rangeToStartDate(range);
  const types = [
    ProcessingJobType.STORYBOARD_GENERATION,
    ProcessingJobType.VIDEO_RENDER,
    ProcessingJobType.BATCH_PROCESSING,
  ];

  const byType: Record<string, {
    queued: number;
    running: number;
    completed24h: number;
    failed24h: number;
    p95DurationMs: number | null;
  }> = {};

  await Promise.all(
    types.map(async (type) => {
      const [queued, running, completed24h, failed24h, p95DurationMs] = await Promise.all([
        prisma.processingJob.count({
          where: {
            type,
            status: ProcessingJobStatus.QUEUED,
          },
        }),
        prisma.processingJob.count({
          where: {
            type,
            status: ProcessingJobStatus.PROCESSING,
          },
        }),
        prisma.processingJob.count({
          where: {
            type,
            status: ProcessingJobStatus.COMPLETED,
            createdAt: { gte: since },
          },
        }),
        prisma.processingJob.count({
          where: {
            type,
            status: ProcessingJobStatus.FAILED,
            createdAt: { gte: since },
          },
        }),
        getP95DurationMsForType(type, since).catch(() => null),
      ]);

      byType[type] = {
        queued,
        running,
        completed24h,
        failed24h,
        p95DurationMs,
      };
    })
  );

  const recentFailures = await prisma.processingJob.findMany({
    where: {
      status: ProcessingJobStatus.FAILED,
      createdAt: { gte: since },
    },
    orderBy: { createdAt: 'desc' },
    take: 20,
    select: {
      id: true,
      type: true,
      error: true,
      message: true,
      createdAt: true,
    },
  });

  return {
    range,
    byType: {
      STORYBOARD_GENERATION: byType[ProcessingJobType.STORYBOARD_GENERATION] || {
        queued: 0,
        running: 0,
        completed24h: 0,
        failed24h: 0,
        p95DurationMs: null,
      },
      VIDEO_RENDER: byType[ProcessingJobType.VIDEO_RENDER] || {
        queued: 0,
        running: 0,
        completed24h: 0,
        failed24h: 0,
        p95DurationMs: null,
      },
      BATCH_PROCESSING: byType[ProcessingJobType.BATCH_PROCESSING] || {
        queued: 0,
        running: 0,
        completed24h: 0,
        failed24h: 0,
        p95DurationMs: null,
      },
    },
    recentFailures: recentFailures.map((item) => ({
      id: item.id,
      type: item.type,
      message: item.error || item.message || 'Falha sem mensagem.',
      createdAt: item.createdAt.toISOString(),
    })),
    updatedAt: nowIso(),
  };
}

export async function listInfraAudit(args: {
  range?: TimeRange;
  page?: number;
  limit?: number;
  userEmail?: string;
  action?: string;
}) {
  const range = args.range || '7d';
  const minTs = Date.now() - rangeToMs(range);
  const page = Math.max(1, args.page || 1);
  const limit = Math.max(1, Math.min(200, args.limit || 50));
  const userEmailFilter = String(args.userEmail || '').trim().toLowerCase();
  const actionFilter = String(args.action || '').trim().toLowerCase();

  const filtered = infraAuditLogs.filter((item) => {
    const createdAtMs = new Date(item.createdAt).getTime();
    if (!Number.isFinite(createdAtMs) || createdAtMs < minTs) return false;
    if (userEmailFilter && !item.userEmail.toLowerCase().includes(userEmailFilter)) return false;
    if (actionFilter && !item.action.toLowerCase().includes(actionFilter)) return false;
    return true;
  });

  const start = (page - 1) * limit;
  const items = filtered.slice(start, start + limit);

  return {
    items,
    page,
    limit,
    total: filtered.length,
    updatedAt: nowIso(),
  };
}
