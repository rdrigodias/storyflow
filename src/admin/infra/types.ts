export type Severity = 'ok' | 'warning' | 'critical' | 'emergency';
export type AlertStatus = 'active' | 'acknowledged' | 'silenced' | 'resolved';
export type TimeRange = '24h' | '7d' | '30d';
export type MetricUnit = '%' | 'GB' | 'MB' | 'count' | 'ms';

export interface KpiMetric {
  id: string;
  label: string;
  value: number;
  unit: MetricUnit;
  severity: Severity;
  trendPct?: number;
  sparkline?: number[];
  updatedAt: string;
}

export interface InfraOverviewResponse {
  range: TimeRange;
  metrics: KpiMetric[];
  activeAlerts: number;
  queueByType: Record<string, number>;
  failure24hByType: Record<string, number>;
  updatedAt: string;
}

export interface InfraStorageTableGrowth {
  table: string;
  sizeGb: number;
  growth24hGb: number;
  growth7dGb: number;
}

export interface InfraStorageTrendPoint {
  ts: string;
  usedPct: number;
}

export interface InfraStorageResponse {
  diskUsedPct: number;
  diskFreeGb: number;
  dockerReclaimableGb: number;
  tmpStoryflowGb: number;
  dbSizeGb: number;
  dbDailyGrowthGb: number;
  forecastDaysTo80Pct: number | null;
  topTables: InfraStorageTableGrowth[];
  diskTrend: InfraStorageTrendPoint[];
  updatedAt: string;
}

export interface AlertItem {
  id: string;
  severity: Severity;
  status: AlertStatus;
  metric: string;
  currentValue: number;
  threshold: number;
  startedAt: string;
  message: string;
  owner?: string | null;
}

export interface InfraAlertsResponse {
  items: AlertItem[];
  page: number;
  limit: number;
  total: number;
  updatedAt: string;
}

export interface InfraAlertsQuery {
  status?: AlertStatus;
  severity?: Severity;
  page?: number;
  limit?: number;
}

export interface OpsRoutine {
  id: string;
  name: string;
  status: Severity;
  lastRunAt: string | null;
  durationMs: number | null;
  freedGb: number;
  success: boolean;
  message?: string;
}

export interface InfraOpsResponse {
  routines: OpsRoutine[];
  updatedAt: string;
}

export type JobType = 'STORYBOARD_GENERATION' | 'VIDEO_RENDER' | 'BATCH_PROCESSING';

export interface JobTypeStats {
  queued: number;
  running: number;
  completed24h: number;
  failed24h: number;
  p95DurationMs: number | null;
}

export interface RecentFailure {
  id: string;
  type: JobType;
  message: string;
  createdAt: string;
}

export interface InfraJobsResponse {
  range: TimeRange;
  byType: Record<JobType, JobTypeStats>;
  recentFailures: RecentFailure[];
  updatedAt: string;
}

export interface AuditItem {
  id: string;
  createdAt: string;
  userEmail: string;
  action: string;
  target: string;
  result: 'success' | 'failed';
  ip?: string | null;
}

export interface InfraAuditQuery {
  range?: TimeRange;
  page?: number;
  limit?: number;
  userEmail?: string;
  action?: string;
}

export interface InfraAuditResponse {
  items: AuditItem[];
  page: number;
  limit: number;
  total: number;
  updatedAt: string;
}

export interface InfraActionResult {
  success: boolean;
  message?: string;
}
