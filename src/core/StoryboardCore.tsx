
import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  FolderOpen,
  Home,
  LayoutGrid,
  Loader2,
  LogOut,
  MoreHorizontal,
  Pencil,
  Trash2,
  User,
  Video,
  X,
} from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { InputForm } from './components/InputForm';
import { SceneDisplay } from './components/SceneDisplay';
import type {
  Scene,
  CharacterInput,
  CharacterReference,
  AllCharactersInfo,
  ImageGenerationMode,
} from './types';
import { DEFAULT_SCENE_MOTION_EFFECT } from './motionEffect';
import { fileToBase64 } from './utils/fileUtils';
import { useAuth } from '../context/AuthContext';
import { useUI } from '../context/UIContext';
import {
  createProject,
  deleteProject,
  getProject,
  listProjects,
  type StoryboardProjectSummary,
  updateProject,
} from './services/projectService';
import { useProjectGalleryState } from './hooks/useProjectGalleryState';

const PROJECT_ID_STORAGE_KEY = 'storyboardProjectId';
const NEW_PROJECT_OPTION_VALUE = '__new_project__';
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type StoryboardPageMode = 'configurar' | 'editor';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const getProjectIdFromPathname = (pathname: string): string | null => {
  const match = pathname.match(/^\/projeto\/([^/]+)(?:\/|$)/i);
  if (!match?.[1]) return null;
  return match[1].toLowerCase() === 'novo' ? null : match[1];
};

const normalizeImageGenerationModeValue = (value: unknown): ImageGenerationMode => {
  if (value === 'economy_realistic') return 'economy_realistic';
  return value === 'economy' ? 'economy' : 'standard';
};

const isTogetherImageGenerationMode = (value: ImageGenerationMode) =>
  value === 'economy' || value === 'economy_realistic';

type ClipMotionEffect = 'none' | 'ken_burns_classic';
type VideoRenderOutputMode = 'video_only' | 'clips_only' | 'video_and_clips';
type ProjectGalleryMeta = {
  thumbnailUrl: string | null;
  sceneCount: number;
};
const PROJECT_GALLERY_PAGE_SIZE = 20;

const CLIP_MOTION_EFFECT_OPTIONS: Array<{
  value: ClipMotionEffect;
  label: string;
  description: string;
  badge?: 'BETA';
}> = [
  {
    value: 'none',
    label: 'Sem efeito',
    description: 'Imagem estática, sem movimento de câmera.',
  },
  {
    value: 'ken_burns_classic',
    label: 'Ken Burns clássico',
    description: 'Pan e zoom suave durante toda a duração da cena.',
    badge: 'BETA',
  },
];

const normalizeClipMotionEffect = (value: unknown): ClipMotionEffect =>
  value === 'ken_burns_classic' ? 'ken_burns_classic' : 'none';

const getClipMotionEffectLabel = (value: ClipMotionEffect) =>
  value === 'ken_burns_classic' ? 'Ken Burns clássico' : 'Sem efeito';

const getNextClipMotionEffect = (value: ClipMotionEffect): ClipMotionEffect =>
  value === 'ken_burns_classic' ? 'none' : 'ken_burns_classic';

const VIDEO_RENDER_OUTPUT_MODE_OPTIONS: Array<{
  value: VideoRenderOutputMode;
  label: string;
  description: string;
}> = [
  {
    value: 'video_only',
    label: 'Vídeo completo (MP4)',
    description: 'Renderiza e libera apenas o vídeo final.',
  },
  {
    value: 'clips_only',
    label: 'Clipes por cena (ZIP)',
    description: 'Gera os clipes separados por cena para download em ZIP.',
  },
  {
    value: 'video_and_clips',
    label: 'Vídeo + clipes',
    description: 'Renderiza o vídeo final e também o ZIP dos clipes.',
  },
];

type StoryboardCoreProps = {
  pageMode?: StoryboardPageMode;
  onStoryboardGenerated?: (projectId: string) => void;
  onGoHub?: () => void;
  onOpenSettings?: () => void;
  onOpenAccount?: () => void;
  hasApiKey?: boolean;
  hasTogetherApiKey?: boolean;
  canGenerateText?: boolean;
  canGenerateImagesNoRefs?: boolean;
  canGenerateImagesWithRefs?: boolean;
  isCheckingApiKey?: boolean;
};

