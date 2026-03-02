import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Clapperboard,
  FileText,
  FolderOpen,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { AccountModal } from '../components/AccountModal';
import { SidebarNavigation, type SidebarTool } from '../components/SidebarNavigation';
import { useAuth } from '../context/AuthContext';
import { useUI } from '../context/UIContext';
import {
  createProject,
  deleteProject,
  getProject,
  listProjects,
  type StoryboardProjectSummary,
  updateProject,
} from '../core/services/projectService';
import { useProjectGalleryState } from '../core/hooks/useProjectGalleryState';
import { getApiBase } from '../utils/apiBase';
import { handleUnauthorizedStatus } from '../utils/authSession';

const PROJECT_ID_STORAGE_KEY = 'storyboardProjectId';
const PROJECTS_PAGE_SIZE = 20;
const HUB_RECENT_PROJECTS_LIMIT = 6;
const API_BASE = getApiBase();

type AccountTab = 'profile' | 'password' | 'apikey';

type ProjectPreview = {
  thumbnailUrl: string | null;
  sceneCount: number;
};

const QUICK_TOOLS: SidebarTool[] = [
  { id: 'text-to-speech', label: 'Texto em Fala', status: 'coming_soon', Icon: Wand2 },
  { id: 'srt-generator', label: 'Gerador de SRT', status: 'coming_soon', Icon: FileText },
];

const SORTED_QUICK_TOOLS = [...QUICK_TOOLS].sort((a, b) => {
  if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
  return a.label.localeCompare(b.label, 'pt-BR', { sensitivity: 'base' });
});

const getProjectTitleLabel = (projectId?: string | null, title?: string | null) => {
  if (title && title.trim()) return title.trim();
  const shortId = projectId ? projectId.slice(0, 8) : '';
  return shortId ? `Projeto ${shortId}` : 'Projeto sem título';
};

const getProjectStatusLabel = (status?: StoryboardProjectSummary['status']) => {
  switch (status) {
    case 'COMPLETED':
      return 'Concluído';
    case 'PROCESSING':
      return 'Processando';
    case 'FAILED':
      return 'Falhou';
    default:
      return 'Rascunho';
  }
};

const PLAN_LABELS: Record<string, string> = {
  PLAN_30_DAYS: 'Mensal',
  PLAN_3_MONTHS: 'Trimestral',
  PLAN_6_MONTHS: 'Semestral',
  PLAN_1_YEAR: 'Anual',
};

const getPlanLabel = (plan?: string) => {
  if (!plan) return 'Free';
  return PLAN_LABELS[plan] || plan;
};

const getDaysRemaining = (expiresAt?: string | null) => {
  if (!expiresAt) return null;
  const expiresAtDate = new Date(expiresAt);
  if (Number.isNaN(expiresAtDate.getTime())) return null;
  const diffMs = expiresAtDate.getTime() - Date.now();
  return Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
};

const formatProjectUpdatedAtLabel = (dateLike?: string) => {
  if (!dateLike) return '';
  const parsed = new Date(dateLike);
  if (Number.isNaN(parsed.getTime())) return '';
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(parsed);
};

const resolvePreviewFromScenes = (rawScenes: unknown): ProjectPreview => {
  const scenesArray = Array.isArray(rawScenes) ? rawScenes : [];
  const firstSceneWithImage = scenesArray.find((scene) => {
    const imageUrl =
      typeof (scene as { imageUrl?: unknown })?.imageUrl === 'string'
        ? (scene as { imageUrl: string }).imageUrl.trim()
        : '';
    return imageUrl.length > 0;
  }) as { imageUrl?: string } | undefined;

  return {
    thumbnailUrl:
      typeof firstSceneWithImage?.imageUrl === 'string' && firstSceneWithImage.imageUrl.trim()
        ? firstSceneWithImage.imageUrl.trim()
        : null,
    sceneCount: scenesArray.length,
  };
};

