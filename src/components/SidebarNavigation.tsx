import React from 'react';
import {
  Clock3,
  FolderOpen,
  Home,
  LogOut,
  UserCircle2,
} from 'lucide-react';

export type SidebarToolStatus = 'active' | 'coming_soon';

export type SidebarTool = {
  id: string;
  label: string;
  status: SidebarToolStatus;
  Icon: React.ComponentType<{ className?: string }>;
};

type SidebarNavigationProps = {
  displayName: string;
  email?: string | null;
  planLabel: string;
  daysRemaining: number | null;
  tools: SidebarTool[];
  onGoHome: () => void;
  onOpenProjects: () => void;
  onOpenAccount: () => void;
  onLogout: () => void;
  onToolClick: (tool: SidebarTool) => void;
};

function renderDaysLabel(daysRemaining: number | null) {
  if (daysRemaining === null) return '--';
  if (daysRemaining < 0) return '0';
  return String(daysRemaining);
}

export function SidebarNavigation({
  displayName,
  email,
  planLabel,
  daysRemaining,
  tools,
  onGoHome,
  onOpenProjects,
  onOpenAccount,
  onLogout,
  onToolClick,
}: SidebarNavigationProps) {
  return (
    <aside className="hidden lg:flex w-64 shrink-0 h-[calc(100vh-32px)] sticky top-4 rounded-2xl border border-cyan-500/20 bg-gradient-to-b from-[#09192a] via-[#08121f] to-[#070f19] p-3 flex-col">
      <div className="rounded-xl border border-white/10 bg-white/5 px-3 py-2">
        <p className="text-sm font-bold text-white truncate">{displayName}</p>
        <p className="text-xs text-cyan-200/70 truncate">{email || '--'}</p>
      </div>

      <div className="mt-3 rounded-xl border border-cyan-500/25 bg-cyan-500/5 px-3 py-2">
        <p className="text-[10px] uppercase tracking-wider text-cyan-200/70 font-bold">Plano Atual</p>
        <p className="text-sm font-semibold text-white mt-0.5">{planLabel}</p>
        <p className="text-[10px] uppercase tracking-wider text-cyan-200/70 font-bold mt-2">Expira em</p>
        <p className="text-xs text-white mt-0.5 inline-flex items-center gap-1.5">
          <Clock3 className="w-3.5 h-3.5 text-cyan-300/80" />
          {renderDaysLabel(daysRemaining)} dias
        </p>
      </div>

      <div className="mt-4 space-y-1">
        <button
          type="button"
          onClick={onGoHome}
          className="w-full text-left px-3 py-2 rounded-lg bg-cyan-500/20 border border-cyan-400/30 text-cyan-100 text-sm font-semibold inline-flex items-center gap-2"
        >
          <Home className="w-4 h-4" />
          Início
        </button>
        <button
          type="button"
          onClick={onOpenProjects}
          className="w-full text-left px-3 py-2 rounded-lg text-gray-300 hover:bg-white/5 text-sm inline-flex items-center gap-2"
        >
          <FolderOpen className="w-4 h-4 text-cyan-300/80" />
          Projetos
        </button>
        <button
          type="button"
          onClick={onOpenAccount}
          className="w-full text-left px-3 py-2 rounded-lg text-gray-300 hover:bg-white/5 text-sm inline-flex items-center gap-2"
        >
          <UserCircle2 className="w-4 h-4 text-cyan-300/80" />
          Minha conta
        </button>
      </div>

      <div className="mt-5 border-t border-white/10 pt-4">
        <p className="text-[11px] uppercase tracking-wider text-cyan-200/60 font-bold">Ferramentas</p>
        <div className="mt-2 space-y-1">
          {tools.map((tool) => (
            <button
              key={tool.id}
              type="button"
              onClick={() => onToolClick(tool)}
              className={`w-full px-2.5 py-2 rounded-lg text-left inline-flex items-center gap-2 text-sm transition-colors ${
                tool.status === 'coming_soon'
                  ? 'text-gray-300/90 bg-white/[0.02] hover:bg-white/[0.05] cursor-not-allowed'
                  : 'text-gray-300 hover:bg-white/5'
              }`}
            >
              <tool.Icon className="w-4 h-4 text-cyan-300/80" />
              <span className="truncate">{tool.label}</span>
              {tool.status === 'coming_soon' && (
                <span className="ml-auto rounded border border-amber-400/40 bg-amber-500/10 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-amber-200">
                  Em breve
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-auto space-y-2">
        <button
          type="button"
          onClick={onLogout}
          className="w-full px-3 py-2 rounded-lg border border-red-500/30 bg-red-900/20 hover:bg-red-900/35 text-sm font-semibold text-red-100 inline-flex items-center justify-center gap-2"
        >
          <LogOut className="w-4 h-4" />
          Sair
        </button>
      </div>
    </aside>
  );
}
