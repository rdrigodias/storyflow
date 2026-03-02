import React, { Suspense, lazy } from 'react';
import {
  Routes,
  Route,
  Navigate,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router-dom';
import { useAuth } from './context/AuthContext';
import { getProject, listProjects } from './core/services/projectService';

const LoginScreen = lazy(() =>
  import('./components/LoginScreen').then((m) => ({ default: m.LoginScreen }))
);
const AdminDashboard = lazy(() =>
  import('./components/AdminDashboard').then((m) => ({ default: m.AdminDashboard }))
);
const Register = lazy(() =>
  import('./pages/Register').then((m) => ({ default: m.Register }))
);
const PendingApproval = lazy(() =>
  import('./pages/PendingApproval').then((m) => ({ default: m.PendingApproval }))
);
const ProjetoConfigurar = lazy(() =>
  import('./pages/ProjetoConfigurar').then((m) => ({ default: m.ProjetoConfigurar }))
);
const ProjetoEditor = lazy(() =>
  import('./pages/ProjetoEditor').then((m) => ({ default: m.ProjetoEditor }))
);
const ProjectHub = lazy(() =>
  import('./pages/ProjectHub').then((m) => ({ default: m.ProjectHub }))
);

const PROJECT_ID_STORAGE_KEY = 'storyboardProjectId';
const NEW_PROJECT_ID = 'novo';
const ENABLE_PROJECT_HUB = (import.meta.env.VITE_PROJECT_HUB_V2 ?? '1') !== '0';
const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

const RouteLoader = () => (
  <div className="min-h-screen bg-gray-950 text-gray-300 flex items-center justify-center text-sm font-semibold">
    Carregando...
  </div>
);

const ProtectedRoute = ({ children, requireAdmin = false }: { children: React.ReactNode, requireAdmin?: boolean }) => {
  const { isAuthenticated, user } = useAuth();
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  if (requireAdmin && user?.role !== 'ADMIN') return <Navigate to="/app" replace />;
  return <>{children}</>;
};

function hasStoryboard(project: any) {
  const scenes = project?.resultJson?.scenes;
  return Array.isArray(scenes) && scenes.length > 0;
}

function LegacyAppRedirect() {
  const [target, setTarget] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;

    const resolveRoute = async () => {
      const storedProjectId = localStorage.getItem(PROJECT_ID_STORAGE_KEY);
      if (storedProjectId && storedProjectId !== NEW_PROJECT_ID) {
        try {
          const project = await getProject(storedProjectId);
          if (cancelled) return;
          setTarget(
            `/projeto/${storedProjectId}/${hasStoryboard(project) ? 'editor' : 'configurar'}`
          );
          return;
        } catch {
          localStorage.removeItem(PROJECT_ID_STORAGE_KEY);
        }
      }

      try {
        const projects = await listProjects();
        if (projects.length > 0) {
          const firstProjectId = projects[0].id;
          localStorage.setItem(PROJECT_ID_STORAGE_KEY, firstProjectId);
          const project = await getProject(firstProjectId);
          if (cancelled) return;
          setTarget(`/projeto/${firstProjectId}/${hasStoryboard(project) ? 'editor' : 'configurar'}`);
          return;
        }
      } catch {
        // fallback below
      }

      if (!cancelled) {
        setTarget(`/projeto/${NEW_PROJECT_ID}/configurar`);
      }
    };

    void resolveRoute();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!target) return <RouteLoader />;
  return <Navigate to={target} replace />;
}