export function StoryboardCore({
  pageMode = 'editor',
  onStoryboardGenerated,
  onGoHub,
  onOpenSettings,
  onOpenAccount,
  hasApiKey = false,
  hasTogetherApiKey = false,
  canGenerateText = false,
  canGenerateImagesNoRefs = false,
  canGenerateImagesWithRefs = false,
  isCheckingApiKey = false,
}: StoryboardCoreProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const { user, logout } = useAuth();
  const { toast, confirm } = useUI();
  const [scenes, setScenes] = useState<Scene[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isGeneratingStoryboard, setIsGeneratingStoryboard] = useState(false);
  const [jobFinishedSuccessfully, setJobFinishedSuccessfully] = useState(false);
  
  // State for ZIP generation
  const [isZipping, setIsZipping] = useState(false);
  const [zipProgress, setZipProgress] = useState(0);
  
  const [loadingMessage, setLoadingMessage] = useState('');
  const [error, setError] = useState<string | null>(null);

  // State for video generation
  const [isSrtSource, setIsSrtSource] = useState(false);
  const [isRenderingVideo, setIsRenderingVideo] = useState(false);
  const [renderProgress, setRenderProgress] = useState(0); // 0 to 100
  const [renderingMessage, setRenderingMessage] = useState('');
  const [videoResolution, setVideoResolution] = useState<'720p' | '1080p'>('720p');
  const [videoRenderOutputMode, setVideoRenderOutputMode] =
    useState<VideoRenderOutputMode>('video_only');
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [videoFilename, setVideoFilename] = useState<string | null>(null);
  const [clipsZipUrl, setClipsZipUrl] = useState<string | null>(null);
  const [clipsZipFilename, setClipsZipFilename] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);

  // State for regeneration
  const [characterReferences, setCharacterReferences] = useState<CharacterReference[]>([]);
  const [allCharactersInfo, setAllCharactersInfo] = useState<AllCharactersInfo>([]);
  const [imageStyle, setImageStyle] = useState<string>('Filme Realista');
  const [restrictionPrompt, setRestrictionPrompt] = useState<string>('');
  const [imageGenerationMode, setImageGenerationMode] = useState<ImageGenerationMode>('standard');
  
  // State for batch actions
  const [selectedScenes, setSelectedScenes] = useState<Set<number>>(new Set());
  const [isBatchRegenerating, setIsBatchRegenerating] = useState(false);
  const [isDeletingProject, setIsDeletingProject] = useState(false);
  const [projects, setProjects] = useState<StoryboardProjectSummary[]>([]);
  const [isProjectsLoading, setIsProjectsLoading] = useState(false);
  const [hasProjectsHydrated, setHasProjectsHydrated] = useState(false);
  const [currentProjectId, setCurrentProjectId] = useState<string | null>(
    localStorage.getItem(PROJECT_ID_STORAGE_KEY)
  );
  const [currentProjectTitle, setCurrentProjectTitle] = useState<string>('Projeto sem título');
  const [projectTitleInput, setProjectTitleInput] = useState<string>('');
  const [isEditingProjectTitle, setIsEditingProjectTitle] = useState(false);
  const [isSavingProjectTitle, setIsSavingProjectTitle] = useState(false);
  const [isCreateProjectModalOpen, setIsCreateProjectModalOpen] = useState(false);
  const [newProjectTitle, setNewProjectTitle] = useState('');
  const [isCreatingProject, setIsCreatingProject] = useState(false);
  const [isProjectGalleryOpen, setIsProjectGalleryOpen] = useState(false);
  const [projectRenameId, setProjectRenameId] = useState<string | null>(null);
  const [projectRenameInput, setProjectRenameInput] = useState('');
  const [projectActionProjectId, setProjectActionProjectId] = useState<string | null>(null);
  const [projectGalleryMetaById, setProjectGalleryMetaById] = useState<
    Record<string, ProjectGalleryMeta>
  >({});
  const [projectGalleryLoadingById, setProjectGalleryLoadingById] = useState<Record<string, boolean>>(
    {}
  );
  const [activeSceneNumber, setActiveSceneNumber] = useState<number | null>(null);
  const [editorTab, setEditorTab] = useState<'content' | 'motion' | 'advanced'>('content');
  const [editorPrompt, setEditorPrompt] = useState<string>('');
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
  const editorUploadInputRef = useRef<HTMLInputElement>(null);
  const sceneItemRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const userMenuRef = useRef<HTMLDivElement | null>(null);
  const projectGalleryMetaRef = useRef<Record<string, ProjectGalleryMeta>>({});
  const projectGalleryMetaLoadingRef = useRef<Set<string>>(new Set());
  const selectProjectFlightRef = useRef<{
    projectId: string;
    promise: Promise<boolean>;
  } | null>(null);
  const jobStatusRef = useRef<'idle' | 'queued' | 'running' | 'completed' | 'failed'>('idle');

  const logJobStatusChange = (
    nextStatus: 'idle' | 'queued' | 'running' | 'completed' | 'failed',
    meta: Record<string, unknown> = {}
  ) => {
    if (jobStatusRef.current === nextStatus) return;
    console.debug('[storyboard][jobStatus]', {
      from: jobStatusRef.current,
      to: nextStatus,
      ...meta,
    });
    jobStatusRef.current = nextStatus;
  };

  const isUntitledProject = (title?: string | null) => {
    if (!title) return true;
    const normalized = title.trim().toLowerCase();
    return normalized === '' || normalized === 'projeto sem título' || normalized === 'projeto sem titulo';
  };

  const getProjectTitleLabel = (projectId?: string | null, title?: string | null) => {
    if (title && !isUntitledProject(title)) return title.trim();
    const shortId = projectId ? projectId.slice(0, 8) : '';
    return shortId ? `Projeto ${shortId}` : 'Projeto sem título';
  };

  const getProjectStatusLabel = (status?: StoryboardProjectSummary['status']) => {
    switch (status) {
      case 'COMPLETED':
        return 'Concluido';
      case 'PROCESSING':
        return 'Processando';
      case 'FAILED':
        return 'Falhou';
      default:
        return 'Rascunho';
    }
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

  const resolveProjectIdForNavigation = (projectId?: string | null) =>
    projectId ||
    localStorage.getItem(PROJECT_ID_STORAGE_KEY) ||
    currentProjectId ||
    null;

  const getMissingApiKeyMessage = () =>
    'API Key do Google AI Studio não configurada. Cadastre sua chave para continuar.';

  const getMissingGenerationCapabilitiesMessage = () => {
    const missingText = !canGenerateText;
    const missingImagesNoRefs = !canGenerateImagesNoRefs;

    if (missingText && missingImagesNoRefs) {
      return 'Configure OpenAI ou Google para texto, e Together ou Google para imagens.';
    }

    if (missingText) {
      return 'Configure OpenAI ou Google para habilitar a geração textual.';
    }

    return 'Configure Together ou Google para habilitar a geração de imagens.';
  };

  const isMissingApiKeyError = (message: string) =>
    /api key/i.test(message) && /n[aã]o configurada|cadastre/i.test(message);

  const isMissingGenerationCapabilitiesError = (message: string) =>
    /configure\s+openai\s+ou\s+google\s+para\s+texto/i.test(message) ||
    /together\s+ou\s+google\s+para\s+imagens/i.test(message) ||
    /capabilities?/i.test(message);

  const handleMissingApiKey = () => {
    const message = getMissingApiKeyMessage();
    setError(message);
    toast({ kind: 'warning', message });
    onOpenSettings?.();
  };

  const handleMissingGenerationCapabilities = () => {
    const message = getMissingGenerationCapabilitiesMessage();
    setError(message);
    toast({ kind: 'warning', message });
    onOpenSettings?.();
  };

  const clearVideoPreview = () => {
    if (videoUrl?.startsWith('blob:')) {
      URL.revokeObjectURL(videoUrl);
    }
    if (clipsZipUrl?.startsWith('blob:')) {
      URL.revokeObjectURL(clipsZipUrl);
    }
    setVideoUrl(null);
    setVideoFilename(null);
    setClipsZipUrl(null);
    setClipsZipFilename(null);
  };

  const totalDurationSeconds = scenes.reduce((sum, scene) => {
    const sceneDuration = Number.isFinite(scene.durationSeconds) ? scene.durationSeconds : 0;
    return sum + sceneDuration;
  }, 0);

  const formatDurationLabel = (seconds: number) => {
    const safeSeconds = Math.max(0, Math.round(seconds));
    const hours = Math.floor(safeSeconds / 3600);
    const minutes = Math.floor((safeSeconds % 3600) / 60);
    const secs = safeSeconds % 60;

    if (hours > 0) {
      return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(
        secs
      ).padStart(2, '0')}`;
    }

    return `${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  };

  const activeScene =
    (activeSceneNumber != null
      ? scenes.find((scene) => scene.sceneNumber === activeSceneNumber)
      : null) || scenes[0] || null;
  const activeSceneMotionEffect = normalizeClipMotionEffect(activeScene?.motionEffect);
  const activeSceneImageUrl = typeof activeScene?.imageUrl === 'string' ? activeScene.imageUrl.trim() : '';
  const hasStoryboardReady = scenes.length > 0;
  const storyboardReady = hasStoryboardReady;
  const canStartStoryboardGeneration = canGenerateText && canGenerateImagesNoRefs;
  const needsApiKeys = !canStartStoryboardGeneration;
  const missingGenerationCapabilities = [
    !canGenerateText ? 'canGenerateText' : null,
    !canGenerateImagesNoRefs ? 'canGenerateImagesNoRefs' : null,
  ].filter(Boolean);
  const showGenerationBlockedBanner =
    !isCheckingApiKey && !canStartStoryboardGeneration && !isLoading && !hasStoryboardReady;
  const shouldShowApiKeysCta =
    showGenerationBlockedBanner &&
    !storyboardReady &&
    !isGeneratingStoryboard &&
    !isProjectsLoading;
  const showNoGoogleEconomyWarning =
    !isCheckingApiKey &&
    canStartStoryboardGeneration &&
    !canGenerateImagesWithRefs &&
    !storyboardReady;
  const editorMainTopPadding =
    shouldShowApiKeysCta || showNoGoogleEconomyWarning ? 'pt-40' : 'pt-24';
  const generationBlockedMessage = getMissingGenerationCapabilitiesMessage();
  const displayName =
    [user?.firstName, user?.lastName].filter(Boolean).join(' ').trim() ||
    user?.name ||
    user?.email?.split('@')[0] ||
    'Perfil';

  const {
    searchTerm: projectGallerySearch,
    setSearchTerm: setProjectGallerySearch,
    statusFilter: projectGalleryStatusFilter,
    setStatusFilter: setProjectGalleryStatusFilter,
    sortMode: projectGallerySortMode,
    setSortMode: setProjectGallerySortMode,
    clearFilters: clearProjectGalleryFilters,
    page: projectGalleryPage,
    setPage: setProjectGalleryPage,
    filteredProjects: projectGalleryFilteredProjects,
    totalPages: projectGalleryTotalPages,
    currentPage: projectGalleryCurrentPage,
    pageProjects: projectGalleryPageProjects,
    visibleStart: projectGalleryVisibleStart,
    visibleEnd: projectGalleryVisibleEnd,
    visibleProjectIds: projectGalleryVisibleIds,
    visibleProjectIdsKey: projectGalleryVisibleIdsKey,
    hasActiveFilters: projectGalleryHasActiveFilters,
    selectedIds: projectGallerySelectedIds,
    clearSelection: clearProjectGallerySelection,
    selectionCount: projectGallerySelectionCount,
    allVisibleSelected: projectGalleryAllVisibleSelected,
    hasSelection: projectGalleryHasSelection,
    toggleProjectSelection: toggleProjectSelectionInGallery,
    toggleSelectVisibleProjects: toggleSelectVisibleProjectsInGallery,
    removeProjectsFromState: removeProjectsFromGallerySelection,
    menuProjectId: projectCardMenuId,
    setMenuProjectId: setProjectCardMenuId,
    menuPlacement: projectCardMenuPlacement,
    mobileActionProjectId: mobileProjectActionId,
    setMobileActionProjectId,
    closeMenus: closeProjectGalleryMenus,
    openProjectActionsMenu,
  } = useProjectGalleryState({
    projects,
    pageSize: PROJECT_GALLERY_PAGE_SIZE,
    getProjectTitleLabel: (project) => getProjectTitleLabel(project.id, project.title),
    getProjectStatusLabel: (status) => getProjectStatusLabel(status),
  });

  const mobileProjectActionProject = mobileProjectActionId
    ? projects.find((project) => project.id === mobileProjectActionId) || null
    : null;

  const resolveThumbnailMetaFromScenes = (rawScenes: unknown): ProjectGalleryMeta => {
    const scenesArray = Array.isArray(rawScenes) ? rawScenes : [];
    const firstSceneWithImage = scenesArray.find((scene) => {
      const imageUrl = typeof (scene as { imageUrl?: unknown })?.imageUrl === 'string'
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

  const hydrateProjectGalleryMeta = async (projectIds: string[]) => {
    const uniqueProjectIds = Array.from(new Set(projectIds.filter(Boolean)));
    const idsToLoad = uniqueProjectIds.filter((projectId) => {
      const alreadyCached = Object.prototype.hasOwnProperty.call(
        projectGalleryMetaRef.current,
        projectId
      );
      const isLoading = projectGalleryMetaLoadingRef.current.has(projectId);
      return !alreadyCached && !isLoading;
    });

    if (idsToLoad.length === 0) return;

    idsToLoad.forEach((projectId) => {
      projectGalleryMetaLoadingRef.current.add(projectId);
      setProjectGalleryLoadingById((prev) => ({ ...prev, [projectId]: true }));
    });

    const batchSize = 6;
    for (let index = 0; index < idsToLoad.length; index += batchSize) {
      const batch = idsToLoad.slice(index, index + batchSize);
      await Promise.all(
        batch.map(async (projectId) => {
          try {
            const projectDetail = await getProject(projectId);
            const meta = resolveThumbnailMetaFromScenes(projectDetail?.resultJson?.scenes);
            setProjectGalleryMetaById((prev) => ({ ...prev, [projectId]: meta }));
          } catch (err) {
            setProjectGalleryMetaById((prev) => ({
              ...prev,
              [projectId]: { thumbnailUrl: null, sceneCount: 0 },
            }));
            if (import.meta.env.DEV) {
              console.debug('[projectGallery] preview load failed', {
                projectId,
                error: err instanceof Error ? err.message : String(err),
              });
            }
          } finally {
            projectGalleryMetaLoadingRef.current.delete(projectId);
            setProjectGalleryLoadingById((prev) => ({ ...prev, [projectId]: false }));
          }
        })
      );
    }
  };

  const openProjectGallery = () => {
    setIsProjectGalleryOpen(true);
    closeProjectGalleryMenus();
    setProjectRenameId(null);
    setProjectRenameInput('');
    clearProjectGallerySelection();
  };

  const closeProjectGallery = () => {
    closeProjectGalleryMenus();
    setProjectRenameId(null);
    setProjectRenameInput('');
    clearProjectGallerySelection();
    setIsProjectGalleryOpen(false);
  };

  const handleLogout = () => {
    setIsUserMenuOpen(false);
    logout();
    navigate('/login');
  };

  useEffect(() => {
    const decision = storyboardReady
      ? 'navigateToEditor'
      : !canStartStoryboardGeneration && !isLoading
      ? 'showApiKeysCta'
      : 'allowGeneration';

    console.debug('[storyboard][decision]', {
      decision,
      pageMode,
      isLoading,
      isCheckingApiKey,
      hasStoryboardReady,
      storyboardReady,
      canStartStoryboardGeneration,
      canGenerateText,
      canGenerateImagesNoRefs,
      canGenerateImagesWithRefs,
      currentProjectId,
    });
  }, [
    canGenerateImagesNoRefs,
    canGenerateImagesWithRefs,
    canGenerateText,
    canStartStoryboardGeneration,
    currentProjectId,
    hasStoryboardReady,
    storyboardReady,
    isCheckingApiKey,
    isLoading,
    pageMode,
  ]);

  useEffect(() => {
    console.debug('[storyboard][ctaState]', {
      shouldShowApiKeysCta,
      needsApiKeys,
      canStartStoryboardGeneration,
      isCheckingApiKey,
      isLoading,
      isProjectsLoading,
      isGeneratingStoryboard,
      hasStoryboardReady,
      storyboardReady,
      pageMode,
      gatingFields: {
        canGenerateText,
        canGenerateImagesNoRefs,
        canGenerateImagesWithRefs,
      },
      falseFields: missingGenerationCapabilities,
    });
  }, [
    canGenerateImagesNoRefs,
    canGenerateImagesWithRefs,
    canGenerateText,
    canStartStoryboardGeneration,
    hasStoryboardReady,
    storyboardReady,
    isCheckingApiKey,
    isLoading,
    isProjectsLoading,
    isGeneratingStoryboard,
    needsApiKeys,
    pageMode,
    shouldShowApiKeysCta,
    missingGenerationCapabilities,
  ]);

  useEffect(() => {
    if (!shouldShowApiKeysCta) {
      return;
    }

    console.debug('[storyboard][ctaRender]', {
      shouldShowApiKeysCta,
      needsApiKeys,
      missingGenerationCapabilities,
      storyboardReady,
      isProjectsLoading,
      isGeneratingStoryboard,
      jobFinishedSuccessfully,
      gatingSnapshot: {
        canGenerateText,
        canGenerateImagesNoRefs,
        canGenerateImagesWithRefs,
      },
      reason:
        'CTA renderizado porque canStartStoryboardGeneration=false e nao existe storyboard pronto.',
    });
  }, [
    canGenerateImagesNoRefs,
    canGenerateImagesWithRefs,
    canGenerateText,
    missingGenerationCapabilities,
    needsApiKeys,
    storyboardReady,
    isProjectsLoading,
    isGeneratingStoryboard,
    jobFinishedSuccessfully,
    shouldShowApiKeysCta,
  ]);

  useEffect(() => {
    if (!storyboardReady || !error) {
      return;
    }
    if (isMissingGenerationCapabilitiesError(error) || isMissingApiKeyError(error)) {
      setError(null);
    }
  }, [error, storyboardReady]);

  const refreshProjects = async () => {
    try {
      setIsProjectsLoading(true);
      const data = await listProjects();
      const routeProjectId = getProjectIdFromPathname(location.pathname);
      setProjects(data);
      if (currentProjectId) {
        const current = data.find((p) => p.id === currentProjectId);
        if (current) {
          const resolvedTitle = getProjectTitleLabel(current.id, current.title);
          setCurrentProjectTitle(resolvedTitle);
          setProjectTitleInput(resolvedTitle);
        } else {
          const shouldPreserveCurrentProject =
            !!routeProjectId && routeProjectId === currentProjectId;
          if (shouldPreserveCurrentProject) {
            console.debug('[projects][refresh] preserving current project from route', {
              routeProjectId,
              currentProjectId,
            });
          } else {
            setCurrentProjectId(null);
            setCurrentProjectTitle('Projeto sem título');
            setProjectTitleInput('');
            setIsEditingProjectTitle(false);
            localStorage.removeItem(PROJECT_ID_STORAGE_KEY);
          }
        }
      }
      return data;
    } catch (err) {
      console.error('Falha ao carregar projetos:', err);
      return [] as StoryboardProjectSummary[];
    } finally {
      setIsProjectsLoading(false);
      setHasProjectsHydrated(true);
    }
  };

  const handleSelectProject = async (
    projectId: string,
    options?: { silent?: boolean }
  ): Promise<boolean> => {
    if (!projectId) {
      setCurrentProjectId(null);
      setCurrentProjectTitle('Projeto sem título');
      setProjectTitleInput('');
      setIsEditingProjectTitle(false);
      setImageGenerationMode('standard');
      setJobFinishedSuccessfully(false);
      localStorage.removeItem(PROJECT_ID_STORAGE_KEY);
      setScenes([]);
      clearVideoPreview();
      setError(null);
      return false;
    }

    const activeFlight = selectProjectFlightRef.current;
    if (activeFlight) {
      if (activeFlight.projectId === projectId) {
        const joinedResult = await activeFlight.promise;
        return joinedResult;
      }

      try {
        await activeFlight.promise;
      } catch (waitError) {
        console.debug('[selectProject] previous selection rejected', {
          waitingForProjectId: activeFlight.projectId,
          error: waitError instanceof Error ? waitError.message : String(waitError),
        });
      }
    }

    const selectionPromise = (async (): Promise<boolean> => {
      try {
        if (!options?.silent) {
          setIsLoading(true);
        }
        const project = await getProject(projectId);

        const loadedScenesRaw = Array.isArray(project?.resultJson?.scenes)
          ? (project.resultJson.scenes as Scene[])
          : [];
        const loadedScenes = loadedScenesRaw.map((scene) => ({
          ...scene,
          motionEffect: normalizeClipMotionEffect(scene.motionEffect),
        }));

        const resolvedTitle = getProjectTitleLabel(project.id, project.title);
        setScenes(loadedScenes);
        setCurrentProjectId(project.id);
        localStorage.setItem(PROJECT_ID_STORAGE_KEY, project.id);
        setCurrentProjectTitle(resolvedTitle);
        setProjectTitleInput(resolvedTitle);
        setIsEditingProjectTitle(false);
        setError(null);

        if (project.inputJson?.imageStyle) setImageStyle(project.inputJson.imageStyle);
        if (typeof project.inputJson?.restrictionPrompt === 'string') {
          setRestrictionPrompt(project.inputJson.restrictionPrompt);
        }
        if (Array.isArray(project.inputJson?.allCharactersInfo)) {
          setAllCharactersInfo(project.inputJson.allCharactersInfo);
        }
        const requestedImageGenerationMode: ImageGenerationMode = normalizeImageGenerationModeValue(
          project.inputJson?.imageGenerationMode
        );
        setImageGenerationMode(
          isTogetherImageGenerationMode(requestedImageGenerationMode) && !hasTogetherApiKey
            ? 'standard'
            : requestedImageGenerationMode
        );
        setIsSrtSource(!!project.inputJson?.isSrt);

        const hasStoryboard = loadedScenesRaw.length > 0;
        const targetMode: StoryboardPageMode = hasStoryboard ? 'editor' : 'configurar';
        const targetPath = `/projeto/${project.id}/${targetMode}`;

        if (location.pathname !== targetPath) {
          navigate(targetPath);
        }

        return hasStoryboard;
      } catch (err: any) {
        setError(err?.message || 'Falha ao abrir projeto.');
        console.debug('[selectProject] selection failed', {
          projectId,
          error: err?.message || 'Falha ao abrir projeto.',
        });
        return false;
      } finally {
        if (!options?.silent) {
          setIsLoading(false);
        }
      }
    })();

    selectProjectFlightRef.current = {
      projectId,
      promise: selectionPromise,
    };

    try {
      return await selectionPromise;
    } finally {
      if (selectProjectFlightRef.current?.promise === selectionPromise) {
        selectProjectFlightRef.current = null;
      }
    }
  };

  const openCreateProjectModal = () => {
    setNewProjectTitle('');
    setIsCreateProjectModalOpen(true);
  };

  const closeCreateProjectModal = () => {
    if (isCreatingProject) return;
    setIsCreateProjectModalOpen(false);
    setNewProjectTitle('');
  };

  const handleCreateProjectFromEditor = async () => {
    if (isCreatingProject) return;
    const normalizedTitle = newProjectTitle.trim();
    if (!normalizedTitle) {
      toast({ kind: 'warning', message: 'Informe um nome para o novo projeto.' });
      return;
    }

    try {
      setIsCreatingProject(true);
      const createdProject = await createProject({
        title: normalizedTitle,
        inputJson: {
          imageGenerationMode: 'standard',
        },
      });
      const resolvedTitle = getProjectTitleLabel(createdProject.id, createdProject.title);
      const nextProjectId = createdProject.id;

      localStorage.setItem(PROJECT_ID_STORAGE_KEY, nextProjectId);
      setCurrentProjectId(nextProjectId);
      setCurrentProjectTitle(resolvedTitle);
      setProjectTitleInput(resolvedTitle);
      setImageGenerationMode('standard');
      setScenes([]);
      setJobFinishedSuccessfully(false);
      setError(null);
      setLoadingMessage('');
      setIsGeneratingStoryboard(false);
      setIsLoading(false);
      setIsCreateProjectModalOpen(false);
      setNewProjectTitle('');

      setProjects((prevProjects) => {
        const next = prevProjects.filter((project) => project.id !== nextProjectId);
        return [
          {
            id: createdProject.id,
            userId: createdProject.userId,
            title: createdProject.title,
            status: createdProject.status,
            motionEffect: createdProject.motionEffect,
            lastError: createdProject.lastError,
            createdAt: createdProject.createdAt,
            updatedAt: createdProject.updatedAt,
          },
          ...next,
        ];
      });

      // Navega imediatamente para evitar travar no fluxo de criação em /editor.
      navigate(`/projeto/${nextProjectId}/configurar`, { replace: true });
      void refreshProjects();
    } catch (err: any) {
      const message = err?.message || 'Falha ao criar novo projeto.';
      setError(message);
      toast({ kind: 'error', message });
    } finally {
      setIsCreatingProject(false);
    }
  };

  const handleProjectDropdownSelect = (value: string) => {
    if (value === NEW_PROJECT_OPTION_VALUE) {
      openCreateProjectModal();
      return;
    }
    void handleSelectProject(value);
  };

  const handleLoadProjectFromGallery = async (projectId: string) => {
    setProjectActionProjectId(projectId);
    closeProjectGalleryMenus();
    try {
      const opened = await handleSelectProject(projectId);
      const activeProjectId = localStorage.getItem(PROJECT_ID_STORAGE_KEY);
      if (opened || activeProjectId === projectId) {
        closeProjectGallery();
      }
    } finally {
      setProjectActionProjectId(null);
    }
  };

  const handleStartProjectRenameFromGallery = (project: StoryboardProjectSummary) => {
    closeProjectGalleryMenus();
    setProjectRenameId(project.id);
    setProjectRenameInput(getProjectTitleLabel(project.id, project.title));
  };

  const handleCancelProjectRenameFromGallery = () => {
    setProjectRenameId(null);
    setProjectRenameInput('');
  };

  const handleSaveProjectRenameFromGallery = async (projectId: string) => {
    if (isSavingProjectTitle || !projectId) return;

    const normalizedTitle = projectRenameInput.trim();
    const fallbackTitle = getProjectTitleLabel(projectId, null);
    const titleToSave = normalizedTitle || fallbackTitle;

    try {
      setIsSavingProjectTitle(true);
      setProjectActionProjectId(projectId);
      const updatedProject = await updateProject(projectId, { title: titleToSave });
      const resolvedTitle = getProjectTitleLabel(updatedProject.id, updatedProject.title);

      setProjects((prev) =>
        prev.map((project) =>
          project.id === updatedProject.id
            ? {
                ...project,
                title: updatedProject.title,
                status: updatedProject.status,
                updatedAt: updatedProject.updatedAt,
                lastError: updatedProject.lastError,
              }
            : project
        )
      );

      if (currentProjectId === updatedProject.id) {
        setCurrentProjectTitle(resolvedTitle);
        setProjectTitleInput(resolvedTitle);
      }

      setProjectRenameId(null);
      setProjectRenameInput('');
      toast({ kind: 'success', message: 'Nome do projeto atualizado.' });
    } catch (err: any) {
      const message = err?.message || 'Falha ao salvar nome do projeto.';
      setError(message);
      toast({ kind: 'error', message });
    } finally {
      setIsSavingProjectTitle(false);
      setProjectActionProjectId(null);
    }
  };

  const navigateToEditorAndLoadProject = async (
    projectIdCandidate?: string | null,
    source = 'unknown'
  ): Promise<boolean> => {
    const resolvedProjectId = resolveProjectIdForNavigation(projectIdCandidate);
    if (!resolvedProjectId) {
      console.debug('[storyboard][decision]', {
        decision: 'showApiKeysCta',
        reason: 'missingProjectIdOnPostGeneration',
        source,
      });
      return false;
    }

    localStorage.setItem(PROJECT_ID_STORAGE_KEY, resolvedProjectId);
    setCurrentProjectId(resolvedProjectId);

    let hasStoryboard = await handleSelectProject(resolvedProjectId, { silent: true });
    console.debug('[storyboard][postJobPoll]', {
      projectId: resolvedProjectId,
      source,
      attempt: 1,
      hasStoryboard,
    });

    if (!hasStoryboard) {
      const retryDelaysMs = [250, 500];
      for (let retryIndex = 0; retryIndex < retryDelaysMs.length; retryIndex++) {
        const delayMs = retryDelaysMs[retryIndex];
        await sleep(delayMs);
        hasStoryboard = await handleSelectProject(resolvedProjectId, { silent: true });
        console.debug('[storyboard][postJobRetry]', {
          projectId: resolvedProjectId,
          source,
          retry: retryIndex + 1,
          delayMs,
          hasStoryboard,
        });
        if (hasStoryboard) {
          break;
        }
      }
    }

    if (!hasStoryboard) {
      setJobFinishedSuccessfully(false);
      setIsGeneratingStoryboard(false);
      setIsLoading(false);
      setLoadingMessage('');
      setError('Sincronizando cenas... tente novamente em alguns segundos.');
      console.debug('[storyboard][decision]', {
        decision: 'showApiKeysCta',
        reason: 'projectWithoutScenesAfterCompletion',
        source,
        projectId: resolvedProjectId,
      });
      return false;
    }

    console.debug('[storyboard][decision]', {
      decision: 'navigateToEditor',
      source,
      projectId: resolvedProjectId,
    });
    setJobFinishedSuccessfully(true);
    setIsGeneratingStoryboard(false);
    setIsLoading(false);
    setLoadingMessage('');
    setError(null);

    try {
      onStoryboardGenerated?.(resolvedProjectId);
    } catch (callbackError) {
      console.error('[storyboard] Falha no callback onStoryboardGenerated:', callbackError);
    }

    const editorPath = `/projeto/${resolvedProjectId}/editor`;
    if (location.pathname !== editorPath) {
      navigate(editorPath, { replace: true });
    }
    return true;
  };

  const handleOpenCreateProjectFromEmptyState = () => {
    if (import.meta.env.DEV) {
      console.info('[emptyState] + Novo Projeto clicked');
    }
    openCreateProjectModal();
  };

  useEffect(() => {
    let cancelled = false;

    const bootstrapProjects = async () => {
      const routeProjectId = getProjectIdFromPathname(location.pathname);
      if (routeProjectId) {
        await handleSelectProject(routeProjectId);
        if (cancelled) return;
        void refreshProjects();
        return;
      }

      const data = await refreshProjects();
      if (cancelled) return;

      const storedProjectId = localStorage.getItem(PROJECT_ID_STORAGE_KEY);
      if (storedProjectId) {
        const existingStored = data.find((project) => project.id === storedProjectId);
        if (existingStored) {
          await handleSelectProject(storedProjectId);
          return;
        }
      }

      if (data.length > 0) {
        await handleSelectProject(data[0].id);
      }
    };

    bootstrapProjects().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!currentProjectId) return;
    const current = projects.find((project) => project.id === currentProjectId);
    if (!current) return;

    const resolvedTitle = getProjectTitleLabel(current.id, current.title);
    setCurrentProjectTitle(resolvedTitle);
    setProjectTitleInput(resolvedTitle);
  }, [currentProjectId, projects]);

  useEffect(() => {
    projectGalleryMetaRef.current = projectGalleryMetaById;
  }, [projectGalleryMetaById]);

  useEffect(() => {
    if (!currentProjectId) return;
    const meta = resolveThumbnailMetaFromScenes(scenes);
    setProjectGalleryMetaById((prev) => {
      const current = prev[currentProjectId];
      if (
        current &&
        current.thumbnailUrl === meta.thumbnailUrl &&
        current.sceneCount === meta.sceneCount
      ) {
        return prev;
      }
      return { ...prev, [currentProjectId]: meta };
    });
  }, [currentProjectId, scenes]);

  useEffect(() => {
    if (!isProjectGalleryOpen) return;
    if (projectGalleryVisibleIds.length === 0) return;
    void hydrateProjectGalleryMeta(projectGalleryVisibleIds);
  }, [isProjectGalleryOpen, projectGalleryVisibleIdsKey]);

  useEffect(() => {
    if (!isProjectGalleryOpen) return;

    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (mobileProjectActionId) {
        setMobileProjectActionId(null);
        return;
      }
      if (projectCardMenuId) {
        setProjectCardMenuId(null);
        return;
      }
      closeProjectGallery();
    };

    document.addEventListener('keydown', onEscape);
    return () => {
      document.removeEventListener('keydown', onEscape);
    };
  }, [isProjectGalleryOpen, mobileProjectActionId, projectCardMenuId]);

  useEffect(() => {
    if (!hasTogetherApiKey && isTogetherImageGenerationMode(imageGenerationMode)) {
      setImageGenerationMode('standard');
    }
  }, [hasTogetherApiKey, imageGenerationMode]);

  useEffect(() => {
    if (!scenes.length) {
      setActiveSceneNumber(null);
      setEditorPrompt('');
      return;
    }

    if (activeSceneNumber == null) {
      setActiveSceneNumber(scenes[0].sceneNumber);
      return;
    }

    const hasActiveScene = scenes.some((scene) => scene.sceneNumber === activeSceneNumber);
    if (!hasActiveScene) {
      setActiveSceneNumber(scenes[0].sceneNumber);
    }
  }, [activeSceneNumber, scenes]);

  useEffect(() => {
    if (activeSceneNumber == null) return;
    const activeScene = scenes.find((scene) => scene.sceneNumber === activeSceneNumber);
    if (!activeScene) return;
    setEditorPrompt(activeScene.visualDescription || '');
  }, [activeSceneNumber, scenes]);

  useEffect(() => {
    if (activeSceneNumber == null) return;
    const selectedSceneItem = sceneItemRefs.current[activeSceneNumber];
    if (!selectedSceneItem) return;

    selectedSceneItem.scrollIntoView({
      behavior: 'smooth',
      block: 'nearest',
      inline: 'nearest',
    });
  }, [activeSceneNumber]);

  useEffect(() => {
    if (!isUserMenuOpen) return;

    const onPointerDown = (event: MouseEvent) => {
      if (!userMenuRef.current) return;
      const target = event.target as Node;
      if (!userMenuRef.current.contains(target)) {
        setIsUserMenuOpen(false);
      }
    };

    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsUserMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onEscape);

    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onEscape);
    };
  }, [isUserMenuOpen]);

  useEffect(() => {
    return () => {
      if (audioUrl) {
        URL.revokeObjectURL(audioUrl);
      }
      if (videoUrl?.startsWith('blob:')) {
        URL.revokeObjectURL(videoUrl);
      }
      if (clipsZipUrl?.startsWith('blob:')) {
        URL.revokeObjectURL(clipsZipUrl);
      }
    };
  }, [audioUrl, videoUrl, clipsZipUrl]);

  useEffect(() => {
    if (!currentProjectId || scenes.length === 0) return;

    const timer = window.setTimeout(() => {
      updateProject(currentProjectId, { resultJson: { scenes } }).catch((err) => {
        console.error('Falha ao salvar progresso do projeto:', err);
      });
    }, 1500);

    return () => window.clearTimeout(timer);
  }, [currentProjectId, scenes]);

  const restoreStateAfterCurrentProjectDeletion = async (
    remainingProjects: StoryboardProjectSummary[]
  ) => {
    setCurrentProjectId(null);
    setCurrentProjectTitle('Projeto sem título');
    setProjectTitleInput('');
    setIsEditingProjectTitle(false);
    setImageGenerationMode('standard');
    localStorage.removeItem(PROJECT_ID_STORAGE_KEY);
    setScenes([]);
    clearVideoPreview();

    if (remainingProjects.length === 0) {
      navigate('/projeto/novo/configurar');
      return;
    }

    let fallbackProjectId = remainingProjects[0].id;
    for (const project of remainingProjects) {
      try {
        const projectDetail = await getProject(project.id);
        const hasStoryboard =
          Array.isArray(projectDetail?.resultJson?.scenes) &&
          projectDetail.resultJson.scenes.length > 0;
        if (hasStoryboard) {
          fallbackProjectId = project.id;
          break;
        }
      } catch (fallbackError) {
        if (import.meta.env.DEV) {
          console.warn(
            '[deleteProject] Falha ao verificar fallback do projeto:',
            project.id,
            fallbackError
          );
        }
      }
    }

    await handleSelectProject(fallbackProjectId);
  };

  const handleDeleteProjectById = async (projectIdCandidate: string): Promise<boolean> => {
    if (isDeletingProject) return false;

    const selectedProjectId = (projectIdCandidate || '').trim();
    if (!selectedProjectId || !UUID_REGEX.test(selectedProjectId)) {
      toast({ kind: 'warning', message: 'Selecione um projeto valido.' });
      return false;
    }

    const projectSummary = projects.find((project) => project.id === selectedProjectId);
    const projectLabel = getProjectTitleLabel(selectedProjectId, projectSummary?.title);
    const isDeletingCurrentProject = selectedProjectId === currentProjectId;

    setIsDeletingProject(true);
    setProjectActionProjectId(selectedProjectId);

    const shouldDelete = await confirm({
      title: isDeletingCurrentProject ? 'Excluir projeto atual?' : 'Excluir projeto?',
      description: `Essa ação remove "${projectLabel}" e todo o seu historico de forma definitiva.`,
      confirmLabel: 'Excluir',
      cancelLabel: 'Cancelar',
      danger: true,
    });

    if (!shouldDelete) {
      setIsDeletingProject(false);
      setProjectActionProjectId(null);
      return false;
    }

    try {
      if (import.meta.env.DEV) {
        console.info('[deleteProject] id=', selectedProjectId);
      }

      await deleteProject(selectedProjectId);

      const remainingProjects = projects.filter((project) => project.id !== selectedProjectId);
      setProjects(remainingProjects);
      setProjectGalleryMetaById((prev) => {
        if (!Object.prototype.hasOwnProperty.call(prev, selectedProjectId)) return prev;
        const next = { ...prev };
        delete next[selectedProjectId];
        return next;
      });
      setProjectGalleryLoadingById((prev) => {
        if (!Object.prototype.hasOwnProperty.call(prev, selectedProjectId)) return prev;
        const next = { ...prev };
        delete next[selectedProjectId];
        return next;
      });
      projectGalleryMetaLoadingRef.current.delete(selectedProjectId);

      if (projectRenameId === selectedProjectId) {
        setProjectRenameId(null);
        setProjectRenameInput('');
      }
      removeProjectsFromGallerySelection([selectedProjectId]);

      toast({ kind: 'success', message: 'Projeto excluido com sucesso.' });

      if (!isDeletingCurrentProject) {
        return true;
      }

      await restoreStateAfterCurrentProjectDeletion(remainingProjects);
      return true;
    } catch (err: any) {
      const message = err?.message || 'Falha ao excluir projeto.';
      setError(message);
      toast({ kind: 'error', message });
      return false;
    } finally {
      setIsDeletingProject(false);
      setProjectActionProjectId(null);
    }
  };

  const handleDeleteCurrentProject = async () => {
    if (!currentProjectId) {
      toast({ kind: 'warning', message: 'Selecione um projeto valido.' });
      return;
    }
    await handleDeleteProjectById(currentProjectId);
  };

  const handleDeleteProjectFromGallery = async (projectId: string) => {
    closeProjectGalleryMenus();
    await handleDeleteProjectById(projectId);
  };

  const handleDeleteSelectedProjectsFromGallery = async () => {
    if (isDeletingProject) return;

    const selectedIds = Array.from(projectGallerySelectedIds).filter(
      (projectId) => UUID_REGEX.test(projectId) && projects.some((project) => project.id === projectId)
    );

    if (selectedIds.length === 0) {
      toast({ kind: 'warning', message: 'Selecione ao menos um projeto para excluir.' });
      return;
    }

    const shouldDelete = await confirm({
      title: `Excluir ${selectedIds.length} projetos?`,
      description:
        'Essa ação remove os projetos selecionados e todo o historico de forma definitiva.',
      confirmLabel: 'Excluir selecionados',
      cancelLabel: 'Cancelar',
      danger: true,
    });

    if (!shouldDelete) return;

    setIsDeletingProject(true);
    setProjectActionProjectId(selectedIds[0] || null);
    closeProjectGalleryMenus();

    try {
      const failedIds: string[] = [];
      for (const projectId of selectedIds) {
        try {
          await deleteProject(projectId);
        } catch (err) {
          failedIds.push(projectId);
          if (import.meta.env.DEV) {
            console.warn('[deleteProjectBatch] failed id=', projectId, err);
          }
        }
      }

      const deletedIds = selectedIds.filter((projectId) => !failedIds.includes(projectId));
      if (deletedIds.length === 0) {
        toast({ kind: 'error', message: 'Não foi possível excluir os projetos selecionados.' });
        return;
      }

      const deletedIdSet = new Set(deletedIds);
      const remainingProjects = projects.filter((project) => !deletedIdSet.has(project.id));
      const deletedCurrentProject = !!currentProjectId && deletedIdSet.has(currentProjectId);

      setProjects(remainingProjects);
      removeProjectsFromGallerySelection(deletedIds);
      setProjectGalleryMetaById((prev) => {
        const next = { ...prev };
        deletedIds.forEach((projectId) => {
          delete next[projectId];
        });
        return next;
      });
      setProjectGalleryLoadingById((prev) => {
        const next = { ...prev };
        deletedIds.forEach((projectId) => {
          delete next[projectId];
        });
        return next;
      });
      deletedIds.forEach((projectId) => {
        projectGalleryMetaLoadingRef.current.delete(projectId);
      });

      if (projectRenameId && deletedIdSet.has(projectRenameId)) {
        setProjectRenameId(null);
        setProjectRenameInput('');
      }

      if (deletedCurrentProject) {
        await restoreStateAfterCurrentProjectDeletion(remainingProjects);
      }

      if (failedIds.length > 0) {
        toast({
          kind: 'warning',
          message: `${deletedIds.length} projeto(s) excluido(s), ${failedIds.length} com falha.`,
        });
      } else {
        toast({
          kind: 'success',
          message: `${deletedIds.length} projeto(s) excluido(s) com sucesso.`,
        });
      }
    } catch (err: any) {
      const message = err?.message || 'Falha ao excluir projetos selecionados.';
      setError(message);
      toast({ kind: 'error', message });
    } finally {
      setIsDeletingProject(false);
      setProjectActionProjectId(null);
    }
  };

  const handleSaveProjectTitle = async () => {
    if (isSavingProjectTitle) return;
    if (!currentProjectId) {
      toast({ kind: 'warning', message: 'Selecione um projeto atual para renomear.' });
      return;
    }

    const existsInList = projects.some((project) => project.id === currentProjectId);
    if (!existsInList) {
      setCurrentProjectId(null);
      setCurrentProjectTitle('Projeto sem título');
      setProjectTitleInput('');
      setIsEditingProjectTitle(false);
      localStorage.removeItem(PROJECT_ID_STORAGE_KEY);
      toast({ kind: 'warning', message: 'Projeto atual não existe mais. Selecione outro projeto.' });
      return;
    }

    const normalizedTitle = projectTitleInput.trim();

    const fallbackTitle = getProjectTitleLabel(currentProjectId, null);
    const titleToSave = normalizedTitle || fallbackTitle;

    try {
      setIsSavingProjectTitle(true);
      const updatedProject = await updateProject(currentProjectId, { title: titleToSave });
      const resolvedTitle = getProjectTitleLabel(updatedProject.id, updatedProject.title);

      setCurrentProjectTitle(resolvedTitle);
      setProjectTitleInput(resolvedTitle);
      setIsEditingProjectTitle(false);
      setProjects((prev) =>
        prev.map((project) =>
          project.id === updatedProject.id
            ? {
                ...project,
                title: updatedProject.title,
                status: updatedProject.status,
                updatedAt: updatedProject.updatedAt,
                lastError: updatedProject.lastError,
              }
            : project
        )
      );

      toast({ kind: 'success', message: 'Nome do projeto atualizado.' });
    } catch (err: any) {
      const message = err?.message || 'Falha ao salvar nome do projeto.';
      setError(message);
      toast({ kind: 'error', message });
    } finally {
      setIsSavingProjectTitle(false);
    }
  };

  const handleStartProjectTitleEdit = () => {
    if (!currentProjectId) {
      toast({ kind: 'warning', message: 'Selecione um projeto para editar o nome.' });
      return;
    }
    setProjectTitleInput(currentProjectTitle);
    setIsEditingProjectTitle(true);
  };

  const handleCancelProjectTitleEdit = () => {
    setProjectTitleInput(currentProjectTitle);
    setIsEditingProjectTitle(false);
  };

  const handleGenerate = async (
    characters: CharacterInput[],
    script: string,
    srtContent: string | null,
    audioFile: File | null,
    style: string,
    restriction: string,
    generationDelay: number,
    pacing: number,
    selectedImageGenerationMode: ImageGenerationMode
  ) => {
    if (isCheckingApiKey) {
      toast({ kind: 'info', message: 'Validando sua API Key...' });
      return;
    }
    if (!canStartStoryboardGeneration) {
      handleMissingGenerationCapabilities();
      return;
    }

    const resolvedImageGenerationMode: ImageGenerationMode =
      isTogetherImageGenerationMode(selectedImageGenerationMode) && !hasTogetherApiKey
        ? 'standard'
        : selectedImageGenerationMode;

    // Reset state for a new request
    setIsLoading(true);
    setIsGeneratingStoryboard(true);
    setJobFinishedSuccessfully(false);
    setError(null);
    setScenes([]);
    clearVideoPreview();
    setRenderProgress(0);
    setZipProgress(0);
    setSelectedScenes(new Set());
    setImageStyle(style); // Store selected style
    setRestrictionPrompt(restriction); // Store restriction prompt
    setImageGenerationMode(resolvedImageGenerationMode);
    if (audioUrl) {
      URL.revokeObjectURL(audioUrl); // Clean up previous audio URL
      setAudioUrl(null);
    }
    
    setIsSrtSource(!!srtContent); 
    setLoadingMessage("Processando imagens de referência...");
    logJobStatusChange('queued', {
      source: 'handleGenerate:start',
      currentProjectId,
    });

    let editorTransitionCompleted = false;
    let editorTransitionInFlight = false;

    try {
      const requestEditorTransition = async (
        projectIdCandidate?: string | null,
        source = 'unknown'
      ) => {
        if (pageMode !== 'configurar' || editorTransitionCompleted || editorTransitionInFlight) return;
        const resolvedProjectId = resolveProjectIdForNavigation(projectIdCandidate);
        if (!resolvedProjectId) return;

        editorTransitionInFlight = true;
        try {
          const transitioned = await navigateToEditorAndLoadProject(resolvedProjectId, source);
          if (transitioned) {
            editorTransitionCompleted = true;
            setJobFinishedSuccessfully(true);
            setIsGeneratingStoryboard(false);
            setIsLoading(false);
            setLoadingMessage('');
            setError(null);
          } else {
            console.debug('[storyboard][decision]', {
              decision: 'showApiKeysCta',
              reason: 'transitionFailedAfterPolling',
              source,
              projectId: resolvedProjectId,
            });
            setIsGeneratingStoryboard(false);
            setIsLoading(false);
            setLoadingMessage('');
          }
        } finally {
          editorTransitionInFlight = false;
        }
      };

      // Handle audio file
      if (audioFile) {
        setAudioUrl(URL.createObjectURL(audioFile));
      }
      
      // Store all character info for context in regeneration and description generation
      const allChars: AllCharactersInfo = characters.map(c => ({
          name: c.name,
          characteristic: c.characteristic,
          context: c.context
      }));
      setAllCharactersInfo(allChars);


      // References for characters that have an image file for consistent generation
      const charRefs: CharacterReference[] = await Promise.all(
        characters
          .filter(char => char.file) // Only process characters with a file
          .map(async (char) => {
            // char.file is guaranteed to exist here due to the filter
            const base64Image = await fileToBase64(char.file!);
            return {
              name: char.name,
              base64Image,
              mimeType: char.file!.type,
              characteristic: char.characteristic,
              context: char.context
            };
          })
      );
      setCharacterReferences(charRefs); // Store for regeneration

      const { generateStoryboard } = await import('./services/geminiService');
      const storyboardResult = await generateStoryboard(
        charRefs,
        allChars,
        srtContent ?? script,
        !!srtContent,
        style,
        restriction,
        (message) => {
          setLoadingMessage(message);
        },
        generationDelay,
        pacing,
        resolvedImageGenerationMode,
        null,
        (event, payload) => {
          const statusFromPayload =
            typeof payload?.status === 'string'
              ? payload.status.toLowerCase()
              : typeof payload?.event === 'string'
              ? payload.event.toLowerCase()
              : '';
          const eventLower = typeof event === 'string' ? event.toLowerCase() : '';
          const normalizedStatus =
            statusFromPayload === 'queued' ||
            statusFromPayload === 'running' ||
            statusFromPayload === 'completed' ||
            statusFromPayload === 'failed'
              ? (statusFromPayload as 'queued' | 'running' | 'completed' | 'failed')
              : eventLower === 'started'
              ? 'queued'
              : eventLower === 'progress' || eventLower === 'running'
              ? 'running'
              : eventLower === 'completed' || eventLower === 'result'
              ? 'completed'
              : eventLower === 'failed'
              ? 'failed'
              : null;

          if (normalizedStatus) {
            logJobStatusChange(normalizedStatus, {
              source: 'generateStoryboard:onEvent',
              event,
              projectId: payload?.projectId ?? null,
            });
          }

          console.debug('[storyboard][jobEvent]', {
            event,
            status: payload?.status ?? payload?.event ?? null,
            projectId: payload?.projectId ?? null,
          });

          if (
            event === 'completed' ||
            event === 'result' ||
            payload?.status === 'completed' ||
            payload?.event === 'completed' ||
            payload?.event === 'result'
          ) {
            void requestEditorTransition(payload?.projectId, `jobEvent:${event}`);
          }
        }
      );

      const normalizedScenes = storyboardResult.scenes.map((scene) => ({
        ...scene,
        motionEffect: normalizeClipMotionEffect(scene.motionEffect ?? DEFAULT_SCENE_MOTION_EFFECT),
      }));

      setScenes(normalizedScenes);

      const resolvedProjectId = resolveProjectIdForNavigation(storyboardResult.projectId);

      if (resolvedProjectId) {
        localStorage.setItem(PROJECT_ID_STORAGE_KEY, resolvedProjectId);
        setCurrentProjectId(resolvedProjectId);
      }

      await refreshProjects();
      logJobStatusChange('completed', {
        source: 'generateStoryboard:resolved',
        projectId: resolvedProjectId ?? null,
        scenes: storyboardResult.scenes.length,
      });
      setJobFinishedSuccessfully(storyboardResult.scenes.length > 0);

      if (resolvedProjectId) {
        await requestEditorTransition(resolvedProjectId, 'generateStoryboard:resolved');
      }

    } catch (err) {
      console.error(err);
      const message = err instanceof Error ? err.message : 'Ocorreu um erro desconhecido.';
      logJobStatusChange('failed', {
        source: 'generateStoryboard:catch',
        message,
      });

      const recoveredFromProjectState = await navigateToEditorAndLoadProject(
        resolveProjectIdForNavigation(),
        'generateStoryboard:catchRecovery'
      );
      if (recoveredFromProjectState) {
        return;
      }

      if (isMissingGenerationCapabilitiesError(message)) {
        handleMissingGenerationCapabilities();
      } else if (isMissingApiKeyError(message)) {
        handleMissingApiKey();
      } else {
        setError(message);
        toast({ kind: 'error', message });
      }
    } finally {
      if (editorTransitionInFlight || editorTransitionCompleted) {
        return;
      }
      setIsGeneratingStoryboard(false);
      setIsLoading(false);
      setLoadingMessage('');
    }
  };

  const handleRegenerateScene = async (sceneNumber: number, newVisualDescription: string) => {
    if (isCheckingApiKey) {
      toast({ kind: 'info', message: 'Validando sua API Key...' });
      return;
    }
    if (!canGenerateImagesNoRefs) {
      toast({ kind: 'warning', message: 'Configure Together ou Google para regenerar imagens.' });
      onOpenSettings?.();
      return;
    }

    const sceneIndex = scenes.findIndex((s) => s.sceneNumber === sceneNumber);
    if (sceneIndex === -1) return;

    setScenes((prevScenes) =>
      prevScenes.map((s) =>
        s.sceneNumber === sceneNumber
          ? { ...s, isRegenerating: true, visualDescription: newVisualDescription }
          : s
      )
    );

    try {
      const { regenerateSceneImage } = await import('./services/geminiService');
      const newImageUrl = await regenerateSceneImage(
        newVisualDescription,
        characterReferences,
        allCharactersInfo,
        imageStyle,
        restrictionPrompt,
        imageGenerationMode,
        sceneNumber
      );

      setScenes((prevScenes) =>
        prevScenes.map((s) =>
          s.sceneNumber === sceneNumber
            ? { ...s, imageUrl: newImageUrl, isRegenerating: false }
            : s
        )
      );
      toast({ kind: 'success', message: `Cena ${sceneNumber} regenerada com sucesso.` });
    } catch (err) {
      console.error(`Falha ao regenerar a cena ${sceneNumber}:`, err);
      const message =
        err instanceof Error
          ? err.message
          : `Não foi possível regenerar a imagem para a cena ${sceneNumber}.`;

      if (isMissingApiKeyError(message)) {
        handleMissingApiKey();
      } else {
        setError(message);
        toast({ kind: 'error', message });
      }

      setScenes((prevScenes) =>
        prevScenes.map((s) =>
          s.sceneNumber === sceneNumber ? { ...s, isRegenerating: false } : s
        )
      );
    }
  };
  
  const handleDeleteSceneImage = (sceneNumber: number) => {
    const placeholder = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 200 112.5'%3E%3Crect width='200' height='112.5' fill='%231f2937'/%3E%3C/svg%3E";
    setScenes(prevScenes =>
      prevScenes.map(s => s.sceneNumber === sceneNumber ? { ...s, imageUrl: placeholder } : s)
    );
  };

  const handleUpdateSceneImage = async (sceneNumber: number, file: File) => {
    try {
        // Convert the new file to base64 immediately for display
        const reader = new FileReader();
        reader.readAsDataURL(file);
        reader.onload = () => {
             if (typeof reader.result === 'string') {
                 setScenes(prevScenes =>
                    prevScenes.map(s => s.sceneNumber === sceneNumber ? { ...s, imageUrl: reader.result as string } : s)
                );
             }
        };
    } catch (error) {
        setError("Não foi possível carregar a imagem.");
        toast({ kind: 'error', message: 'Não foi possível carregar a imagem.' });
    }
  };

  const handleSceneSelection = (sceneNumber: number) => {
    setSelectedScenes(prev => {
      const next = new Set(prev);
      if (next.has(sceneNumber)) next.delete(sceneNumber);
      else next.add(sceneNumber);
      return next;
    });
  };

  const handleSelectAll = () => {
    if (selectedScenes.size === scenes.length) setSelectedScenes(new Set());
    else setSelectedScenes(new Set(scenes.map(s => s.sceneNumber)));
  };

  const handleRegenerateSelected = async () => {
      if (selectedScenes.size === 0 || isBatchRegenerating) return;
      if (isCheckingApiKey) {
        toast({ kind: 'info', message: 'Validando sua API Key...' });
        return;
      }
      if (!canGenerateImagesNoRefs) {
        toast({ kind: 'warning', message: 'Configure Together ou Google para regenerar imagens.' });
        onOpenSettings?.();
        return;
      }

      const scenesToRegenerate = scenes
        .filter((s) => selectedScenes.has(s.sceneNumber))
        .map((scene) => ({
          sceneNumber: scene.sceneNumber,
          visualDescription: scene.visualDescription,
        }));

      setIsBatchRegenerating(true);
      setError(null);
      setLoadingMessage('Iniciando regeneração em lote...');
      setScenes((prevScenes) =>
        prevScenes.map((scene) =>
          selectedScenes.has(scene.sceneNumber)
            ? { ...scene, isRegenerating: true }
            : scene
        )
      );

      try {
        const { regenerateBatchScenes } = await import('./services/geminiService');
        const updates = await regenerateBatchScenes(
          scenesToRegenerate,
          characterReferences,
          allCharactersInfo,
          imageStyle,
          restrictionPrompt,
          (message) => setLoadingMessage(message),
          imageGenerationMode,
          currentProjectId || undefined
        );

        setScenes((prevScenes) =>
          prevScenes.map((scene) => {
            const updated = updates.find((item) => item.sceneNumber === scene.sceneNumber);
            if (!updated) return { ...scene, isRegenerating: false };
            return {
              ...scene,
              visualDescription: updated.visualDescription,
              imageUrl: updated.imageUrl,
              isRegenerating: false,
            };
          })
        );

        setSelectedScenes(new Set());
        toast({ kind: 'success', message: 'Regeneração em lote concluída.' });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Falha ao regenerar cenas em lote.';
        if (isMissingApiKeyError(message)) {
          handleMissingApiKey();
        } else {
          setError(message);
          toast({ kind: 'error', message });
        }
        setScenes((prevScenes) =>
          prevScenes.map((scene) => ({ ...scene, isRegenerating: false }))
        );
      } finally {
        setIsBatchRegenerating(false);
        setLoadingMessage('');
      }
  };
  
  const handleDownloadZip = async (sceneNumbersToDownload?: Set<number>) => {
    const scenesToDownload = sceneNumbersToDownload
      ? scenes.filter(s => sceneNumbersToDownload.has(s.sceneNumber))
      : scenes;
      
    if (scenesToDownload.length === 0 || isZipping) return;

    setIsZipping(true);
    setZipProgress(0);
    setError(null);

    try {
      const { default: JSZip } = await import('jszip');
      const zip = new JSZip();
      
      // Phase 1: Downloading images (0% to 50%)
      const totalImages = scenesToDownload.length;
      let processedImages = 0;

      const imagePromises = scenesToDownload.map(async (scene) => {
        const response = await fetch(scene.imageUrl);
        const blob = await response.blob();
        
        // INTELLIGENT EXTENSION DETECTION
        // Determines extension based on actual MIME type, not string parsing
        let extension = 'jpg';
        if (blob.type === 'image/png') extension = 'png';
        else if (blob.type === 'image/svg+xml') extension = 'svg';
        else if (blob.type === 'image/jpeg') extension = 'jpg';
        
        const filename = `cena-${scene.sceneNumber}.${extension}`;
        
        processedImages++;
        const currentProgress = Math.round((processedImages / totalImages) * 50);
        setZipProgress(currentProgress);
        
        return { filename, blob };
      });
      
      const images = await Promise.all(imagePromises);
      
      images.forEach(({ filename, blob }) => {
        zip.file(filename, blob);
      });

      // Phase 2: Compressing (50% to 100%)
      const content = await zip.generateAsync({ 
          type: 'blob',
          compression: "DEFLATE",
          compressionOptions: { level: 6 } 
      }, (metadata) => {
          // Map metadata.percent (0-100) to our second half (50-100)
          setZipProgress(50 + Math.round(metadata.percent / 2));
      });

      const link = document.createElement('a');
      link.href = URL.createObjectURL(content);
      link.download = sceneNumbersToDownload ? `storyboard-selecao.zip` : 'storyboard.zip';
      document.body.appendChild(link);
      link.click();
      
      document.body.removeChild(link);
      URL.revokeObjectURL(link.href);
      setZipProgress(100);

    } catch (err) {
      console.error("Falha ao criar o arquivo zip:", err);
      const message = err instanceof Error ? err.message : 'Falha ao criar o arquivo ZIP.';
      setError(message);
      toast({ kind: 'error', message });
    } finally {
      setTimeout(() => setIsZipping(false), 1000); // Small delay to show 100%
    }
  };

  const handleGenerateVideo = async () => {
    if (scenes.length === 0 || isRenderingVideo) return;
    
    // Reset video state for re-rendering
    clearVideoPreview();
    setRenderProgress(0);
    
    setIsRenderingVideo(true);
    setRenderingMessage('Iniciando...');
    setError(null);
    
    try {
        const { generateVideoFromScenes } = await import('./services/videoService');
        const result = await generateVideoFromScenes(
            scenes, 
            audioUrl, 
            videoResolution,
            (progress, message) => {
                setRenderProgress(progress);
                setRenderingMessage(message);
            },
            currentProjectId || undefined,
            videoRenderOutputMode
        );
        clearVideoPreview();
        if (result.video) {
          setVideoUrl(result.video.url);
          setVideoFilename(result.video.filename);
        }
        if (result.clips) {
          setClipsZipUrl(result.clips.url);
          setClipsZipFilename(result.clips.filename);
        }
        if (result.video && result.clips) {
          toast({ kind: 'success', message: 'Vídeo e clipes renderizados com sucesso.' });
        } else if (result.clips) {
          toast({ kind: 'success', message: 'Clipes renderizados com sucesso.' });
        } else {
          toast({ kind: 'success', message: 'Vídeo renderizado com sucesso.' });
        }
    } catch (err) {
        console.error("Falha ao gerar o vídeo:", err);
        const message = err instanceof Error ? err.message : 'Falha ao gerar o vídeo.';
        setError(message);
        toast({ kind: 'error', message });
    } finally {
        setIsRenderingVideo(false);
        setRenderingMessage('');
    }
  };

  const handleEditorSavePrompt = () => {
    if (!activeScene) return;
    setScenes((prevScenes) =>
      prevScenes.map((scene) =>
        scene.sceneNumber === activeScene.sceneNumber
          ? { ...scene, visualDescription: editorPrompt }
          : scene
      )
    );
    toast({ kind: 'success', message: `Descrição da cena ${activeScene.sceneNumber} atualizada.` });
  };

  const handleEditorRegenerate = async () => {
    if (!activeScene) return;
    await handleRegenerateScene(activeScene.sceneNumber, editorPrompt);
  };

  const handleGenerateImageForActiveScene = async () => {
    if (!activeScene) return;
    const nextPrompt = (editorPrompt || activeScene.visualDescription || activeScene.narration || '').trim();
    if (!nextPrompt) {
      toast({ kind: 'warning', message: 'Não há prompt disponível para gerar a imagem da cena.' });
      return;
    }

    if (editorPrompt.trim() !== nextPrompt) {
      setEditorPrompt(nextPrompt);
    }

    await handleRegenerateScene(activeScene.sceneNumber, nextPrompt);
  };

  const handleEditorUploadClick = () => {
    editorUploadInputRef.current?.click();
  };

  const handleEditorUploadChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    if (!activeScene) return;
    const file = event.target.files?.[0];
    if (file) {
      void handleUpdateSceneImage(activeScene.sceneNumber, file);
    }
    event.target.value = '';
  };

  const goToPreviousScene = () => {
    if (!activeScene) return;
    const index = scenes.findIndex((scene) => scene.sceneNumber === activeScene.sceneNumber);
    if (index <= 0) return;
    setActiveSceneNumber(scenes[index - 1].sceneNumber);
  };

  const goToNextScene = () => {
    if (!activeScene) return;
    const index = scenes.findIndex((scene) => scene.sceneNumber === activeScene.sceneNumber);
    if (index < 0 || index >= scenes.length - 1) return;
    setActiveSceneNumber(scenes[index + 1].sceneNumber);
  };

  const handleSetSceneMotionEffect = (sceneNumber: number, effect: ClipMotionEffect) => {
    setScenes((prevScenes) => {
      let changed = false;
      const nextScenes = prevScenes.map((scene) => {
        if (scene.sceneNumber !== sceneNumber) return scene;
        const currentEffect = normalizeClipMotionEffect(scene.motionEffect);
        if (currentEffect === effect) return scene;
        changed = true;
        return {
          ...scene,
          motionEffect: effect,
        };
      });
      return changed ? nextScenes : prevScenes;
    });
  };

  const handleSetActiveSceneMotionEffect = (effect: ClipMotionEffect) => {
    if (!activeScene) return;
    handleSetSceneMotionEffect(activeScene.sceneNumber, effect);
  };

  const handleApplyMotionEffectToAllScenes = (effect: ClipMotionEffect) => {
    const hasAnyChange = scenes.some(
      (scene) => normalizeClipMotionEffect(scene.motionEffect) !== effect
    );
    if (!hasAnyChange) {
      toast({
        kind: 'info',
        message: `Todas as cenas já estão com: ${getClipMotionEffectLabel(effect)}.`,
      });
      return;
    }

    setScenes((prevScenes) => {
      const nextScenes = prevScenes.map((scene) => {
        if (normalizeClipMotionEffect(scene.motionEffect) === effect) return scene;
        return {
          ...scene,
          motionEffect: effect,
        };
      });
      return nextScenes;
    });
    toast({
      kind: 'success',
      message: `Movimento aplicado em todas as cenas: ${getClipMotionEffectLabel(effect)}.`,
    });
  };
  
  const isAnyActionInProgress =
    isZipping || isRenderingVideo || isBatchRegenerating || isDeletingProject;
  const renderActionButtonLabel =
    videoRenderOutputMode === 'clips_only'
      ? 'Renderizar Clipes'
      : videoRenderOutputMode === 'video_and_clips'
        ? 'Renderizar Vídeo + Clipes'
        : 'Renderizar Vídeo';
  const renderProgressTitle =
    videoRenderOutputMode === 'clips_only'
      ? 'Renderizando clipes'
      : videoRenderOutputMode === 'video_and_clips'
        ? 'Renderizando vídeo e clipes'
        : 'Renderizando vídeo';
  const hasRenderedMedia = Boolean(videoUrl || clipsZipUrl);
  const hasNoProjects = hasProjectsHydrated && !isProjectsLoading && projects.length === 0;
  const createProjectModal = isCreateProjectModalOpen ? (
    <div className="fixed inset-0 z-[80] bg-black/60 backdrop-blur-sm flex items-center justify-center px-4">
      <div className="w-full max-w-md rounded-2xl border border-gray-700 bg-gray-900 shadow-2xl p-5 space-y-4">
        <div>
          <h3 className="text-lg font-semibold text-white">Novo Projeto</h3>
          <p className="text-xs text-gray-400 mt-1">
            Defina um nome para criar o projeto e continuar na configuração.
          </p>
        </div>

        <div>
          <label className="block text-[11px] uppercase tracking-wider text-gray-400 mb-1 font-semibold">
            Nome do projeto
          </label>
          <input
            type="text"
            value={newProjectTitle}
            onChange={(e) => setNewProjectTitle(e.target.value)}
            placeholder="Ex: Projeto Campanha Maio"
            className="w-full bg-gray-950 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white"
            disabled={isCreatingProject}
            autoFocus
          />
        </div>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={closeCreateProjectModal}
            disabled={isCreatingProject}
            className="px-4 py-2 text-xs font-bold rounded-lg bg-gray-700 hover:bg-gray-600 disabled:opacity-40"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleCreateProjectFromEditor}
            disabled={isCreatingProject || !newProjectTitle.trim()}
            className="px-4 py-2 text-xs font-bold rounded-lg bg-blue-600 hover:bg-blue-500 text-white disabled:opacity-40"
          >
            {isCreatingProject ? 'Criando...' : 'Criar'}
          </button>
        </div>
      </div>
    </div>
  ) : null;

  const projectGalleryModal = isProjectGalleryOpen ? (
    <div
      className="fixed inset-0 z-[85] bg-black/70 backdrop-blur-sm flex items-center justify-center px-4"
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
              Carregue, renomeie ou exclua projetos pela visualizacao em miniaturas.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                closeProjectGallery();
                openCreateProjectModal();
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
            type="text"
            value={projectGallerySearch}
            onChange={(event) => {
              setProjectGallerySearch(event.target.value);
            }}
            placeholder="Buscar por nome, status ou ID do projeto..."
            className="w-full lg:flex-[1.8] bg-gray-950 border border-gray-700 rounded-lg px-3 py-2 text-xs text-white"
          />

          <select
            value={projectGalleryStatusFilter}
            onChange={(event) => {
              setProjectGalleryStatusFilter(event.target.value as typeof projectGalleryStatusFilter);
            }}
            className="w-full lg:w-44 bg-gray-950 border border-gray-700 rounded-lg px-3 py-2 text-xs text-white"
          >
            <option value="ALL">Todos status</option>
            <option value="DRAFT">Rascunho</option>
            <option value="PROCESSING">Processando</option>
            <option value="COMPLETED">Concluido</option>
            <option value="FAILED">Falhou</option>
          </select>

          <select
            value={projectGallerySortMode}
            onChange={(event) => {
              setProjectGallerySortMode(event.target.value as typeof projectGallerySortMode);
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
            closeProjectGalleryMenus();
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
                  openCreateProjectModal();
                }}
                className="mt-4 px-4 py-2 text-xs font-bold rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white"
              >
                + Novo Projeto
              </button>
            </div>
          ) : projectGalleryFilteredProjects.length === 0 ? (
            <div className="h-full min-h-[260px] rounded-xl border border-dashed border-gray-700 bg-gray-950/60 flex flex-col items-center justify-center text-center px-5">
              <p className="text-sm font-semibold text-white">Nenhum resultado para os filtros atuais</p>
              <p className="mt-1 text-xs text-gray-400">
                Ajuste busca, status ou ordenacao para localizar os projetos.
              </p>
              {projectGalleryHasActiveFilters && (
                <button
                  type="button"
                  onClick={clearProjectGalleryFilters}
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
                  Mostrando {projectGalleryVisibleStart}-{projectGalleryVisibleEnd} de{' '}
                  {projectGalleryFilteredProjects.length} projetos
                </p>
                <p className="text-[11px] text-gray-500">
                  Pagina {projectGalleryCurrentPage} de {projectGalleryTotalPages}
                </p>
              </div>

              <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2 rounded-lg border border-gray-800 bg-gray-950/40 px-3 py-2">
                <p className="text-[11px] text-gray-300">
                  Selecionados: <span className="font-semibold text-white">{projectGallerySelectionCount}</span>
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={toggleSelectVisibleProjectsInGallery}
                    disabled={projectGalleryPageProjects.length === 0}
                    className="px-2.5 py-1.5 text-[11px] font-semibold rounded-md border border-gray-700 bg-gray-800 hover:bg-gray-700 disabled:opacity-40"
                  >
                    {projectGalleryAllVisibleSelected ? 'Desmarcar pagina' : 'Selecionar pagina'}
                  </button>
                  <button
                    type="button"
                    onClick={clearProjectGallerySelection}
                    disabled={!projectGalleryHasSelection}
                    className="px-2.5 py-1.5 text-[11px] font-semibold rounded-md border border-gray-700 bg-gray-800 hover:bg-gray-700 disabled:opacity-40"
                  >
                    Limpar selecao
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteSelectedProjectsFromGallery()}
                    disabled={!projectGalleryHasSelection || isDeletingProject}
                    className="px-2.5 py-1.5 text-[11px] font-semibold rounded-md border border-red-600/60 bg-red-900/30 text-red-200 hover:bg-red-900/50 disabled:opacity-40"
                  >
                    {isDeletingProject
                      ? 'Excluindo...'
                      : `Excluir selecionados (${projectGallerySelectionCount})`}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">
                {projectGalleryPageProjects.map((project) => {
                  const projectTitleLabel = getProjectTitleLabel(project.id, project.title);
                  const projectMeta = projectGalleryMetaById[project.id];
                  const projectThumbnailUrl = projectMeta?.thumbnailUrl || '';
                  const projectSceneCount = projectMeta?.sceneCount ?? 0;
                  const isSelected = projectGallerySelectedIds.has(project.id);
                  const isCurrentProject = project.id === currentProjectId;
                  const isRenamingProject = project.id === projectRenameId;
                  const isCardMenuOpen = project.id === projectCardMenuId;
                  const isCardLoading = project.id === projectActionProjectId;
                  const isPreviewLoading = !!projectGalleryLoadingById[project.id];
                  const statusLabel = getProjectStatusLabel(project.status);
                  const updatedAtLabel = formatProjectUpdatedAtLabel(project.updatedAt);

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
                        onClick={() => void handleLoadProjectFromGallery(project.id)}
                        disabled={isCardLoading || isDeletingProject}
                        className="w-full text-left disabled:opacity-50"
                      >
                        <div className="aspect-video bg-gray-900 border-b border-gray-800 overflow-hidden relative">
                          {projectThumbnailUrl ? (
                            <img
                              src={projectThumbnailUrl}
                              alt={projectTitleLabel}
                              className="w-full h-full object-cover"
                              loading="lazy"
                            />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-gray-800 to-gray-900 text-gray-400 text-[11px] px-2 text-center">
                              {isPreviewLoading ? 'Carregando miniatura...' : 'Sem miniatura'}
                            </div>
                          )}
                          <span className="absolute top-2 left-2 px-2 py-0.5 rounded-md text-[10px] font-bold bg-black/70 text-white border border-white/20">
                            {statusLabel}
                          </span>
                          <button
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation();
                              toggleProjectSelectionInGallery(project.id);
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
                          {isCardLoading && (
                            <span className="absolute inset-0 bg-black/40 flex items-center justify-center">
                              <Loader2 className="w-4 h-4 animate-spin text-white" />
                            </span>
                          )}
                        </div>
                      </button>

                      <div className="p-2.5 space-y-2">
                        <div className="flex items-start gap-2">
                          <div className="min-w-0 flex-1">
                            {isRenamingProject ? (
                              <div className="space-y-2">
                                <input
                                  type="text"
                                  value={projectRenameInput}
                                  onChange={(event) => setProjectRenameInput(event.target.value)}
                                  onKeyDown={(event) => {
                                    if (event.key === 'Enter') {
                                      event.preventDefault();
                                      void handleSaveProjectRenameFromGallery(project.id);
                                    }
                                    if (event.key === 'Escape') {
                                      handleCancelProjectRenameFromGallery();
                                    }
                                  }}
                                  className="w-full bg-gray-900 border border-gray-700 rounded-md px-2 py-1 text-xs text-white"
                                  autoFocus
                                />
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => void handleSaveProjectRenameFromGallery(project.id)}
                                    disabled={isSavingProjectTitle || isDeletingProject}
                                    className="h-7 w-7 inline-flex items-center justify-center rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40"
                                    title="Salvar nome"
                                  >
                                    <Check className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={handleCancelProjectRenameFromGallery}
                                    disabled={isSavingProjectTitle}
                                    className="h-7 w-7 inline-flex items-center justify-center rounded-md bg-gray-700 hover:bg-gray-600 disabled:opacity-40"
                                    title="Cancelar"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <>
                                <p className="text-xs font-semibold text-white truncate">{projectTitleLabel}</p>
                                <p className="text-[11px] text-gray-400">
                                  {projectSceneCount} {projectSceneCount === 1 ? 'cena' : 'cenas'}
                                </p>
                                {updatedAtLabel && (
                                  <p className="text-[10px] text-gray-500">Atualizado em {updatedAtLabel}</p>
                                )}
                              </>
                            )}
                          </div>

                          <div className="relative">
                            <button
                              type="button"
                              onClick={(event) => {
                                if (isRenamingProject) return;
                                openProjectActionsMenu(event, project.id);
                              }}
                              disabled={isRenamingProject || isCardLoading || isDeletingProject}
                              className="h-7 w-7 inline-flex items-center justify-center rounded-md border border-gray-700 bg-gray-900 text-gray-200 hover:text-white disabled:opacity-40"
                              title="Acoes"
                            >
                              <MoreHorizontal className="w-3.5 h-3.5" />
                            </button>

                            {isCardMenuOpen && (
                              <div
                                className={`absolute right-0 ${
                                  projectCardMenuPlacement === 'up' ? 'bottom-8' : 'top-8'
                                } w-44 rounded-lg border border-gray-700 bg-gray-900 shadow-xl overflow-hidden z-50 hidden sm:block`}
                              >
                                <button
                                  type="button"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    void handleLoadProjectFromGallery(project.id);
                                  }}
                                  className="w-full px-3 py-2 text-left text-xs text-gray-200 hover:bg-gray-800 inline-flex items-center gap-2"
                                >
                                  <FolderOpen className="w-3.5 h-3.5" />
                                  Carregar
                                </button>
                                <button
                                  type="button"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    handleStartProjectRenameFromGallery(project);
                                  }}
                                  className="w-full px-3 py-2 text-left text-xs text-gray-200 hover:bg-gray-800 inline-flex items-center gap-2"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                  Renomear
                                </button>
                                <button
                                  type="button"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    void handleDeleteProjectFromGallery(project.id);
                                  }}
                                  className="w-full px-3 py-2 text-left text-xs text-red-300 hover:bg-red-900/40 inline-flex items-center gap-2"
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

              {projectGalleryTotalPages > 1 && (
                <div className="pt-1 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <p className="text-[11px] text-gray-500">
                    Itens por pagina: {PROJECT_GALLERY_PAGE_SIZE}
                  </p>
                  <div className="inline-flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setProjectGalleryPage((prev) => Math.max(1, prev - 1))}
                      disabled={projectGalleryCurrentPage <= 1}
                      className="px-3 py-1.5 text-xs font-semibold rounded-md border border-gray-700 bg-gray-800 hover:bg-gray-700 disabled:opacity-40"
                    >
                      Anterior
                    </button>
                    <span className="text-xs text-gray-300 min-w-[96px] text-center">
                      {projectGalleryCurrentPage}/{projectGalleryTotalPages}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setProjectGalleryPage((prev) =>
                          Math.min(projectGalleryTotalPages, prev + 1)
                        )
                      }
                      disabled={projectGalleryCurrentPage >= projectGalleryTotalPages}
                      className="px-3 py-1.5 text-xs font-semibold rounded-md border border-gray-700 bg-gray-800 hover:bg-gray-700 disabled:opacity-40"
                    >
                      Proxima
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {mobileProjectActionProject && (
          <div
            className="fixed inset-0 z-[95] sm:hidden"
            onMouseDown={(event) => {
              if (event.target !== event.currentTarget) return;
              setMobileProjectActionId(null);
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
                onClick={() => void handleLoadProjectFromGallery(mobileProjectActionProject.id)}
                className="w-full px-3 py-2.5 text-left text-sm text-gray-100 rounded-lg border border-gray-700 bg-gray-800 hover:bg-gray-700 inline-flex items-center gap-2"
              >
                <FolderOpen className="w-4 h-4" />
                Carregar
              </button>
              <button
                type="button"
                onClick={() => handleStartProjectRenameFromGallery(mobileProjectActionProject)}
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
                onClick={() => setMobileProjectActionId(null)}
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

  if (pageMode === 'editor') {
    return (
      <div className="min-h-screen bg-gray-900 text-white font-sans">
        <header className="fixed top-0 left-0 right-0 z-50 bg-gray-900/95 border-b border-gray-800 backdrop-blur">
          <div className="w-full max-w-[1500px] mx-auto px-3 lg:px-4 h-16 flex items-center gap-3 lg:gap-4">
            <div className="shrink-0 flex items-center gap-2.5">
              <div className="w-8 h-8 bg-gradient-to-br from-indigo-500 to-purple-600 rounded-lg flex items-center justify-center shadow-lg shadow-indigo-500/20">
                <Video className="w-4 h-4 text-white" />
              </div>
              <p className="hidden sm:block text-xs font-black tracking-wider uppercase text-gray-200">
                StoryFlow AI
              </p>
            </div>

            <div className="min-w-0 flex-1 flex items-center gap-2">
              {isEditingProjectTitle ? (
                <div className="min-w-0 flex items-center gap-2 flex-1">
                  <input
                    type="text"
                    value={projectTitleInput}
                    onChange={(e) => setProjectTitleInput(e.target.value)}
                    placeholder={currentProjectId ? `Projeto ${currentProjectId.slice(0, 8)}` : 'Nome do projeto'}
                    disabled={!currentProjectId || isDeletingProject || isSavingProjectTitle}
                    className="w-full bg-gray-950 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-white disabled:opacity-50"
                  />
                  <button
                    type="button"
                    onClick={handleSaveProjectTitle}
                    disabled={!currentProjectId || isDeletingProject || isSavingProjectTitle}
                    className="h-8 w-8 inline-flex items-center justify-center text-xs font-bold bg-indigo-600 hover:bg-indigo-500 rounded-lg disabled:opacity-40"
                    title="Salvar nome"
                  >
                    <Check className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={handleCancelProjectTitleEdit}
                    disabled={isSavingProjectTitle}
                    className="h-8 w-8 inline-flex items-center justify-center text-xs font-bold bg-gray-700 hover:bg-gray-600 rounded-lg disabled:opacity-40"
                    title="Cancelar edição"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              ) : (
                <>
                  <div className="min-w-0 max-w-[240px] xl:max-w-[340px]">
                    <p className="text-sm font-semibold text-white truncate">{currentProjectTitle}</p>
                  </div>
                  <button
                    type="button"
                    onClick={handleStartProjectTitleEdit}
                    disabled={isDeletingProject || isSavingProjectTitle}
                    className="ml-2 h-8 w-8 inline-flex items-center justify-center rounded-md border border-indigo-500/40 text-indigo-300 hover:text-white hover:bg-indigo-600/30 disabled:opacity-40"
                    title={currentProjectId ? 'Editar nome do projeto' : 'Selecione um projeto para editar'}
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={openProjectGallery}
                disabled={isProjectsLoading}
                className="h-9 px-2.5 inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 text-indigo-200 hover:text-white hover:bg-indigo-600/20 disabled:opacity-40"
                title="Abrir galeria de projetos"
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span className="text-xs font-semibold">Projetos</span>
              </button>

              {onGoHub && (
                <button
                  type="button"
                  onClick={onGoHub}
                  className="h-9 px-2.5 inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 text-cyan-200 hover:text-white hover:bg-cyan-600/20"
                  title="Voltar ao Hub (Shift+H)"
                >
                  <Home className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline text-xs font-semibold">Hub</span>
                </button>
              )}

              <select
                className="min-w-[180px] max-w-[320px] bg-gray-950 border border-gray-700 rounded-lg px-3 py-2 text-xs text-white"
                onChange={(e) => handleProjectDropdownSelect(e.target.value)}
                value={currentProjectId || ''}
                disabled={isProjectsLoading}
              >
                <option value={NEW_PROJECT_OPTION_VALUE}>+ Novo Projeto</option>
                <option value="">
                  {isProjectsLoading ? 'Carregando projetos...' : 'Selecione um projeto'}
                </option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {getProjectTitleLabel(project.id, project.title)} - {project.status}
                  </option>
                ))}
              </select>
            </div>

            <div className="shrink-0 flex items-center gap-2">
              <select
                value={videoResolution}
                onChange={(e) => setVideoResolution(e.target.value as '720p' | '1080p')}
                disabled={isAnyActionInProgress}
                className="bg-gray-950 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-white"
              >
                <option value="720p">720p</option>
                <option value="1080p">1080p</option>
              </select>
              <button
                type="button"
                onClick={handleGenerateVideo}
                disabled={scenes.length === 0 || isAnyActionInProgress}
                className="px-3 py-1.5 text-xs font-bold bg-blue-600 hover:bg-blue-500 rounded-lg text-white disabled:opacity-40"
              >
                {isRenderingVideo ? `${renderProgress}%` : renderActionButtonLabel}
              </button>
              <button
                type="button"
                onClick={() => refreshProjects()}
                className="px-2.5 py-1.5 text-xs font-bold bg-gray-700 hover:bg-gray-600 rounded-lg"
              >
                Atualizar
              </button>
              <button
                type="button"
                onClick={handleDeleteCurrentProject}
                disabled={!currentProjectId || isDeletingProject}
                className="px-2.5 py-1.5 text-xs font-bold bg-red-700 hover:bg-red-600 rounded-lg disabled:opacity-40"
              >
                {isDeletingProject ? 'Excluindo...' : 'Excluir'}
              </button>
              <div className="relative" ref={userMenuRef}>
                <button
                  type="button"
                  onClick={() => setIsUserMenuOpen((prev) => !prev)}
                  className="h-9 w-9 rounded-full border border-gray-600 bg-gray-700 overflow-hidden inline-flex items-center justify-center"
                  title={displayName}
                >
                  {user?.avatarUrl ? (
                    <img src={user.avatarUrl} alt="Avatar" className="w-full h-full object-cover" />
                  ) : (
                    <User className="w-4 h-4 text-gray-200" />
                  )}
                </button>

                {isUserMenuOpen && (
                  <div className="absolute right-0 mt-2 w-44 rounded-xl border border-gray-700 bg-gray-900 shadow-2xl overflow-hidden z-50">
                    <button
                      type="button"
                      onClick={() => {
                        setIsUserMenuOpen(false);
                        onOpenAccount?.();
                      }}
                      className="w-full text-left px-3 py-2 text-xs text-gray-200 hover:bg-gray-800"
                    >
                      Minha conta
                    </button>
                    {user?.role === 'ADMIN' && (
                      <button
                        type="button"
                        onClick={() => {
                          setIsUserMenuOpen(false);
                          navigate('/admin');
                        }}
                        className="w-full text-left px-3 py-2 text-xs text-gray-200 hover:bg-gray-800"
                      >
                        Painel Admin
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleLogout}
                      className="w-full text-left px-3 py-2 text-xs text-red-300 hover:bg-red-900/30 inline-flex items-center gap-2"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      Sair
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </header>

        {shouldShowApiKeysCta && (
          <section className="fixed top-16 left-0 right-0 z-40 bg-amber-900/20 border-b border-amber-500/40 px-4 py-2">
            <div className="w-full max-w-[1500px] mx-auto flex flex-col md:flex-row md:items-center md:justify-between gap-2">
              <div>
                <p className="text-xs font-bold text-amber-200">Configuração de chaves incompleta</p>
                <p className="text-[11px] text-amber-100/90">
                  {generationBlockedMessage}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onOpenSettings?.()}
                className="px-3 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-gray-900 text-xs font-black"
              >
                Configurar Chaves API
              </button>
            </div>
          </section>
        )}

        {showNoGoogleEconomyWarning && (
          <section className="fixed top-16 left-0 right-0 z-40 bg-blue-900/20 border-b border-blue-500/40 px-4 py-2">
            <div className="w-full max-w-[1500px] mx-auto flex flex-col md:flex-row md:items-center md:justify-between gap-2">
              <div>
                <p className="text-xs font-bold text-blue-200">Modo Econômico ativo</p>
                <p className="text-[11px] text-blue-100/90">
                  Sem Google, referências de personagem serão ignoradas.
                </p>
              </div>
              <button
                type="button"
                onClick={() => onOpenSettings?.()}
                className="px-3 py-2 rounded-lg bg-blue-500 hover:bg-blue-400 text-gray-900 text-xs font-black"
              >
                Gerenciar Chaves
              </button>
            </div>
          </section>
        )}

        <main className={`w-full max-w-[1500px] mx-auto px-3 lg:px-4 pb-8 ${editorMainTopPadding}`}>
          {error && (
            <div className="mb-4 text-center p-4 bg-red-900/20 border border-red-500 rounded-lg">
              <h3 className="text-lg font-semibold text-red-400">Ocorreu um Erro</h3>
              <p className="mt-1 text-sm text-red-300">{error}</p>
            </div>
          )}

          {isLoading ? (
            <div className="bg-gray-800/50 border border-gray-700 rounded-xl p-8 text-center text-sm text-gray-300">
              {loadingMessage || 'Carregando projeto...'}
            </div>
          ) : scenes.length === 0 ? (
            <div className="bg-gray-800/50 border border-gray-700 rounded-xl p-8 text-center">
              {hasNoProjects ? (
                <>
                  <p className="text-lg font-semibold text-gray-200">Nenhum projeto encontrado.</p>
                  <p className="mt-2 text-sm text-gray-400">
                    Crie um novo projeto para começar a configurar seu storyboard.
                  </p>
                  <button
                    type="button"
                    onClick={handleOpenCreateProjectFromEmptyState}
                    className="mt-4 px-4 py-2 text-sm font-bold rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white"
                  >
                    + Novo Projeto
                  </button>
                </>
              ) : (
                <>
                  <p className="text-lg font-semibold text-gray-200">Nenhuma cena para editar.</p>
                  <p className="mt-2 text-sm text-gray-400">
                    Gere um storyboard na página de configuração para abrir o editor completo.
                  </p>
                </>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-[280px_minmax(0,1fr)_minmax(0,1.15fr)] gap-4 lg:gap-5">
              <aside>
                <div className="bg-gray-800/60 border border-gray-700 rounded-xl p-3 max-h-[calc(100vh-13rem)] overflow-y-auto">
                  <p className="text-[11px] uppercase tracking-wider text-gray-500 font-bold mb-2">
                    Cenas
                  </p>
                  <div className="space-y-2">
                    {scenes.map((scene) => {
                      const isActive = activeScene?.sceneNumber === scene.sceneNumber;
                      return (
                        <div
                          key={scene.sceneNumber}
                          ref={(element) => {
                            sceneItemRefs.current[scene.sceneNumber] = element;
                          }}
                          onClick={() => setActiveSceneNumber(scene.sceneNumber)}
                          className={`group rounded-xl border border-l-4 p-2.5 cursor-pointer transition-all duration-200 ease-in-out ${
                            isActive
                              ? 'border-indigo-400 border-l-indigo-400 bg-indigo-500/18 shadow-[0_0_0_1px_rgba(99,102,241,0.2)]'
                              : 'border-gray-700 border-l-transparent bg-gray-900/50 hover:bg-gray-800/70 hover:border-gray-600 hover:border-l-indigo-500/70'
                          }`}
                        >
                          <div className="flex items-center gap-2.5">
                            <div
                              className={`relative shrink-0 w-[68px] h-[40px] overflow-hidden rounded-md border transition-all duration-200 ease-in-out ${
                                isActive
                                  ? 'border-indigo-400/70 scale-[1.08] shadow-[0_8px_18px_rgba(79,70,229,0.25)]'
                                  : 'border-gray-700 group-hover:border-indigo-400/60 group-hover:scale-[1.03]'
                              }`}
                            >
                              {typeof scene.imageUrl === 'string' && scene.imageUrl.trim() ? (
                                <img
                                  src={scene.imageUrl}
                                  alt={`Thumbnail cena ${scene.sceneNumber}`}
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <div className="w-full h-full flex items-center justify-center bg-gray-900 text-[9px] uppercase tracking-wide text-gray-500 font-semibold">
                                  Sem imagem
                                </div>
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <p
                                className={`text-sm truncate transition-colors duration-200 ease-in-out ${
                                  isActive
                                    ? 'text-white font-bold'
                                    : 'text-gray-100 font-semibold group-hover:text-white'
                                }`}
                              >
                                Cena {scene.sceneNumber}
                              </p>
                              <p
                                className={`text-[11px] transition-colors duration-200 ease-in-out ${
                                  isActive ? 'text-indigo-200/90 font-medium' : 'text-gray-400'
                                }`}
                              >
                                {scene.duration}
                              </p>
                              <div className="mt-1">
                                <button
                                  type="button"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    if (isAnyActionInProgress) return;
                                    const currentEffect = normalizeClipMotionEffect(scene.motionEffect);
                                    handleSetSceneMotionEffect(
                                      scene.sceneNumber,
                                      getNextClipMotionEffect(currentEffect)
                                    );
                                  }}
                                  disabled={isAnyActionInProgress}
                                  title="Clique para alternar entre Sem efeito e Ken Burns clássico"
                                  className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold transition ${
                                    normalizeClipMotionEffect(scene.motionEffect) === 'ken_burns_classic'
                                      ? 'border-blue-400/40 bg-blue-500/10 text-blue-200 hover:bg-blue-500/20'
                                      : 'border-gray-600 bg-gray-700/40 text-gray-200 hover:bg-gray-700/70'
                                  } disabled:opacity-50`}
                                >
                                  {getClipMotionEffectLabel(
                                    normalizeClipMotionEffect(scene.motionEffect)
                                  )}
                                </button>
                              </div>
                            </div>
                            <input
                              type="checkbox"
                              checked={selectedScenes.has(scene.sceneNumber)}
                              onClick={(event) => event.stopPropagation()}
                              onChange={() => handleSceneSelection(scene.sceneNumber)}
                              className="h-4 w-4 rounded text-indigo-500 bg-gray-900 border-gray-600"
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </aside>

              <section className="space-y-3">
                <div className="bg-gray-900/55 border border-gray-700 rounded-xl px-3 py-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-gray-300">
                  <span className="font-semibold text-white">{scenes.length} Cenas</span>
                  <span className="text-gray-600">|</span>
                  <span>{formatDurationLabel(totalDurationSeconds)}</span>
                  <span className="text-gray-600">|</span>
                  <span>{videoResolution}</span>
                  <span className="text-gray-600">|</span>
                  <span className="text-emerald-300">Storyboard Gerado</span>
                </div>
                <div className="bg-gray-800/60 border border-gray-700 rounded-xl p-2 flex gap-2">
                  <button
                    type="button"
                    onClick={() => setEditorTab('content')}
                    className={`flex-1 px-3 py-2 rounded-lg text-xs font-bold uppercase tracking-wider ${
                      editorTab === 'content'
                        ? 'bg-indigo-600 text-white'
                        : 'bg-gray-900/60 text-gray-300 hover:bg-gray-800'
                    }`}
                  >
                    Conteúdo
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditorTab('motion')}
                    className={`flex-1 px-3 py-2 rounded-lg text-xs font-bold uppercase tracking-wider ${
                      editorTab === 'motion'
                        ? 'bg-indigo-600 text-white'
                        : 'bg-gray-900/60 text-gray-300 hover:bg-gray-800'
                    }`}
                  >
                    Movimento
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditorTab('advanced')}
                    className={`flex-1 px-3 py-2 rounded-lg text-xs font-bold uppercase tracking-wider ${
                      editorTab === 'advanced'
                        ? 'bg-indigo-600 text-white'
                        : 'bg-gray-900/60 text-gray-300 hover:bg-gray-800'
                    }`}
                  >
                    Avançado
                  </button>
                </div>

                {editorTab === 'content' && activeScene && (
                  <div className="bg-gray-800/60 border border-gray-700 rounded-xl p-4 space-y-4">
                    <div className="flex items-center justify-between">
                      <h3 className="text-lg font-semibold text-white">Cena {activeScene.sceneNumber}</h3>
                      <span className="text-xs text-gray-400">{activeScene.duration}</span>
                    </div>

                    <div>
                      <p className="text-[11px] uppercase tracking-wider text-gray-500 font-bold mb-1">Narração</p>
                      <p className="text-sm text-gray-300 bg-gray-900/60 border border-gray-700 rounded-lg p-3">
                        {activeScene.narration}
                      </p>
                    </div>

                    <div>
                      <p className="text-[11px] uppercase tracking-wider text-gray-500 font-bold mb-1">
                        Prompt Visual
                      </p>
                      <textarea
                        rows={6}
                        value={editorPrompt}
                        onChange={(event) => setEditorPrompt(event.target.value)}
                        className="w-full bg-gray-950 border border-gray-700 rounded-lg p-3 text-sm text-gray-200 resize-y"
                      />
                    </div>

                    <input
                      type="file"
                      accept="image/*"
                      ref={editorUploadInputRef}
                      onChange={handleEditorUploadChange}
                      className="hidden"
                    />

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={handleEditorSavePrompt}
                        className="px-4 py-2 text-xs font-bold rounded-lg bg-gray-700 hover:bg-gray-600"
                      >
                        Salvar Texto
                      </button>
                      <button
                        type="button"
                        onClick={handleEditorRegenerate}
                        disabled={activeScene.isRegenerating || isAnyActionInProgress}
                        className="px-4 py-2 text-xs font-bold rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40"
                      >
                        {activeScene.isRegenerating ? 'Gerando...' : 'Regenerar Cena'}
                      </button>
                      <button
                        type="button"
                        onClick={handleEditorUploadClick}
                        className="px-4 py-2 text-xs font-bold rounded-lg bg-gray-700 hover:bg-gray-600"
                      >
                        Upload Imagem
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteSceneImage(activeScene.sceneNumber)}
                        className="px-4 py-2 text-xs font-bold rounded-lg bg-red-700 hover:bg-red-600"
                      >
                        Excluir Imagem
                      </button>
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-gray-700">
                      <button
                        type="button"
                        onClick={goToPreviousScene}
                        disabled={activeScene.sceneNumber === scenes[0]?.sceneNumber}
                        className="px-3 py-2 text-xs font-bold rounded-lg bg-gray-700 hover:bg-gray-600 disabled:opacity-30"
                      >
                        Cena Anterior
                      </button>
                      <button
                        type="button"
                        onClick={goToNextScene}
                        disabled={activeScene.sceneNumber === scenes[scenes.length - 1]?.sceneNumber}
                        className="px-3 py-2 text-xs font-bold rounded-lg bg-gray-700 hover:bg-gray-600 disabled:opacity-30"
                      >
                        Próxima Cena
                      </button>
                    </div>
                  </div>
                )}

                {editorTab === 'motion' && (
                  <div className="bg-gray-800/60 border border-gray-700 rounded-xl p-4 space-y-3">
                    <h3 className="text-lg font-semibold text-white">Movimento</h3>
                    <p className="text-sm text-gray-300">
                      Defina o movimento de câmera por cena para o render de vídeo.
                    </p>
                    {activeScene ? (
                      <>
                        <div className="bg-gray-900/60 border border-gray-700 rounded-lg p-3 text-xs text-gray-300">
                          Cena ativa: <strong>{activeScene.sceneNumber}</strong> | Movimento atual:{' '}
                          <strong>{getClipMotionEffectLabel(activeSceneMotionEffect)}</strong>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {CLIP_MOTION_EFFECT_OPTIONS.map((option) => {
                            const isSelected = activeSceneMotionEffect === option.value;
                            return (
                              <button
                                key={option.value}
                                type="button"
                                onClick={() => handleSetActiveSceneMotionEffect(option.value)}
                                className={`text-left rounded-lg border px-3 py-3 transition ${
                                  isSelected
                                    ? 'border-blue-400 bg-blue-500/15'
                                    : 'border-gray-700 bg-gray-900/60 hover:bg-gray-800'
                                }`}
                              >
                                <p className="text-xs font-bold text-white flex items-center gap-2">
                                  <span>{option.label}</span>
                                  {option.badge && (
                                    <span className="inline-flex items-center rounded-full border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-black tracking-wide text-amber-200">
                                      {option.badge}
                                    </span>
                                  )}
                                </p>
                                <p className="mt-1 text-[11px] text-gray-400">{option.description}</p>
                              </button>
                            );
                          })}
                        </div>

                        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-100">
                          <p className="font-semibold">
                            Observação: o efeito automático Ken Burns clássico está em fase beta no
                            sistema.
                          </p>
                          <p className="mt-1 text-amber-100/90">
                            Para resultado mais eficiente, renderize o vídeo sem efeito, baixe os clipes
                            e aplique combinações/efeitos no CapCut.
                          </p>
                        </div>

                        <div className="pt-2 border-t border-gray-700/80 space-y-2">
                          <p className="text-[11px] uppercase tracking-wide text-gray-400 font-semibold">
                            Aplicar em lote
                          </p>
                          <div className="flex flex-wrap gap-2">
                            {CLIP_MOTION_EFFECT_OPTIONS.map((option) => (
                              <button
                                key={`all-${option.value}`}
                                type="button"
                                onClick={() => handleApplyMotionEffectToAllScenes(option.value)}
                                className="px-3 py-2 text-xs font-bold rounded-lg bg-gray-700 hover:bg-gray-600"
                              >
                                Aplicar {option.label} em todas
                              </button>
                            ))}
                          </div>
                        </div>
                      </>
                    ) : (
                      <div className="bg-gray-900/60 border border-gray-700 rounded-lg p-3 text-xs text-gray-300">
                        Selecione uma cena para configurar o movimento.
                      </div>
                    )}
                  </div>
                )}

                {editorTab === 'advanced' && (
                  <div className="bg-gray-800/60 border border-gray-700 rounded-xl p-4 space-y-4">
                    <h3 className="text-lg font-semibold text-white">Avançado</h3>

                    <div className="space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <label className="text-[11px] uppercase tracking-wide text-gray-400 font-semibold flex items-center">
                          Saída de render
                        </label>
                        <select
                          value={videoRenderOutputMode}
                          onChange={(e) =>
                            setVideoRenderOutputMode(e.target.value as VideoRenderOutputMode)
                          }
                          disabled={isAnyActionInProgress}
                          className="h-10 px-3 text-xs font-semibold rounded-lg bg-gray-900 border border-gray-700 text-gray-100 disabled:opacity-40"
                        >
                          {VIDEO_RENDER_OUTPUT_MODE_OPTIONS.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <p className="text-[11px] text-gray-400 -mt-1">
                        {
                          VIDEO_RENDER_OUTPUT_MODE_OPTIONS.find(
                            (option) => option.value === videoRenderOutputMode
                          )?.description
                        }
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={handleGenerateVideo}
                          disabled={isAnyActionInProgress}
                          className="w-full h-10 px-3 text-xs font-bold rounded-lg bg-blue-600 hover:bg-blue-500 text-white shadow-[0_0_0_1px_rgba(59,130,246,0.35)] disabled:opacity-40"
                        >
                          {renderActionButtonLabel}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDownloadZip(selectedScenes.size ? selectedScenes : undefined)}
                          disabled={isAnyActionInProgress}
                          className="w-full h-10 px-3 text-xs font-bold rounded-lg bg-green-700 hover:bg-green-600 text-white shadow-[0_0_0_1px_rgba(34,197,94,0.25)] disabled:opacity-40"
                        >
                          Baixar Imagens (ZIP)
                        </button>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 border-t border-gray-700/70">
                        <button
                          type="button"
                          onClick={handleRegenerateSelected}
                          disabled={selectedScenes.size === 0 || isAnyActionInProgress}
                          className="w-full h-10 px-3 text-xs font-bold rounded-lg border border-indigo-500/40 bg-indigo-500/10 text-indigo-200 hover:bg-indigo-500/20 disabled:opacity-40"
                        >
                          Regenerar Seleção
                        </button>
                        <button
                          type="button"
                          onClick={handleSelectAll}
                          className="w-full h-10 px-3 text-xs font-bold rounded-lg border border-gray-600/70 bg-transparent text-gray-300 hover:bg-gray-800/70 hover:text-white"
                        >
                          {selectedScenes.size === scenes.length ? 'Limpar Seleção' : 'Selecionar Todas'}
                        </button>
                      </div>
                    </div>

                    {isRenderingVideo && (
                      <div className="bg-gray-900 border border-blue-500/30 rounded-lg p-3">
                        <div className="flex justify-between text-xs mb-1">
                          <span className="text-blue-300 font-semibold">{renderProgressTitle}</span>
                          <span className="text-white">{renderProgress}%</span>
                        </div>
                        <div className="w-full h-2 bg-gray-700 rounded-full overflow-hidden">
                          <div
                            className="h-2 bg-gradient-to-r from-blue-600 to-purple-600"
                            style={{ width: `${renderProgress}%` }}
                          />
                        </div>
                        <p className="mt-2 text-[11px] text-gray-400">{renderingMessage}</p>
                      </div>
                    )}

                    {isZipping && (
                      <div className="bg-gray-900 border border-green-500/30 rounded-lg p-3">
                        <div className="flex justify-between text-xs mb-1">
                          <span className="text-green-300 font-semibold">Compactando ZIP</span>
                          <span className="text-white">{zipProgress}%</span>
                        </div>
                        <div className="w-full h-2 bg-gray-700 rounded-full overflow-hidden">
                          <div
                            className="h-2 bg-gradient-to-r from-green-600 to-emerald-600"
                            style={{ width: `${zipProgress}%` }}
                          />
                        </div>
                      </div>
                    )}

                    {hasRenderedMedia && (
                      <div className="flex flex-wrap gap-2">
                        {videoUrl && (
                          <a
                            href={videoUrl}
                            download={videoFilename || 'storyboard.mp4'}
                            className="px-3 py-2 text-xs font-bold rounded-lg bg-purple-700 hover:bg-purple-600"
                          >
                            Baixar Vídeo Final
                          </a>
                        )}
                        {clipsZipUrl && (
                          <a
                            href={clipsZipUrl}
                            download={clipsZipFilename || 'storyboard_clips.zip'}
                            className="px-3 py-2 text-xs font-bold rounded-lg bg-amber-700 hover:bg-amber-600 text-white"
                          >
                            Baixar Clipes por Cena
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={clearVideoPreview}
                          className="px-3 py-2 text-xs font-bold rounded-lg bg-gray-700 hover:bg-gray-600"
                        >
                          Novo Render
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </section>

              <aside>
                <div className="bg-gray-950/75 border border-indigo-500/20 rounded-2xl p-4 shadow-[0_24px_60px_rgba(2,6,23,0.55)] ring-1 ring-white/5 lg:sticky lg:top-32">
                  <p className="text-[11px] uppercase tracking-wider text-gray-500 font-bold mb-2">
                    Preview
                  </p>
                  {activeScene ? (
                    <div className="space-y-3">
                      <div className="rounded-2xl overflow-hidden border border-gray-700/80 bg-gray-900 shadow-[0_18px_48px_rgba(15,23,42,0.45)]">
                        {activeSceneImageUrl ? (
                          <img
                            key={`${activeScene.sceneNumber}:${activeSceneImageUrl}`}
                            src={activeSceneImageUrl}
                            alt={`Preview da cena ${activeScene.sceneNumber}`}
                            className="w-full h-auto object-cover transition-opacity duration-200 ease-in-out opacity-100"
                          />
                        ) : (
                          <div className="w-full min-h-[220px] flex flex-col items-center justify-center text-sm text-gray-400 bg-gray-900/80 px-4 py-6 gap-3">
                            <p className="text-center text-gray-300">Imagem ainda não disponível para esta cena.</p>
                            <button
                              type="button"
                              onClick={handleGenerateImageForActiveScene}
                              disabled={activeScene.isRegenerating || isAnyActionInProgress}
                              className="px-4 py-2 text-xs font-bold rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-40"
                            >
                              {activeScene.isRegenerating ? 'Gerando...' : 'Gerar imagem'}
                            </button>
                          </div>
                        )}
                      </div>
                      <div className="bg-gray-900/80 border border-gray-700/80 rounded-xl p-3">
                        <p className="text-sm font-semibold text-white">Cena {activeScene.sceneNumber}</p>
                        <p className="text-xs text-gray-400 mt-1">{activeScene.duration}</p>
                      </div>
                    </div>
                  ) : (
                    <p className="text-sm text-gray-400">Selecione uma cena na barra lateral.</p>
                  )}
                </div>
              </aside>
            </div>
          )}
        </main>

        {projectGalleryModal}
        {createProjectModal}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-900 text-white font-sans">
      <main className="container mx-auto p-4 md:p-8 space-y-8">
        {shouldShowApiKeysCta && (
          <section className="bg-amber-900/20 border border-amber-500/40 rounded-xl px-4 py-3 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
            <div>
              <p className="text-sm font-bold text-amber-200">Configuração de chaves incompleta</p>
              <p className="text-xs text-amber-100/90">
                {generationBlockedMessage}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onOpenSettings?.()}
              className="px-3 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-gray-900 text-xs font-black"
            >
              Configurar Chaves API
            </button>
          </section>
        )}

        <section className="bg-gray-800/50 p-4 rounded-lg border border-gray-700">
          <div className="flex flex-col md:flex-row md:items-center gap-3">
            <div className="flex-1">
              <p className="text-[11px] uppercase tracking-wider text-gray-500 font-bold">Projeto Atual</p>
              <div className="mt-1 flex items-center gap-2">
                <p className="text-sm font-semibold text-white truncate">{currentProjectTitle}</p>
                <button
                  type="button"
                  onClick={handleStartProjectTitleEdit}
                  disabled={isDeletingProject || isSavingProjectTitle}
                  className="p-1.5 rounded-md border border-indigo-500/40 text-indigo-300 hover:text-white hover:bg-indigo-600/30 disabled:opacity-40"
                  title={currentProjectId ? 'Editar nome do projeto' : 'Selecione um projeto para editar'}
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
              </div>
              {isEditingProjectTitle && (
                <div className="mt-2 flex gap-2">
                  <input
                    type="text"
                    value={projectTitleInput}
                    onChange={(e) => setProjectTitleInput(e.target.value)}
                    placeholder={currentProjectId ? `Projeto ${currentProjectId.slice(0, 8)}` : 'Nome do projeto'}
                    disabled={!currentProjectId || isDeletingProject || isSavingProjectTitle}
                    className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-xs text-white disabled:opacity-50"
                  />
                  <button
                    type="button"
                    onClick={handleSaveProjectTitle}
                    disabled={!currentProjectId || isDeletingProject || isSavingProjectTitle}
                    className="px-3 py-2 text-xs font-bold bg-indigo-600 hover:bg-indigo-500 rounded-lg disabled:opacity-40"
                    title="Salvar nome"
                  >
                    <Check className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={handleCancelProjectTitleEdit}
                    disabled={isSavingProjectTitle}
                    className="px-3 py-2 text-xs font-bold bg-gray-700 hover:bg-gray-600 rounded-lg disabled:opacity-40"
                    title="Cancelar edição"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}
              {currentProjectId ? (
                <p className="mt-1 text-[11px] text-gray-500">
                  Se deixar vazio, o sistema usa automaticamente: Projeto {currentProjectId.slice(0, 8)}
                </p>
              ) : (
                <p className="mt-1 text-[11px] text-gray-500">
                  Selecione um projeto existente para poder alterar o nome.
                </p>
              )}
            </div>

            <div className="flex-1">
              <button
                type="button"
                onClick={openProjectGallery}
                disabled={isProjectsLoading}
                className="mb-2 px-3 py-2 text-xs font-bold rounded-lg border border-indigo-500/40 text-indigo-200 hover:text-white hover:bg-indigo-600/20 disabled:opacity-40 inline-flex items-center gap-1.5"
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                Abrir galeria de projetos
              </button>
              <select
                className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white"
                onChange={(e) => handleProjectDropdownSelect(e.target.value)}
                value={currentProjectId || ''}
                disabled={isProjectsLoading}
              >
                <option value={NEW_PROJECT_OPTION_VALUE}>+ Novo Projeto</option>
                <option value="">
                  {isProjectsLoading ? 'Carregando projetos...' : 'Selecione um projeto'}
                </option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {getProjectTitleLabel(project.id, project.title)} - {project.status}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => refreshProjects()}
                className="px-3 py-2 text-xs font-bold bg-gray-700 hover:bg-gray-600 rounded-lg"
              >
                Atualizar
              </button>
              <button
                type="button"
                onClick={handleDeleteCurrentProject}
                disabled={!currentProjectId || isDeletingProject}
                className="px-3 py-2 text-xs font-bold bg-red-700 hover:bg-red-600 rounded-lg disabled:opacity-40"
              >
                {isDeletingProject ? 'Excluindo...' : 'Excluir'}
              </button>
            </div>
          </div>

        </section>

        {hasNoProjects && (
          <section className="bg-gray-800/40 border border-dashed border-indigo-500/40 rounded-lg p-5 text-center">
            <p className="text-sm font-semibold text-white">Nenhum projeto disponível.</p>
            <p className="mt-1 text-xs text-gray-400">
              Crie um novo projeto para começar a configuração.
            </p>
            <button
              type="button"
              onClick={handleOpenCreateProjectFromEmptyState}
              className="mt-3 px-4 py-2 text-xs font-bold rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white"
            >
              + Novo Projeto
            </button>
          </section>
        )}

        <InputForm
          onSubmit={handleGenerate}
          isLoading={isLoading}
          layoutMode={pageMode}
          imageGenerationMode={imageGenerationMode}
          onImageGenerationModeChange={setImageGenerationMode}
          isEconomyModeAvailable={hasTogetherApiKey}
          isCheckingApiKey={isCheckingApiKey}
          canGenerateStoryboard={canStartStoryboardGeneration || isLoading || hasStoryboardReady}
          generationBlockedMessage={generationBlockedMessage}
          onOpenSettings={onOpenSettings}
          showNoGoogleEconomyWarning={showNoGoogleEconomyWarning}
        />

        <SceneDisplay
          scenes={scenes}
          isLoading={isLoading}
          loadingMessage={loadingMessage}
          error={error}
          onRegenerateScene={handleRegenerateScene}
          selectedScenes={selectedScenes}
          onSceneSelection={handleSceneSelection}
          onDeleteSceneImage={handleDeleteSceneImage}
          onUpdateSceneImage={handleUpdateSceneImage}
        />

        {!isLoading && scenes.length > 0 && (
          <div className="space-y-6">
             {selectedScenes.size > 0 && (
                 <div className="bg-gray-800/80 p-4 rounded-lg shadow-xl border border-indigo-500 sticky bottom-4 z-20 backdrop-blur-md">
                    <div className="flex flex-wrap justify-between items-center gap-4">
                        <p className="text-lg font-semibold">
                            {selectedScenes.size} cena(s) selecionada(s)
                        </p>
                        <div className="flex flex-wrap gap-2">
                            <button onClick={handleSelectAll} className="px-4 py-2 text-xs bg-gray-700 rounded hover:bg-gray-600">
                                {selectedScenes.size === scenes.length ? 'Limpar' : 'Todas'}
                            </button>
                            <button onClick={() => handleDownloadZip(selectedScenes)} disabled={isAnyActionInProgress} className="px-4 py-2 text-xs bg-green-600 rounded hover:bg-green-700">Baixar Imagens</button>
                             <button onClick={handleRegenerateSelected} disabled={isAnyActionInProgress} className="px-4 py-2 text-xs bg-indigo-600 rounded hover:bg-indigo-700">Regenerar</button>
                        </div>
                    </div>
                </div>
            )}

            <div className="bg-gray-800/50 p-6 rounded-lg shadow-md border border-gray-700 space-y-6">
                <h2 className="text-xl font-semibold text-center text-gray-300">Conclusão e Exportação</h2>
            
                {/* Export Section with Progress Bars */}
                <div className="max-w-3xl mx-auto space-y-6">
                    
                    {/* ZIP Generation UI */}
                    {isZipping ? (
                        <div className="bg-gray-900 p-6 rounded-xl border border-green-500/30 shadow-lg">
                            <div className="flex justify-between items-center mb-2">
                                <span className="text-green-400 font-bold animate-pulse">Preparando Arquivo ZIP...</span>
                                <span className="text-white font-mono">{zipProgress}%</span>
                            </div>
                            <div className="w-full bg-gray-700 rounded-full h-4 overflow-hidden mb-3">
                                <div 
                                    className="bg-gradient-to-r from-green-500 to-emerald-600 h-4 rounded-full transition-all duration-300 ease-out shadow-[0_0_15px_rgba(16,185,129,0.5)]" 
                                    style={{ width: `${zipProgress}%` }}
                                >
                                    <div className="w-full h-full opacity-30 bg-[length:20px_20px] bg-[linear-gradient(45deg,rgba(255,255,255,0.15)_25%,transparent_25%,transparent_50%,rgba(255,255,255,0.15)_50%,rgba(255,255,255,0.15)_75%,transparent_75%,transparent)] animate-stripes"></div>
                                </div>
                            </div>
                            <p className="text-xs text-gray-400 text-center font-mono">
                                {zipProgress < 50 ? 'Baixando imagens...' : 'Compactando arquivo...'}
                            </p>
                        </div>
                    ) : null}

                    {/* Video Generation UI */}
                    {isRenderingVideo ? (
                        <div className="bg-gray-900 p-6 rounded-xl border border-blue-500/30 shadow-lg">
                            <div className="flex justify-between items-center mb-2">
                                <span className="text-blue-400 font-bold animate-pulse">{renderProgressTitle}...</span>
                                <span className="text-white font-mono">{renderProgress}%</span>
                            </div>
                            <div className="w-full bg-gray-700 rounded-full h-4 overflow-hidden mb-3">
                                <div 
                                    className="bg-gradient-to-r from-blue-600 to-purple-600 h-4 rounded-full transition-all duration-300 ease-out shadow-[0_0_15px_rgba(59,130,246,0.5)]" 
                                    style={{ width: `${renderProgress}%` }}
                                >
                                    <div className="w-full h-full opacity-30 bg-[length:20px_20px] bg-[linear-gradient(45deg,rgba(255,255,255,0.15)_25%,transparent_25%,transparent_50%,rgba(255,255,255,0.15)_50%,rgba(255,255,255,0.15)_75%,transparent_75%,transparent)] animate-stripes"></div>
                                </div>
                            </div>
                            <p className="text-xs text-gray-400 text-center font-mono">{renderingMessage}</p>
                        </div>
                    ) : null}


                    {/* Action Buttons (Only show if not processing) */}
                    {!isZipping && !isRenderingVideo && (
                         <div className="flex flex-wrap justify-center items-center gap-4">
                             {/* Botão de Download ZIP */}
                             <button
                                onClick={() => handleDownloadZip()}
                                disabled={isAnyActionInProgress}
                                className="inline-flex items-center px-6 py-3 text-lg font-semibold text-white bg-green-600 rounded-md hover:bg-green-700 disabled:bg-gray-700 disabled:opacity-50 transition-all shadow-lg hover:shadow-green-900/20"
                              >
                                📥 Baixar Imagens (ZIP)
                              </button>

                            {/* Controles de Vídeo */}
                            {!hasRenderedMedia ? (
                                <div className="flex items-center bg-gray-900 p-1 rounded-lg border border-gray-600">
                                    <select 
                                        value={videoResolution} 
                                        onChange={(e) => setVideoResolution(e.target.value as '720p' | '1080p')}
                                        className="bg-transparent text-white text-sm font-semibold px-3 py-2 outline-none cursor-pointer hover:text-blue-400 transition-colors"
                                    >
                                        <option value="720p">HD 720p</option>
                                        <option value="1080p">FHD 1080p</option>
                                    </select>
                                    <div className="w-px h-6 bg-gray-600 mx-1"></div>
                                    <button
                                        onClick={handleGenerateVideo}
                                        disabled={isAnyActionInProgress}
                                        className="px-6 py-2 text-lg font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-md transition-all shadow-lg hover:shadow-blue-900/20 disabled:opacity-50"
                                    >
                                        🎬 {renderActionButtonLabel}
                                    </button>
                                </div>
                            ) : (
                                <div className="flex gap-3">
                                    {videoUrl && (
                                      <a
                                        href={videoUrl}
                                        download={videoFilename || 'storyboard.mp4'}
                                        className="inline-flex items-center px-6 py-3 text-lg font-semibold text-white bg-purple-600 rounded-md hover:bg-purple-700 shadow-lg transition-all animate-bounce-short"
                                      >
                                        📥 Baixar Vídeo Final
                                      </a>
                                    )}
                                    {clipsZipUrl && (
                                      <a
                                        href={clipsZipUrl}
                                        download={clipsZipFilename || 'storyboard_clips.zip'}
                                        className="inline-flex items-center px-6 py-3 text-lg font-semibold text-white bg-amber-600 rounded-md hover:bg-amber-700 shadow-lg transition-all"
                                      >
                                        📦 Baixar Clipes por Cena
                                      </a>
                                    )}
                                    <button
                                        onClick={clearVideoPreview}
                                        className="px-4 py-3 bg-gray-700 hover:bg-gray-600 rounded-md text-white font-semibold transition-all"
                                    >
                                        ↺ Novo Render
                                    </button>
                                </div>
                            )}
                         </div>
                    )}
                </div>

                <div className="text-center space-y-2">
                     {isSrtSource && !isRenderingVideo && !hasRenderedMedia && (
                        <p className="text-xs text-gray-500">Sincronização: <strong>Legenda SRT</strong></p>
                    )}
                     {audioUrl && !isRenderingVideo && !hasRenderedMedia && (
                        <p className="text-xs text-green-400">Sincronização: <strong>Áudio Detectado</strong> (A duração das cenas será ajustada automaticamente)</p>
                    )}
                </div>
            </div>
          </div>
        )}
      </main>
      <footer className="text-center py-4 text-gray-500 text-sm">
        <div className="text-center text-xs text-gray-500 mt-6">
  Desenvolvido por{' '}
  <a
    href="https://masterinfotech.com.br/"
    target="_blank"
    rel="noopener noreferrer"
    className="text-indigo-400 hover:text-indigo-300 font-semibold"
  >
    MasterInfotech
  </a>
</div>
      </footer>
      {projectGalleryModal}
      {createProjectModal}
       <style>{`
        @keyframes stripes {
            from { background-position: 40px 0; }
            to { background-position: 0 0; }
        }
        .animate-stripes {
            animation: stripes 1s linear infinite;
        }
        .animate-bounce-short {
            animation: bounce-short 1s;
        }
        @keyframes bounce-short {
            0%, 100% { transform: translateY(0); }
            50% { transform: translateY(-5px); }
        }
      `}</style>
    </div>
  );
}