export function ProjectHub() {
  const navigate = useNavigate();
  const { user, logout, updateUser } = useAuth();
  const { toast, confirm } = useUI();
  const projectsSectionRef = useRef<HTMLElement | null>(null);
  const projectsSearchInputRef = useRef<HTMLInputElement | null>(null);
  const [isAccountOpen, setIsAccountOpen] = useState(false);
  const [accountInitialTab, setAccountInitialTab] = useState<AccountTab>('profile');
  const [isProjectGalleryOpen, setIsProjectGalleryOpen] = useState(false);
  const [isGallerySearchUnlocked, setIsGallerySearchUnlocked] = useState(false);
  const [hasLoadedFullProjects, setHasLoadedFullProjects] = useState(false);
  const [hasApiKey, setHasApiKey] = useState(false);
  const [hasTogetherApiKey, setHasTogetherApiKey] = useState(false);
  const [hasOpenAIApiKey, setHasOpenAIApiKey] = useState(false);

  const [projects, setProjects] = useState<StoryboardProjectSummary[]>([]);
  const [isLoadingProjects, setIsLoadingProjects] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [activeProjectActionId, setActiveProjectActionId] = useState<string | null>(null);

  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [newProjectTitle, setNewProjectTitle] = useState('');
  const [isCreatingProject, setIsCreatingProject] = useState(false);

  const [renameProjectId, setRenameProjectId] = useState<string | null>(null);
  const [renameProjectInput, setRenameProjectInput] = useState('');
  const [isRenamingProject, setIsRenamingProject] = useState(false);
  const [isDeletingProject, setIsDeletingProject] = useState(false);

  const [previewById, setPreviewById] = useState<Record<string, ProjectPreview>>({});
  const [previewLoadingById, setPreviewLoadingById] = useState<Record<string, boolean>>({});
  const previewCacheRef = useRef<Record<string, ProjectPreview>>({});
  const previewLoadingRef = useRef<Set<string>>(new Set());

  const displayName =
    [user?.firstName, user?.lastName].filter(Boolean).join(' ').trim() ||
    user?.name ||
    user?.email?.split('@')[0] ||
    'Perfil';
  const planLabel = getPlanLabel(user?.plan);
  const daysRemaining = getDaysRemaining(user?.expiresAt ?? null);

  const {
    searchTerm,
    setSearchTerm,
    statusFilter,
    setStatusFilter,
    sortMode,
    setSortMode,
    clearFilters,
    page,
    setPage,
    filteredProjects,
    totalPages,
    currentPage,
    pageProjects,
    visibleStart: pageVisibleStart,
    visibleEnd: pageVisibleEnd,
    hasActiveFilters,
    selectedIds,
    clearSelection,
    selectionCount,
    allVisibleSelected,
    hasSelection,
    toggleProjectSelection,
    toggleSelectVisibleProjects,
    menuProjectId,
    setMenuProjectId,
    menuPlacement,
    mobileActionProjectId,
    setMobileActionProjectId,
    closeMenus,
    openProjectActionsMenu,
    removeProjectsFromState,
  } = useProjectGalleryState({
    projects,
    pageSize: PROJECTS_PAGE_SIZE,
    getProjectTitleLabel: (project) => getProjectTitleLabel(project.id, project.title),
    getProjectStatusLabel: (status) => getProjectStatusLabel(status),
  });

  const renameProject = renameProjectId
    ? projects.find((project) => project.id === renameProjectId) || null
    : null;
  const currentProjectId = localStorage.getItem(PROJECT_ID_STORAGE_KEY);
  const mobileProjectActionProject = mobileActionProjectId
    ? projects.find((project) => project.id === mobileActionProjectId) || null
    : null;
  const recentProjects = useMemo(() => {
    return [...projects]
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
      .slice(0, HUB_RECENT_PROJECTS_LIMIT);
  }, [projects]);
  const previewTargetProjectIds = useMemo(
    () =>
      (isProjectGalleryOpen ? pageProjects : recentProjects)
        .map((project) => project.id)
        .filter(Boolean),
    [isProjectGalleryOpen, pageProjects, recentProjects]
  );
  const previewTargetProjectIdsKey = previewTargetProjectIds.join('|');

  useEffect(() => {
    previewCacheRef.current = previewById;
  }, [previewById]);

  useEffect(() => {
    setHasApiKey(!!user?.hasGoogleApiKey);
    setHasTogetherApiKey(!!user?.hasTogetherApiKey);
    setHasOpenAIApiKey(!!user?.hasOpenAIApiKey);
  }, [user?.hasGoogleApiKey, user?.hasTogetherApiKey, user?.hasOpenAIApiKey]);

  const loadProjects = async (mode: 'recent' | 'full' = 'recent') => {
    try {
      setIsLoadingProjects(true);
      setLoadError(null);
      const data = await listProjects({
        sort: 'updated_desc',
        limit: mode === 'recent' ? HUB_RECENT_PROJECTS_LIMIT : undefined,
      });
      setProjects(data);
      setHasLoadedFullProjects(mode === 'full');
    } catch (err: any) {
      const message = err?.message || 'Falha ao carregar projetos.';
      setLoadError(message);
      toast({ kind: 'error', message });
    } finally {
      setIsLoadingProjects(false);
    }
  };

  const hydratePreviews = async (projectIds: string[]) => {
    const idsToLoad = Array.from(new Set(projectIds.filter(Boolean))).filter((projectId) => {
      const alreadyCached = Object.prototype.hasOwnProperty.call(previewCacheRef.current, projectId);
      const isLoading = previewLoadingRef.current.has(projectId);
      return !alreadyCached && !isLoading;
    });

    if (idsToLoad.length === 0) return;

    idsToLoad.forEach((projectId) => {
      previewLoadingRef.current.add(projectId);
      setPreviewLoadingById((prev) => ({ ...prev, [projectId]: true }));
    });

    const batchSize = 6;
    for (let index = 0; index < idsToLoad.length; index += batchSize) {
      const batch = idsToLoad.slice(index, index + batchSize);
      await Promise.all(
        batch.map(async (projectId) => {
          try {
            const detail = await getProject(projectId);
            const preview = resolvePreviewFromScenes(detail?.resultJson?.scenes);
            setPreviewById((prev) => ({ ...prev, [projectId]: preview }));
          } catch {
            setPreviewById((prev) => ({ ...prev, [projectId]: { thumbnailUrl: null, sceneCount: 0 } }));
          } finally {
            previewLoadingRef.current.delete(projectId);
            setPreviewLoadingById((prev) => ({ ...prev, [projectId]: false }));
          }
        })
      );
    }
  };

  useEffect(() => {
    void loadProjects('recent');
  }, []);

  useEffect(() => {
    if (previewTargetProjectIds.length === 0) return;
    void hydratePreviews(previewTargetProjectIds);
  }, [previewTargetProjectIdsKey]);

  useEffect(() => {
    if (!isProjectGalleryOpen) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      closeProjectGallery();
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isProjectGalleryOpen]);

  useEffect(() => {
    const userEmail = (user?.email || '').trim().toLowerCase();
    if (!isAccountOpen || !userEmail) return;
    if (searchTerm.trim().toLowerCase() !== userEmail) return;
    setSearchTerm('');
  }, [isAccountOpen, searchTerm, user?.email, setSearchTerm]);

  useEffect(() => {
    if (!isProjectGalleryOpen) return;
    const input = projectsSearchInputRef.current;
    if (!input) return;

    const userEmail = (user?.email || '').trim().toLowerCase();
    if (!userEmail) return;
    if (input.value.trim().toLowerCase() !== userEmail) return;
    setSearchTerm('');
    input.value = '';
  }, [isProjectGalleryOpen, user?.email, setSearchTerm]);

  const handleOpenProject = (projectId: string) => {
    localStorage.setItem(PROJECT_ID_STORAGE_KEY, projectId);
    navigate(`/projeto/${projectId}`);
  };

  const handleCreateProject = async () => {
    if (isCreatingProject) return;
    const normalizedTitle = newProjectTitle.trim();
    if (!normalizedTitle) {
      toast({ kind: 'warning', message: 'Informe um nome para o novo projeto.' });
      return;
    }

    try {
      setIsCreatingProject(true);
      const created = await createProject({
        title: normalizedTitle,
        inputJson: { imageGenerationMode: 'standard' },
      });
      localStorage.setItem(PROJECT_ID_STORAGE_KEY, created.id);
      setIsCreateModalOpen(false);
      setNewProjectTitle('');
      toast({ kind: 'success', message: 'Projeto criado com sucesso.' });
      navigate(`/projeto/${created.id}/configurar`);
    } catch (err: any) {
      toast({ kind: 'error', message: err?.message || 'Falha ao criar projeto.' });
    } finally {
      setIsCreatingProject(false);
    }
  };

  const handleStartRenameProject = (project: StoryboardProjectSummary) => {
    setMenuProjectId(null);
    setRenameProjectId(project.id);
    setRenameProjectInput(getProjectTitleLabel(project.id, project.title));
  };

  const handleSaveRenameProject = async () => {
    if (isRenamingProject || !renameProject) return;

    const normalizedTitle = renameProjectInput.trim();
    const titleToSave = normalizedTitle || getProjectTitleLabel(renameProject.id, null);

    try {
      setIsRenamingProject(true);
      const updated = await updateProject(renameProject.id, { title: titleToSave });
      setProjects((prev) =>
        prev.map((project) =>
          project.id === updated.id
            ? {
                ...project,
                title: updated.title,
                updatedAt: updated.updatedAt,
                status: updated.status,
                lastError: updated.lastError,
              }
            : project
        )
      );
      setRenameProjectId(null);
      setRenameProjectInput('');
      toast({ kind: 'success', message: 'Projeto renomeado.' });
    } catch (err: any) {
      toast({ kind: 'error', message: err?.message || 'Falha ao renomear projeto.' });
    } finally {
      setIsRenamingProject(false);
    }
  };

  const removeProjectFromLocalState = (projectIds: string[]) => {
    if (projectIds.length === 0) return;
    const deletedSet = new Set(projectIds);
    setProjects((prev) => prev.filter((item) => !deletedSet.has(item.id)));
    removeProjectsFromState(projectIds);
    setPreviewById((prev) => {
      const next = { ...prev };
      projectIds.forEach((projectId) => {
        delete next[projectId];
      });
      return next;
    });
    setPreviewLoadingById((prev) => {
      const next = { ...prev };
      projectIds.forEach((projectId) => {
        delete next[projectId];
      });
      return next;
    });
    projectIds.forEach((projectId) => {
      previewLoadingRef.current.delete(projectId);
      if (localStorage.getItem(PROJECT_ID_STORAGE_KEY) === projectId) {
        localStorage.removeItem(PROJECT_ID_STORAGE_KEY);
      }
    });
    if (renameProjectId && deletedSet.has(renameProjectId)) {
      setRenameProjectId(null);
      setRenameProjectInput('');
    }
  };

  const openProjectGallery = () => {
    setIsGallerySearchUnlocked(false);
    setIsProjectGalleryOpen(true);
    if (!hasLoadedFullProjects) {
      void loadProjects('full');
    }
    closeMenus();
    clearFilters();
    clearSelection();
    setRenameProjectId(null);
    setRenameProjectInput('');
    window.setTimeout(() => {
      projectsSearchInputRef.current?.focus();
    }, 120);
  };

  const closeProjectGallery = () => {
    setIsGallerySearchUnlocked(false);
    closeMenus();
    clearFilters();
    clearSelection();
    setRenameProjectId(null);
    setRenameProjectInput('');
    setIsProjectGalleryOpen(false);
  };

  const handleDeleteProjectById = async (projectId: string, options?: { skipConfirm?: boolean }) => {
    if (activeProjectActionId || isDeletingProject) return false;
    const project = projects.find((item) => item.id === projectId);
    if (!project) {
      toast({ kind: 'warning', message: 'Projeto não encontrado.' });
      return false;
    }

    if (!options?.skipConfirm) {
      const label = getProjectTitleLabel(project.id, project.title);
      const shouldDelete = await confirm({
        title: 'Excluir projeto?',
        description: `Essa ação remove "${label}" definitivamente.`,
        confirmLabel: 'Excluir',
        cancelLabel: 'Cancelar',
        danger: true,
      });
      if (!shouldDelete) return false;
    }

    try {
      setIsDeletingProject(true);
      setActiveProjectActionId(project.id);
      await deleteProject(project.id);
      removeProjectFromLocalState([project.id]);
      toast({ kind: 'success', message: 'Projeto excluído.' });
      return true;
    } catch (err: any) {
      toast({ kind: 'error', message: err?.message || 'Falha ao excluir projeto.' });
      return false;
    } finally {
      setActiveProjectActionId(null);
      setIsDeletingProject(false);
    }
  };

  const handleDeleteProject = async (project: StoryboardProjectSummary) => {
    closeMenus();
    await handleDeleteProjectById(project.id);
  };

  const handleDeleteProjectFromGallery = async (projectId: string) => {
    closeMenus();
    await handleDeleteProjectById(projectId);
  };

  const handleDeleteSelectedProjectsFromGallery = async () => {
    if (isDeletingProject) return;
    const selectedProjectIds = Array.from(selectedIds).filter((projectId) =>
      projects.some((project) => project.id === projectId)
    );

    if (selectedProjectIds.length === 0) {
      toast({ kind: 'warning', message: 'Selecione ao menos um projeto para excluir.' });
      return;
    }

    const shouldDelete = await confirm({
      title: `Excluir ${selectedProjectIds.length} projetos?`,
      description: 'Essa ação remove os projetos selecionados definitivamente.',
      confirmLabel: 'Excluir selecionados',
      cancelLabel: 'Cancelar',
      danger: true,
    });

    if (!shouldDelete) return;

    closeMenus();
    setIsDeletingProject(true);
    setActiveProjectActionId(selectedProjectIds[0] || null);

    const failedIds: string[] = [];
    const deletedIds: string[] = [];
    try {
      for (const projectId of selectedProjectIds) {
        try {
          await deleteProject(projectId);
          deletedIds.push(projectId);
        } catch {
          failedIds.push(projectId);
        }
      }

      if (deletedIds.length > 0) {
        removeProjectFromLocalState(deletedIds);
      }

      if (failedIds.length > 0 && deletedIds.length > 0) {
        toast({
          kind: 'warning',
          message: `${deletedIds.length} projetos excluídos. ${failedIds.length} falharam.`,
        });
      } else if (failedIds.length > 0) {
        toast({ kind: 'error', message: 'Não foi possível excluir os projetos selecionados.' });
      } else {
        toast({ kind: 'success', message: `${deletedIds.length} projetos excluídos com sucesso.` });
      }
    } finally {
      setActiveProjectActionId(null);
      setIsDeletingProject(false);
    }
  };

  const handleLoadProjectFromGallery = (projectId: string) => {
    closeMenus();
    closeProjectGallery();
    handleOpenProject(projectId);
  };

  const handleStartRenameProjectFromGallery = (project: StoryboardProjectSummary) => {
    closeMenus();
    handleStartRenameProject(project);
  };

  const refreshUserState = async () => {
    const token = localStorage.getItem('token');
    const res = await fetch(`${API_BASE}/me`, {
      headers: {
        Authorization: `Bearer ${token || ''}`,
      },
    });

    if (!res.ok) {
      if (handleUnauthorizedStatus(res.status)) return;
      return;
    }

    const data = await res.json().catch(() => ({}));
    updateUser({
      id: data?.id,
      email: data?.email,
      firstName: data?.firstName ?? null,
      lastName: data?.lastName ?? null,
      instagram: data?.instagram ?? null,
      avatarUrl: data?.avatarUrl ?? null,
      name: data?.name,
      role: data?.role,
      status: data?.status,
      plan: data?.plan,
      expiresAt: data?.expiresAt ?? null,
    });
    setHasApiKey(!!data?.hasGoogleApiKey);
    setHasTogetherApiKey(!!data?.hasTogetherApiKey);
    setHasOpenAIApiKey(!!data?.hasOpenAIApiKey);
  };

  const openAccount = (tab: AccountTab = 'profile') => {
    closeProjectGallery();
    setAccountInitialTab(tab);
    setIsAccountOpen(true);
  };

  const loadApiKeysStatus = async () => {
    const token = localStorage.getItem('token');
    let res = await fetch(`${API_BASE}/user/api-keys/status`, {
      headers: {
        Authorization: `Bearer ${token || ''}`,
      },
    });

    if (res.status === 404) {
      const legacyRes = await fetch(`${API_BASE}/user/api-key`, {
        headers: {
          Authorization: `Bearer ${token || ''}`,
        },
      });
      const legacyData = await legacyRes.json().catch(() => ({}));
      if (!legacyRes.ok) {
        if (handleUnauthorizedStatus(legacyRes.status)) {
          throw new Error('Sessão expirada. Faça login novamente.');
        }
        throw new Error('Backend sem rota /user/api-keys/status. Atualize a API.');
      }

      const hasGoogle = !!legacyData?.hasGoogleApiKey;
      setHasApiKey(hasGoogle);
      setHasTogetherApiKey(false);
      setHasOpenAIApiKey(false);
      updateUser({
        hasGoogleApiKey: hasGoogle,
        hasTogetherApiKey: false,
        hasOpenAIApiKey: false,
        openaiModel: 'gpt-4o-mini',
      });

      return {
        hasGoogleApiKey: hasGoogle,
        hasTogetherApiKey: false,
        hasOpenAIApiKey: false,
        maskedGoogleApiKey:
          typeof legacyData?.maskedApiKey === 'string' ? legacyData.maskedApiKey : null,
        maskedTogetherApiKey: null,
        maskedOpenAIApiKey: null,
        openaiModel: 'gpt-4o-mini',
      };
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (handleUnauthorizedStatus(res.status)) {
        throw new Error('Sessão expirada. Faça login novamente.');
      }
      const msg = (data && (data.error || data.message)) || 'Falha ao carregar status das chaves.';
      throw new Error(msg);
    }

    const hasGoogle = !!(
      data?.providers?.google?.configured ??
      data?.google?.configured ??
      data?.hasGoogleApiKey
    );
    const hasTogether = !!(
      data?.providers?.together?.configured ??
      data?.together?.configured ??
      data?.hasTogetherApiKey
    );
    const hasOpenAI = !!(
      data?.providers?.openai?.configured ??
      data?.openai?.configured ??
      data?.hasOpenAIApiKey
    );
    const maskedGoogle =
      typeof data?.providers?.google?.maskedKey === 'string'
        ? data.providers.google.maskedKey
        : typeof data?.google?.maskedKey === 'string'
          ? data.google.maskedKey
          : typeof data?.maskedGoogleApiKey === 'string'
            ? data.maskedGoogleApiKey
            : null;
    const maskedTogether =
      typeof data?.providers?.together?.maskedKey === 'string'
        ? data.providers.together.maskedKey
        : typeof data?.together?.maskedKey === 'string'
          ? data.together.maskedKey
          : typeof data?.maskedTogetherApiKey === 'string'
            ? data.maskedTogetherApiKey
            : null;
    const maskedOpenAI =
      typeof data?.providers?.openai?.maskedKey === 'string'
        ? data.providers.openai.maskedKey
        : typeof data?.openai?.maskedKey === 'string'
          ? data.openai.maskedKey
          : typeof data?.maskedOpenAIApiKey === 'string'
            ? data.maskedOpenAIApiKey
            : null;
    const openaiModel =
      typeof data?.providers?.openai?.model === 'string'
        ? data.providers.openai.model
        : typeof data?.openai?.model === 'string'
          ? data.openai.model
          : typeof data?.openaiModel === 'string'
            ? data.openaiModel
            : 'gpt-4o-mini';

    setHasApiKey(hasGoogle);
    setHasTogetherApiKey(hasTogether);
    setHasOpenAIApiKey(hasOpenAI);
    updateUser({
      hasGoogleApiKey: hasGoogle,
      hasTogetherApiKey: hasTogether,
      hasOpenAIApiKey: hasOpenAI,
      openaiModel,
    });

    return {
      hasGoogleApiKey: hasGoogle,
      hasTogetherApiKey: hasTogether,
      hasOpenAIApiKey: hasOpenAI,
      maskedGoogleApiKey: maskedGoogle,
      maskedTogetherApiKey: maskedTogether,
      maskedOpenAIApiKey: maskedOpenAI,
      openaiModel,
    };
  };

  const saveKey = async (key: string) => {
    const token = localStorage.getItem('token');
    const body = JSON.stringify({ apiKey: key });
    let res = await fetch(`${API_BASE}/user/api-keys/google`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token || ''}`,
      },
      body,
    });

    if (res.status === 404) {
      res = await fetch(`${API_BASE}/user/api-key`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token || ''}`,
        },
        body,
      });
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (handleUnauthorizedStatus(res.status)) {
        throw new Error('Sessão expirada. Faça login novamente.');
      }
      const msg = (data && (data.error || data.message)) || 'Falha ao salvar API Key';
      throw new Error(msg);
    }

    setHasApiKey(true);
    updateUser({ hasGoogleApiKey: true });
    void loadApiKeysStatus().catch(() => {});
    toast({ kind: 'success', message: 'API Key salva com sucesso.' });
  };

  const removeKey = async () => {
    const confirmed = await confirm({
      title: 'Excluir API Key?',
      description: 'Essa ação remove a chave salva no servidor e interrompe novas gerações.',
      confirmLabel: 'Excluir',
      cancelLabel: 'Cancelar',
      danger: true,
    });

    if (!confirmed) return false;

    const token = localStorage.getItem('token');
    const res = await fetch(`${API_BASE}/user/api-key`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${token || ''}`,
      },
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (handleUnauthorizedStatus(res.status)) {
        throw new Error('Sessão expirada. Faça login novamente.');
      }
      const msg = (data && (data.error || data.message)) || 'Falha ao excluir API Key';
      throw new Error(msg);
    }

    setHasApiKey(false);
    updateUser({ hasGoogleApiKey: false });
    void loadApiKeysStatus().catch(() => {});
    toast({ kind: 'success', message: 'API Key removida com sucesso.' });
    return true;
  };

  const saveTogetherKey = async (key: string) => {
    const token = localStorage.getItem('token');
    const res = await fetch(`${API_BASE}/user/api-keys/together`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token || ''}`,
      },
      body: JSON.stringify({ apiKey: key }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (handleUnauthorizedStatus(res.status)) {
        throw new Error('Sessão expirada. Faça login novamente.');
      }
      const msg = (data && (data.error || data.message)) || 'Falha ao salvar Together API Key';
      throw new Error(msg);
    }

    setHasTogetherApiKey(true);
    updateUser({ hasTogetherApiKey: true });
    void loadApiKeysStatus().catch(() => {});
    toast({ kind: 'success', message: 'Together API Key salva com sucesso.' });
  };

  const removeTogetherKey = async () => {
    const confirmed = await confirm({
      title: 'Excluir Together API Key?',
      description: 'Essa ação remove a chave Together salva no servidor.',
      confirmLabel: 'Excluir',
      cancelLabel: 'Cancelar',
      danger: true,
    });

    if (!confirmed) return false;

    const token = localStorage.getItem('token');
    const res = await fetch(`${API_BASE}/user/api-keys/together`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${token || ''}`,
      },
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (handleUnauthorizedStatus(res.status)) {
        throw new Error('Sessão expirada. Faça login novamente.');
      }
      const msg = (data && (data.error || data.message)) || 'Falha ao excluir Together API Key';
      throw new Error(msg);
    }

    setHasTogetherApiKey(false);
    updateUser({ hasTogetherApiKey: false });
    void loadApiKeysStatus().catch(() => {});
    toast({ kind: 'success', message: 'Together API Key removida com sucesso.' });
    return true;
  };

  const saveOpenAIKey = async (apiKey: string, model?: string) => {
    const token = localStorage.getItem('token');
    const res = await fetch(`${API_BASE}/user/api-keys/openai`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token || ''}`,
      },
      body: JSON.stringify({ apiKey, model }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (handleUnauthorizedStatus(res.status)) {
        throw new Error('Sessão expirada. Faça login novamente.');
      }
      if (res.status === 404) {
        throw new Error('Backend sem rota /user/api-keys/openai. Atualize a API.');
      }
      const msg = (data && (data.error || data.message)) || 'Falha ao salvar OpenAI API Key';
      throw new Error(msg);
    }

    setHasOpenAIApiKey(true);
    updateUser({
      hasOpenAIApiKey: true,
      openaiModel: typeof data?.openaiModel === 'string' ? data.openaiModel : model || 'gpt-4o-mini',
    });
    void loadApiKeysStatus().catch(() => {});
    toast({ kind: 'success', message: 'OpenAI API Key salva com sucesso.' });
  };

  const removeOpenAIKey = async () => {
    const confirmed = await confirm({
      title: 'Excluir OpenAI API Key?',
      description: 'Essa ação remove a chave OpenAI salva no servidor.',
      confirmLabel: 'Excluir',
      cancelLabel: 'Cancelar',
      danger: true,
    });

    if (!confirmed) return false;

    const token = localStorage.getItem('token');
    const res = await fetch(`${API_BASE}/user/api-keys/openai`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${token || ''}`,
      },
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (handleUnauthorizedStatus(res.status)) {
        throw new Error('Sessão expirada. Faça login novamente.');
      }
      if (res.status === 404) {
        throw new Error('Backend sem rota /user/api-keys/openai. Atualize a API.');
      }
      const msg = (data && (data.error || data.message)) || 'Falha ao excluir OpenAI API Key';
      throw new Error(msg);
    }

    setHasOpenAIApiKey(false);
    updateUser({ hasOpenAIApiKey: false });
    void loadApiKeysStatus().catch(() => {});
    toast({ kind: 'success', message: 'OpenAI API Key removida com sucesso.' });
    return true;
  };

  const saveProfile = async (payload: {
    firstName: string;
    lastName: string;
    instagram: string;
    avatarUrl: string | null;
  }) => {
    const token = localStorage.getItem('token');
    const res = await fetch(`${API_BASE}/user/profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token || ''}`,
      },
      body: JSON.stringify(payload),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (handleUnauthorizedStatus(res.status)) {
        throw new Error('Sessão expirada. Faça login novamente.');
      }
      const msg = (data && (data.error || data.message)) || 'Falha ao salvar perfil';
      throw new Error(msg);
    }

    const updatedUser = data?.user || {};
    updateUser({
      firstName: updatedUser.firstName ?? null,
      lastName: updatedUser.lastName ?? null,
      instagram: updatedUser.instagram ?? null,
      avatarUrl: updatedUser.avatarUrl ?? null,
      name: updatedUser.name,
    });
    toast({ kind: 'success', message: 'Perfil atualizado com sucesso.' });
  };

  const changePassword = async (payload: { currentPassword: string; newPassword: string }) => {
    const token = localStorage.getItem('token');
    const res = await fetch(`${API_BASE}/user/change-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token || ''}`,
      },
      body: JSON.stringify(payload),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (handleUnauthorizedStatus(res.status)) {
        throw new Error('Sessão expirada. Faça login novamente.');
      }
      const msg = (data && (data.error || data.message)) || 'Falha ao alterar senha';
      throw new Error(msg);
    }

    toast({ kind: 'success', message: 'Senha alterada com sucesso.' });
  };

  const handleQuickToolClick = (tool: SidebarTool) => {
    if (tool.status === 'coming_soon') {
      toast({
        kind: 'info',
        message: `${tool.label}: recurso em breve.`,
      });
      return;
    }

    toast({
      kind: 'info',
      message: `${tool.label}: integração em preparação.`,
    });
  };

  const projectGalleryModal = isProjectGalleryOpen ? (
    <div
      className="fixed inset-0 z-[130] bg-black/70 backdrop-blur-sm flex items-center justify-center px-4"
      onMouseDown={(event) => {
        if (event.target !== event.currentTarget) return;
        closeProjectGallery();
      }}
    >
      <div className="w-full max-w-7xl max-h-[88vh] rounded-2xl border border-gray-700 bg-gray-900 shadow-2xl overflow-hidden flex flex-col">
        <div className="px-5 py-4 border-b border-gray-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="text-lg font-semibold text-white">Galeria de Projetos</h3>
            <p className="text-xs text-gray-400 mt-1">
              Carregue, renomeie ou exclua projetos pela visualização em miniaturas.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                closeProjectGallery();
                setNewProjectTitle('');
                setIsCreateModalOpen(true);
              }}
              disabled={isCreatingProject}
              className="px-3 py-2 text-xs font-bold rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-40"
            >
              + Novo Projeto
            </button>
            <button
              type="button"
              onClick={closeProjectGallery}
              className="h-9 w-9 inline-flex items-center justify-center rounded-lg border border-gray-700 bg-gray-800 text-gray-200 hover:text-white"
              title="Fechar galeria"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="px-5 py-3 border-b border-gray-800/80 bg-gray-950/30 flex flex-col lg:flex-row lg:items-center gap-2.5">
          <input
            ref={projectsSearchInputRef}
            type="search"
            name="project_filter_query"
            autoComplete="new-password"
            autoCorrect="off"
            autoCapitalize="none"
            data-lpignore="true"
            data-1p-ignore="true"
            spellCheck={false}
            readOnly={!isGallerySearchUnlocked}
            value={searchTerm}
            onChange={(event) => setSearchTerm(event.target.value)}
            onFocus={(event) => {
              setIsGallerySearchUnlocked(true);
              const userEmail = (user?.email || '').trim().toLowerCase();
              if (!userEmail) return;
              if (event.currentTarget.value.trim().toLowerCase() !== userEmail) return;
              setSearchTerm('');
            }}
            onPointerDown={() => {
              setIsGallerySearchUnlocked(true);
            }}
            placeholder="Buscar por nome, status ou ID do projeto..."
            className="w-full lg:flex-[1.8] bg-gray-950 border border-gray-700 rounded-lg px-3 py-2 text-xs text-white"
          />

          <select
            value={statusFilter}
            onChange={(event) => {
              setStatusFilter(event.target.value as typeof statusFilter);
            }}
            className="w-full lg:w-44 bg-gray-950 border border-gray-700 rounded-lg px-3 py-2 text-xs text-white"
          >
            <option value="ALL">Todos status</option>
            <option value="DRAFT">Rascunho</option>
            <option value="PROCESSING">Processando</option>
            <option value="COMPLETED">Concluído</option>
            <option value="FAILED">Falhou</option>
          </select>

          <select
            value={sortMode}
            onChange={(event) => {
              setSortMode(event.target.value as typeof sortMode);
            }}
            className="w-full lg:w-52 bg-gray-950 border border-gray-700 rounded-lg px-3 py-2 text-xs text-white"
          >
            <option value="updated_desc">Mais recentes</option>
            <option value="updated_asc">Menos recentes</option>
            <option value="title_asc">Nome (A-Z)</option>
            <option value="title_desc">Nome (Z-A)</option>
            <option value="created_desc">Criados recentemente</option>
          </select>
        </div>

        <div
          className="p-4 overflow-y-auto flex-1"
          onClick={() => {
            closeMenus();
          }}
        >
          {projects.length === 0 ? (
            <div className="h-full min-h-[260px] rounded-xl border border-dashed border-gray-700 bg-gray-950/60 flex flex-col items-center justify-center text-center px-5">
              <p className="text-sm font-semibold text-white">Nenhum projeto encontrado</p>
              <p className="mt-1 text-xs text-gray-400">
                Crie um novo projeto para habilitar a galeria.
              </p>
              <button
                type="button"
                onClick={() => {
                  closeProjectGallery();
                  setNewProjectTitle('');
                  setIsCreateModalOpen(true);
                }}
                className="mt-4 px-4 py-2 text-xs font-bold rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white"
              >
                + Novo Projeto
              </button>
            </div>
          ) : filteredProjects.length === 0 ? (
            <div className="h-full min-h-[260px] rounded-xl border border-dashed border-gray-700 bg-gray-950/60 flex flex-col items-center justify-center text-center px-5">
              <p className="text-sm font-semibold text-white">Nenhum resultado para os filtros atuais</p>
              <p className="mt-1 text-xs text-gray-400">
                Ajuste busca, status ou ordenação para localizar os projetos.
              </p>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="mt-4 px-4 py-2 text-xs font-bold rounded-lg bg-gray-700 hover:bg-gray-600 text-white"
                >
                  Limpar filtros
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <p className="text-[11px] text-gray-400">
                  Mostrando {pageVisibleStart}-{pageVisibleEnd} de {filteredProjects.length} projetos
                </p>
                <p className="text-[11px] text-gray-500">
                  Página {currentPage} de {totalPages}
                </p>
              </div>

              <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2 rounded-lg border border-gray-800 bg-gray-950/40 px-3 py-2">
                <p className="text-[11px] text-gray-300">
                  Selecionados: <span className="font-semibold text-white">{selectionCount}</span>
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={toggleSelectVisibleProjects}
                    disabled={pageProjects.length === 0}
                    className="px-2.5 py-1.5 text-[11px] font-semibold rounded-md border border-gray-700 bg-gray-800 hover:bg-gray-700 disabled:opacity-40"
                  >
                    {allVisibleSelected ? 'Desmarcar página' : 'Selecionar página'}
                  </button>
                  <button
                    type="button"
                    onClick={clearSelection}
                    disabled={!hasSelection}
                    className="px-2.5 py-1.5 text-[11px] font-semibold rounded-md border border-gray-700 bg-gray-800 hover:bg-gray-700 disabled:opacity-40"
                  >
                    Limpar seleção
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteSelectedProjectsFromGallery()}
                    disabled={!hasSelection || isDeletingProject}
                    className="px-2.5 py-1.5 text-[11px] font-semibold rounded-md border border-red-600/60 bg-red-900/30 text-red-200 hover:bg-red-900/50 disabled:opacity-40"
                  >
                    {isDeletingProject ? 'Excluindo...' : `Excluir selecionados (${selectionCount})`}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">
                {pageProjects.map((project) => {
                  const title = getProjectTitleLabel(project.id, project.title);
                  const preview = previewById[project.id];
                  const sceneCount = preview?.sceneCount ?? 0;
                  const thumbnailUrl = preview?.thumbnailUrl || '';
                  const statusLabel = getProjectStatusLabel(project.status);
                  const updatedAtLabel = formatProjectUpdatedAtLabel(project.updatedAt);
                  const isSelected = selectedIds.has(project.id);
                  const isCurrentProject = project.id === currentProjectId;
                  const isMenuOpen = menuProjectId === project.id;
                  const isProjectBusy = activeProjectActionId === project.id;
                  const isPreviewLoading = !!previewLoadingById[project.id];
                  const isRenaming = renameProjectId === project.id;

                  return (
                    <article
                      key={project.id}
                      className={`rounded-xl border ${
                        isCurrentProject
                          ? 'border-indigo-400/70'
                          : isSelected
                            ? 'border-emerald-400/70'
                            : 'border-gray-700'
                      } bg-gray-950/80 overflow-visible`}
                      onClick={(event) => event.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() => handleLoadProjectFromGallery(project.id)}
                        disabled={isProjectBusy || isDeletingProject}
                        className="w-full text-left disabled:opacity-50"
                      >
                        <div className="aspect-video rounded-t-xl overflow-hidden bg-gray-950 border-b border-gray-700 relative">
                          {thumbnailUrl ? (
                            <img
                              src={thumbnailUrl}
                              alt={title}
                              className="w-full h-full object-cover"
                              loading="lazy"
                            />
                          ) : (
                            <div className="w-full h-full bg-gradient-to-br from-gray-900 to-gray-800 flex items-center justify-center text-[11px] text-gray-400">
                              {isPreviewLoading ? 'Carregando miniatura...' : 'Sem miniatura'}
                            </div>
                          )}
                          <span className="absolute top-2 left-2 px-2 py-0.5 rounded-md text-[10px] font-bold bg-black/70 border border-white/20">
                            {statusLabel}
                          </span>
                          <button
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation();
                              toggleProjectSelection(project.id);
                            }}
                            className={`absolute top-2 right-2 h-6 w-6 inline-flex items-center justify-center rounded-md border ${
                              isSelected
                                ? 'border-emerald-400 bg-emerald-500/80 text-white'
                                : 'border-white/30 bg-black/50 text-gray-200'
                            }`}
                            title={isSelected ? 'Remover da seleção' : 'Adicionar à seleção'}
                          >
                            {isSelected ? <Check className="w-3.5 h-3.5" /> : null}
                          </button>
                          {isProjectBusy && (
                            <span className="absolute inset-0 bg-black/35 flex items-center justify-center text-[11px] font-semibold">
                              <Loader2 className="w-4 h-4 animate-spin text-white" />
                            </span>
                          )}
                        </div>
                      </button>

                      <div className="p-2.5">
                        <div className="flex items-start gap-2">
                          <div className="min-w-0 flex-1">
                            {isRenaming ? (
                              <div className="space-y-2">
                                <input
                                  type="text"
                                  value={renameProjectInput}
                                  onChange={(event) => setRenameProjectInput(event.target.value)}
                                  onKeyDown={(event) => {
                                    if (event.key === 'Enter') {
                                      event.preventDefault();
                                      void handleSaveRenameProject();
                                    }
                                    if (event.key === 'Escape') {
                                      setRenameProjectId(null);
                                      setRenameProjectInput('');
                                    }
                                  }}
                                  className="w-full bg-gray-900 border border-gray-700 rounded-md px-2 py-1 text-xs text-white"
                                  autoFocus
                                />
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => void handleSaveRenameProject()}
                                    disabled={isRenamingProject || isDeletingProject}
                                    className="h-7 w-7 inline-flex items-center justify-center rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40"
                                    title="Salvar nome"
                                  >
                                    <Check className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setRenameProjectId(null);
                                      setRenameProjectInput('');
                                    }}
                                    disabled={isRenamingProject}
                                    className="h-7 w-7 inline-flex items-center justify-center rounded-md bg-gray-700 hover:bg-gray-600 disabled:opacity-40"
                                    title="Cancelar"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <>
                                <p className="text-sm font-semibold text-white truncate">{title}</p>
                                <p className="text-[11px] text-gray-400">
                                  {sceneCount} {sceneCount === 1 ? 'cena' : 'cenas'}
                                </p>
                                {updatedAtLabel && (
                                  <p className="text-[10px] text-gray-500 mt-0.5 truncate">{updatedAtLabel}</p>
                                )}
                              </>
                            )}
                          </div>

                          <div className="relative">
                            <button
                              type="button"
                              onClick={(event) => openProjectActionsMenu(event, project.id)}
                              disabled={isProjectBusy || isDeletingProject || isRenaming}
                              className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-gray-700 bg-gray-800 text-gray-200 hover:text-white disabled:opacity-40"
                              title="Ações"
                            >
                              <MoreHorizontal className="w-3.5 h-3.5" />
                            </button>

                            {isMenuOpen && (
                              <div
                                className={`absolute right-0 ${
                                  menuPlacement === 'up' ? 'bottom-8' : 'top-8'
                                } w-40 rounded-lg border border-gray-700 bg-gray-900 shadow-2xl overflow-hidden z-50 hidden sm:block`}
                              >
                                <button
                                  type="button"
                                  onClick={() => handleLoadProjectFromGallery(project.id)}
                                  className="w-full px-3 py-2 text-left text-xs text-gray-200 hover:bg-gray-800 inline-flex items-center gap-2"
                                >
                                  <FolderOpen className="w-3.5 h-3.5" />
                                  Carregar
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleStartRenameProjectFromGallery(project)}
                                  className="w-full px-3 py-2 text-left text-xs text-gray-200 hover:bg-gray-800 inline-flex items-center gap-2"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                  Renomear
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteProjectFromGallery(project.id)}
                                  className="w-full px-3 py-2 text-left text-xs text-red-300 hover:bg-red-900/35 inline-flex items-center gap-2"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  Excluir
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>

              {totalPages > 1 && (
                <div className="pt-1 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <p className="text-[11px] text-gray-500">Itens por página: {PROJECTS_PAGE_SIZE}</p>
                  <div className="inline-flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setPage((prev) => Math.max(1, prev - 1))}
                      disabled={currentPage <= 1}
                      className="px-3 py-1.5 text-xs font-semibold rounded-md border border-gray-700 bg-gray-800 hover:bg-gray-700 disabled:opacity-40"
                    >
                      Anterior
                    </button>
                    <span className="text-xs text-gray-300 min-w-[96px] text-center">
                      {currentPage}/{totalPages}
                    </span>
                    <button
                      type="button"
                      onClick={() => setPage((prev) => Math.min(totalPages, prev + 1))}
                      disabled={currentPage >= totalPages}
                      className="px-3 py-1.5 text-xs font-semibold rounded-md border border-gray-700 bg-gray-800 hover:bg-gray-700 disabled:opacity-40"
                    >
                      Próxima
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {mobileProjectActionProject && (
          <div
            className="fixed inset-0 z-[140] sm:hidden"
            onMouseDown={(event) => {
              if (event.target !== event.currentTarget) return;
              setMobileActionProjectId(null);
            }}
          >
            <div className="absolute inset-0 bg-black/65" />
            <div
              className="absolute bottom-0 left-0 right-0 rounded-t-2xl border-t border-gray-700 bg-gray-900 px-4 py-3 space-y-2 shadow-2xl"
              onMouseDown={(event) => event.stopPropagation()}
            >
              <p className="text-xs text-gray-400">Ações do projeto</p>
              <p className="text-sm font-semibold text-white truncate">
                {getProjectTitleLabel(mobileProjectActionProject.id, mobileProjectActionProject.title)}
              </p>

              <button
                type="button"
                onClick={() => handleLoadProjectFromGallery(mobileProjectActionProject.id)}
                className="w-full px-3 py-2.5 text-left text-sm text-gray-100 rounded-lg border border-gray-700 bg-gray-800 hover:bg-gray-700 inline-flex items-center gap-2"
              >
                <FolderOpen className="w-4 h-4" />
                Carregar
              </button>
              <button
                type="button"
                onClick={() => handleStartRenameProjectFromGallery(mobileProjectActionProject)}
                className="w-full px-3 py-2.5 text-left text-sm text-gray-100 rounded-lg border border-gray-700 bg-gray-800 hover:bg-gray-700 inline-flex items-center gap-2"
              >
                <Pencil className="w-4 h-4" />
                Renomear
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteProjectFromGallery(mobileProjectActionProject.id)}
                className="w-full px-3 py-2.5 text-left text-sm text-red-200 rounded-lg border border-red-700/60 bg-red-900/30 hover:bg-red-900/50 inline-flex items-center gap-2"
              >
                <Trash2 className="w-4 h-4" />
                Excluir
              </button>
              <button
                type="button"
                onClick={() => setMobileActionProjectId(null)}
                className="w-full px-3 py-2.5 text-sm text-gray-200 rounded-lg border border-gray-700 bg-gray-800 hover:bg-gray-700"
              >
                Cancelar
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  ) : null;

  return (
    <div className="min-h-screen bg-[#050b14] text-white">
      <div
        className={`mx-auto w-full max-w-[1700px] px-3 py-3 lg:px-4 lg:py-4 flex gap-3 ${
          isAccountOpen ? 'pointer-events-none select-none' : ''
        }`}
        aria-hidden={isAccountOpen || undefined}
      >
        <SidebarNavigation
          displayName={displayName}
          email={user?.email}
          planLabel={planLabel}
          daysRemaining={daysRemaining}
          tools={SORTED_QUICK_TOOLS}
          onGoHome={() => navigate('/app')}
          onOpenProjects={openProjectGallery}
          onOpenAccount={() => openAccount('profile')}
          onLogout={() => {
            logout();
            navigate('/login');
          }}
          onToolClick={handleQuickToolClick}
        />

        <main className="min-w-0 flex-1 space-y-4">
          <section className="rounded-2xl border border-cyan-400/30 bg-gradient-to-r from-cyan-300 via-cyan-400 to-sky-500 text-[#022030] shadow-[0_18px_55px_rgba(10,190,235,0.2)]">
            <button
              type="button"
              onClick={() => {
                setNewProjectTitle('');
                setIsCreateModalOpen(true);
              }}
              className="w-full px-6 py-6 md:py-8 inline-flex items-center justify-center gap-3"
            >
              <span className="h-8 w-8 rounded-md bg-black/70 text-cyan-200 inline-flex items-center justify-center">
                <Plus className="w-4 h-4" />
              </span>
              <span className="text-xl font-black">Criar projeto</span>
            </button>
          </section>

          <section className="rounded-2xl border border-white/10 bg-[#081221]/80 p-4">
            <p className="text-lg font-bold text-white">Mais ferramentas</p>
            <div className="mt-3 grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2.5">
              {SORTED_QUICK_TOOLS.map((tool) => (
                <button
                  key={tool.id}
                  type="button"
                  onClick={() => handleQuickToolClick(tool)}
                  aria-disabled={tool.status === 'coming_soon'}
                  className={`relative rounded-xl border px-3 py-3 text-left transition-colors ${
                    tool.status === 'coming_soon'
                      ? 'border-cyan-400/20 bg-white/[0.02] text-gray-300/90 cursor-not-allowed'
                      : 'border-white/10 bg-white/[0.03] hover:bg-white/[0.07]'
                  }`}
                >
                  {tool.status === 'coming_soon' && (
                    <span className="absolute right-2 top-2 rounded-md border border-amber-400/50 bg-amber-500/10 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-amber-200">
                      Em breve
                    </span>
                  )}
                  <tool.Icon className="w-4 h-4 text-cyan-300" />
                  <p className="mt-2 pr-16 text-xs text-gray-200 leading-tight">{tool.label}</p>
                </button>
              ))}
            </div>
          </section>

          <section ref={projectsSectionRef} className="rounded-2xl border border-white/10 bg-[#07111f]">
            <div className="px-4 py-3 border-b border-white/10 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="text-xl font-bold text-white">Projetos Recentes</p>
                <p className="text-xs text-gray-400 mt-0.5">
                  {recentProjects.length === 0
                    ? 'Nenhum projeto recente encontrado'
                    : `Exibindo os ${recentProjects.length} projetos mais recentes`}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={openProjectGallery}
                  className="h-10 px-3 rounded-lg border border-indigo-500/40 bg-indigo-600/20 hover:bg-indigo-600/30 text-xs font-semibold"
                >
                  Abrir galeria completa
                </button>
                <button
                  type="button"
                  onClick={() => void loadProjects('recent')}
                  disabled={isLoadingProjects}
                  className="h-10 px-3 rounded-lg border border-gray-700 bg-gray-800 hover:bg-gray-700 disabled:opacity-50 inline-flex items-center gap-1.5"
                >
                  <RefreshCw className={`w-4 h-4 ${isLoadingProjects ? 'animate-spin' : ''}`} />
                  <span className="hidden md:inline text-xs font-semibold">Atualizar</span>
                </button>
              </div>
            </div>

            <div
              className="p-4"
              onClick={() => {
                closeMenus();
              }}
            >
              {loadError ? (
                <div className="rounded-xl border border-red-500/40 bg-red-900/20 px-4 py-3 text-sm text-red-200">
                  {loadError}
                </div>
              ) : isLoadingProjects && projects.length === 0 ? (
                <div className="h-52 rounded-xl border border-dashed border-gray-700 bg-gray-900/40 flex items-center justify-center text-sm text-gray-400">
                  Carregando projetos...
                </div>
              ) : recentProjects.length === 0 ? (
                <div className="h-52 rounded-xl border border-dashed border-gray-700 bg-gray-900/40 flex flex-col items-center justify-center text-center px-4">
                  <p className="text-sm text-gray-300">Nenhum projeto para exibir.</p>
                  <button
                    type="button"
                    onClick={() => {
                      setNewProjectTitle('');
                      setIsCreateModalOpen(true);
                    }}
                    className="mt-3 px-3 py-2 text-xs font-bold rounded-lg bg-cyan-600 hover:bg-cyan-500"
                  >
                    + Criar projeto
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-3">
                  {recentProjects.map((project) => {
                    const title = getProjectTitleLabel(project.id, project.title);
                    const preview = previewById[project.id];
                    const sceneCount = preview?.sceneCount ?? 0;
                    const thumbnailUrl = preview?.thumbnailUrl || '';
                    const statusLabel = getProjectStatusLabel(project.status);
                    const updatedAtLabel = formatProjectUpdatedAtLabel(project.updatedAt);
                    const isMenuOpen = menuProjectId === project.id;
                    const isProjectBusy = activeProjectActionId === project.id;

                    return (
                      <article
                        key={project.id}
                        className="rounded-xl border border-gray-700 bg-gray-900/70 overflow-visible"
                        onClick={(event) => event.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => handleOpenProject(project.id)}
                          disabled={!!activeProjectActionId}
                          className="w-full text-left disabled:opacity-50"
                        >
                          <div className="aspect-video rounded-t-xl overflow-hidden bg-gray-950 border-b border-gray-700 relative">
                            {thumbnailUrl ? (
                              <img src={thumbnailUrl} alt={title} className="w-full h-full object-cover" loading="lazy" />
                            ) : (
                              <div className="w-full h-full bg-gradient-to-br from-gray-900 to-gray-800 flex items-center justify-center">
                                <Clapperboard className="w-6 h-6 text-gray-500" />
                              </div>
                            )}
                            <span className="absolute top-2 left-2 px-2 py-0.5 rounded-md text-[10px] font-bold bg-black/70 border border-white/20">
                              {statusLabel}
                            </span>
                            {isProjectBusy && (
                              <span className="absolute inset-0 bg-black/35 flex items-center justify-center text-[11px] font-semibold">
                                Processando...
                              </span>
                            )}
                          </div>
                        </button>

                        <div className="p-2.5">
                          <div className="flex items-start gap-2">
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-semibold text-white truncate">{title}</p>
                              <p className="text-[11px] text-gray-400">
                                {sceneCount} {sceneCount === 1 ? 'cena' : 'cenas'}
                              </p>
                              {updatedAtLabel && (
                                <p className="text-[10px] text-gray-500 mt-0.5 truncate">{updatedAtLabel}</p>
                              )}
                            </div>

                            <div className="relative">
                              <button
                                type="button"
                                onClick={() =>
                                  setMenuProjectId((prev) => (prev === project.id ? null : project.id))
                                }
                                disabled={!!activeProjectActionId}
                                className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-gray-700 bg-gray-800 text-gray-200 hover:text-white disabled:opacity-40"
                                title="Ações"
                              >
                                <MoreHorizontal className="w-3.5 h-3.5" />
                              </button>

                              {isMenuOpen && (
                                <div className="absolute right-0 top-8 w-40 rounded-lg border border-gray-700 bg-gray-900 shadow-2xl overflow-hidden z-50">
                                  <button
                                    type="button"
                                    onClick={() => handleOpenProject(project.id)}
                                    className="w-full px-3 py-2 text-left text-xs text-gray-200 hover:bg-gray-800 inline-flex items-center gap-2"
                                  >
                                    <FolderOpen className="w-3.5 h-3.5" />
                                    Carregar
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleStartRenameProject(project)}
                                    className="w-full px-3 py-2 text-left text-xs text-gray-200 hover:bg-gray-800 inline-flex items-center gap-2"
                                  >
                                    <Pencil className="w-3.5 h-3.5" />
                                    Renomear
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteProject(project)}
                                    className="w-full px-3 py-2 text-left text-xs text-red-300 hover:bg-red-900/35 inline-flex items-center gap-2"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                    Excluir
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </main>
      </div>
      {projectGalleryModal}

      {isCreateModalOpen && (
        <div className="fixed inset-0 z-[120] bg-black/70 backdrop-blur-sm p-4 flex items-center justify-center">
          <div className="w-full max-w-md rounded-2xl border border-gray-700 bg-gray-900 p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-semibold text-white">Novo Projeto</h3>
                <p className="text-xs text-gray-400 mt-1">Defina um nome para continuar na configuração.</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (isCreatingProject) return;
                  setIsCreateModalOpen(false);
                  setNewProjectTitle('');
                }}
                className="h-8 w-8 inline-flex items-center justify-center rounded-md border border-gray-700 bg-gray-800 text-gray-200 hover:text-white"
                title="Fechar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="mt-4">
              <label className="block text-[11px] uppercase tracking-wider text-gray-400 mb-1 font-semibold">
                Nome do projeto
              </label>
              <input
                type="text"
                value={newProjectTitle}
                onChange={(event) => setNewProjectTitle(event.target.value)}
                placeholder="Ex: Projeto Campanha Maio"
                className="w-full bg-gray-950 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white"
                autoFocus
                disabled={isCreatingProject}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void handleCreateProject();
                  }
                }}
              />
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  if (isCreatingProject) return;
                  setIsCreateModalOpen(false);
                  setNewProjectTitle('');
                }}
                disabled={isCreatingProject}
                className="px-4 py-2 text-xs font-bold rounded-lg bg-gray-700 hover:bg-gray-600 disabled:opacity-40"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void handleCreateProject()}
                disabled={isCreatingProject || !newProjectTitle.trim()}
                className="px-4 py-2 text-xs font-bold rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white disabled:opacity-40"
              >
                {isCreatingProject ? 'Criando...' : 'Criar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {renameProject && (
        <div className="fixed inset-0 z-[120] bg-black/70 backdrop-blur-sm p-4 flex items-center justify-center">
          <div className="w-full max-w-md rounded-2xl border border-gray-700 bg-gray-900 p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-semibold text-white">Renomear Projeto</h3>
                <p className="text-xs text-gray-400 mt-1">Atualize o nome exibido na sua grade de projetos.</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (isRenamingProject) return;
                  setRenameProjectId(null);
                  setRenameProjectInput('');
                }}
                className="h-8 w-8 inline-flex items-center justify-center rounded-md border border-gray-700 bg-gray-800 text-gray-200 hover:text-white"
                title="Fechar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="mt-4">
              <label className="block text-[11px] uppercase tracking-wider text-gray-400 mb-1 font-semibold">
                Nome do projeto
              </label>
              <input
                type="text"
                value={renameProjectInput}
                onChange={(event) => setRenameProjectInput(event.target.value)}
                placeholder={getProjectTitleLabel(renameProject.id, renameProject.title)}
                className="w-full bg-gray-950 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white"
                autoFocus
                disabled={isRenamingProject}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void handleSaveRenameProject();
                  }
                }}
              />
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  if (isRenamingProject) return;
                  setRenameProjectId(null);
                  setRenameProjectInput('');
                }}
                disabled={isRenamingProject}
                className="px-4 py-2 text-xs font-bold rounded-lg bg-gray-700 hover:bg-gray-600 disabled:opacity-40"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void handleSaveRenameProject()}
                disabled={isRenamingProject}
                className="px-4 py-2 text-xs font-bold rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white disabled:opacity-40"
              >
                {isRenamingProject ? 'Salvando...' : 'Salvar'}
              </button>
            </div>
          </div>
        </div>
      )}

      <AccountModal
        isOpen={isAccountOpen}
        initialTab={accountInitialTab}
        profile={{
          email: user?.email || '',
          firstName: user?.firstName || '',
          lastName: user?.lastName || '',
          instagram: user?.instagram || '',
          avatarUrl: user?.avatarUrl || null,
        }}
        onClose={() => {
          setIsAccountOpen(false);
          void refreshUserState();
        }}
        canClose={true}
        onSaveProfile={saveProfile}
        onChangePassword={changePassword}
        onSaveKey={saveKey}
        onDeleteKey={removeKey}
        onLoadApiKeysStatus={loadApiKeysStatus}
        onSaveTogetherKey={saveTogetherKey}
        onDeleteTogetherKey={removeTogetherKey}
        onSaveOpenAIKey={saveOpenAIKey}
        onDeleteOpenAIKey={removeOpenAIKey}
      />
    </div>
  );
}