function ProjectStoryboardGuard({
  children,
  mode,
}: {
  children: React.ReactNode;
  mode: 'configurar' | 'editor';
}) {
  const { projectId } = useParams<{ projectId: string }>();
  const [status, setStatus] = React.useState<'checking' | 'has' | 'empty'>('checking');

  React.useEffect(() => {
    let cancelled = false;
    setStatus('checking');

    const check = async () => {
      if (!projectId || projectId === NEW_PROJECT_ID) {
        if (!cancelled) setStatus('empty');
        return;
      }

      const retryDelaysMs = mode === 'editor' ? [0, 250, 500, 1000] : [0];

      for (let attempt = 0; attempt < retryDelaysMs.length; attempt += 1) {
        if (attempt > 0) {
          await sleep(retryDelaysMs[attempt]);
        }

        try {
          const project = await getProject(projectId);
          if (cancelled) return;
          const hasScenes = hasStoryboard(project);

          console.debug('[routeGuard][projectCheck]', {
            mode,
            projectId,
            attempt: attempt + 1,
            hasScenes,
          });

          if (hasScenes) {
            setStatus('has');
            return;
          }
        } catch (error) {
          console.debug('[routeGuard][projectCheck] fetch failed', {
            mode,
            projectId,
            attempt: attempt + 1,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      if (!cancelled) setStatus('empty');
    };

    void check();
    return () => {
      cancelled = true;
    };
  }, [projectId, mode]);

  if (status === 'checking') return <RouteLoader />;

  if (status === 'empty' && mode === 'editor') {
    return <Navigate to={`/projeto/${projectId || NEW_PROJECT_ID}/configurar`} replace />;
  }

  if (status === 'has' && mode === 'configurar') {
    return <Navigate to={`/projeto/${projectId || NEW_PROJECT_ID}/editor`} replace />;
  }

  return <>{children}</>;
}

function ProjectEntryRedirect() {
  const { projectId } = useParams<{ projectId: string }>();
  const [target, setTarget] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;

    const resolve = async () => {
      const resolvedProjectId = projectId || NEW_PROJECT_ID;
      if (resolvedProjectId === NEW_PROJECT_ID) {
        if (!cancelled) setTarget(`/projeto/${NEW_PROJECT_ID}/configurar`);
        return;
      }

      try {
        const project = await getProject(resolvedProjectId);
        if (cancelled) return;
        setTarget(`/projeto/${resolvedProjectId}/${hasStoryboard(project) ? 'editor' : 'configurar'}`);
      } catch {
        if (!cancelled) setTarget(`/projeto/${resolvedProjectId}/configurar`);
      }
    };

    void resolve();
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  if (!target) return <RouteLoader />;
  return <Navigate to={target} replace />;
}

function LegacyProjectRouteRedirect({
  mode,
}: {
  mode?: 'configurar' | 'editor';
}) {
  const { projectId } = useParams<{ projectId: string }>();
  const suffix = mode ? `/${mode}` : '';
  if (!projectId) {
    return <Navigate to="/app" replace />;
  }

  return <Navigate to={`/projeto/${projectId}${suffix}`} replace />;
}

function AppRoutes() {
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const isAdminView = location.pathname.startsWith('/admin');
  const isProjectEditorView = /^\/projeto\/[^/]+\/editor\/?$/.test(location.pathname);

  return (
    <>
      {user?.role === 'ADMIN' && !isProjectEditorView && (
          <div className="bg-red-950/30 border-b border-red-900/30 p-2 sticky top-0 z-50 backdrop-blur-sm">
              <div className="flex justify-center gap-4">
                  <button onClick={() => navigate('/app')} className={`text-[10px] font-black uppercase tracking-widest px-4 py-1.5 rounded-full transition-all ${!isAdminView ? 'bg-red-600 text-white shadow-lg shadow-red-900/50' : 'text-red-400 hover:bg-red-900/40'}`}>
                      🎬 App de Vídeo
                  </button>
                  <button onClick={() => navigate('/admin')} className={`text-[10px] font-black uppercase tracking-widest px-4 py-1.5 rounded-full transition-all ${isAdminView ? 'bg-red-600 text-white shadow-lg shadow-red-900/50' : 'text-red-400 hover:bg-red-900/40'}`}>
                      🛡️ Painel Admin
                  </button>
              </div>
          </div>
      )}

      <Suspense fallback={<RouteLoader />}>
        <Routes>
          <Route path="/login" element={<LoginScreen />} />
          <Route path="/register" element={<Register />} />
          <Route path="/pending" element={<PendingApproval />} />
          <Route
            path="/app"
            element={
              <ProtectedRoute>
                {ENABLE_PROJECT_HUB ? <ProjectHub /> : <LegacyAppRedirect />}
              </ProtectedRoute>
            }
          />
          <Route path="/dashboard" element={<ProtectedRoute><Navigate to="/app" replace /></ProtectedRoute>} />
          <Route path="/storyboard" element={<ProtectedRoute><Navigate to="/app" replace /></ProtectedRoute>} />
          <Route path="/editor" element={<ProtectedRoute><Navigate to="/app" replace /></ProtectedRoute>} />
          <Route
            path="/dashboard/:projectId"
            element={
              <ProtectedRoute>
                <LegacyProjectRouteRedirect />
              </ProtectedRoute>
            }
          />
          <Route
            path="/storyboard/:projectId"
            element={
              <ProtectedRoute>
                <LegacyProjectRouteRedirect mode="configurar" />
              </ProtectedRoute>
            }
          />
          <Route
            path="/editor/:projectId"
            element={
              <ProtectedRoute>
                <LegacyProjectRouteRedirect mode="editor" />
              </ProtectedRoute>
            }
          />
          <Route
            path="/projeto/:projectId"
            element={
              <ProtectedRoute>
                <ProjectEntryRedirect />
              </ProtectedRoute>
            }
          />
          <Route
            path="/projeto/:projectId/configurar"
            element={
              <ProtectedRoute>
                <ProjectStoryboardGuard mode="configurar">
                  <ProjetoConfigurar />
                </ProjectStoryboardGuard>
              </ProtectedRoute>
            }
          />
          <Route
            path="/projeto/:projectId/editor"
            element={
              <ProtectedRoute>
                <ProjectStoryboardGuard mode="editor">
                  <ProjetoEditor />
                </ProjectStoryboardGuard>
              </ProtectedRoute>
            }
          />
          <Route path="/admin" element={<ProtectedRoute requireAdmin={true}><AdminDashboard /></ProtectedRoute>} />
          <Route path="/" element={<Navigate to="/app" replace />} />
        </Routes>
      </Suspense>
    </>
  );
}

export default function App() {
  return <AppRoutes />;
}
