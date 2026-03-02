import React, { useState } from 'react';
import { Bell, Database, HardDrive, LayoutDashboard, ListChecks, ScrollText, Wrench } from 'lucide-react';
import { InfraAlertsPage } from './InfraAlertsPage';
import { InfraAuditPage } from './InfraAuditPage';
import { InfraJobsPage } from './InfraJobsPage';
import { InfraOpsPage } from './InfraOpsPage';
import { InfraOverviewPage } from './InfraOverviewPage';
import { InfraStoragePage } from './InfraStoragePage';

type InfraTab = 'overview' | 'storage' | 'alerts' | 'ops' | 'jobs' | 'audit';

const TABS: Array<{ value: InfraTab; label: string; Icon: React.ComponentType<{ className?: string }> }> = [
  { value: 'overview', label: 'Overview', Icon: LayoutDashboard },
  { value: 'storage', label: 'Storage', Icon: HardDrive },
  { value: 'alerts', label: 'Alertas', Icon: Bell },
  { value: 'ops', label: 'Ops', Icon: Wrench },
  { value: 'jobs', label: 'Jobs', Icon: ListChecks },
  { value: 'audit', label: 'Auditoria', Icon: ScrollText },
];

export function InfraDashboardPage() {
  const [activeTab, setActiveTab] = useState<InfraTab>('overview');

  return (
    <div className="space-y-4">
      <div className="px-6">
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-gray-700 bg-gray-900/70 p-2">
          {TABS.map(({ value, label, Icon }) => (
            <button
              key={value}
              type="button"
              onClick={() => setActiveTab(value)}
              className={`px-3 py-2 rounded-lg text-xs font-black uppercase tracking-wider inline-flex items-center gap-1.5 transition-colors ${
                activeTab === value
                  ? 'bg-indigo-600 text-white'
                  : 'text-gray-300 bg-gray-800/70 hover:bg-gray-700'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </button>
          ))}
        </div>
      </div>

      {activeTab === 'overview' && <InfraOverviewPage />}
      {activeTab === 'storage' && <InfraStoragePage />}
      {activeTab === 'alerts' && <InfraAlertsPage />}
      {activeTab === 'ops' && <InfraOpsPage />}
      {activeTab === 'jobs' && <InfraJobsPage />}
      {activeTab === 'audit' && <InfraAuditPage />}

      {activeTab !== 'overview' && (
        <div className="px-6 text-[11px] text-gray-500 inline-flex items-center gap-1.5">
          <Database className="w-3.5 h-3.5" />
          Dados exibidos a partir da API de infraestrutura (`/admin/infra/*`).
        </div>
      )}
    </div>
  );
}
