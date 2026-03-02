import { useEffect, useMemo, useState } from 'react';
import type React from 'react';

export type ProjectGallerySortMode =
  | 'updated_desc'
  | 'updated_asc'
  | 'title_asc'
  | 'title_desc'
  | 'created_desc';
export type ProjectGalleryMenuPlacement = 'up' | 'down';
export type ProjectGalleryStatusFilter<TStatus extends string> = 'ALL' | TStatus;

type ProjectGalleryBase<TStatus extends string> = {
  id: string;
  title?: string | null;
  status: TStatus;
  createdAt?: string | null;
  updatedAt?: string | null;
};

type UseProjectGalleryStateOptions<TStatus extends string, TProject extends ProjectGalleryBase<TStatus>> = {
  projects: TProject[];
  pageSize?: number;
  initialSortMode?: ProjectGallerySortMode;
  initialStatusFilter?: ProjectGalleryStatusFilter<TStatus>;
  getProjectTitleLabel?: (project: TProject) => string;
  getProjectStatusLabel?: (status: TStatus) => string;
};

export function useProjectGalleryState<
  TStatus extends string,
  TProject extends ProjectGalleryBase<TStatus>
>({
  projects,
  pageSize = 20,
  initialSortMode = 'updated_desc',
  initialStatusFilter = 'ALL',
  getProjectTitleLabel,
  getProjectStatusLabel,
}: UseProjectGalleryStateOptions<TStatus, TProject>) {
  const [searchTerm, setSearchTermState] = useState('');
  const [statusFilter, setStatusFilterState] =
    useState<ProjectGalleryStatusFilter<TStatus>>(initialStatusFilter);
  const [sortMode, setSortModeState] = useState<ProjectGallerySortMode>(initialSortMode);
  const [page, setPage] = useState(1);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [menuProjectId, setMenuProjectId] = useState<string | null>(null);
  const [menuPlacement, setMenuPlacement] = useState<ProjectGalleryMenuPlacement>('down');
  const [mobileActionProjectId, setMobileActionProjectId] = useState<string | null>(null);

  const resolveProjectTitleLabel = (project: TProject) => {
    if (getProjectTitleLabel) return getProjectTitleLabel(project);
    if (project.title?.trim()) return project.title.trim();
    const shortId = project.id.slice(0, 8);
    return `Projeto ${shortId}`;
  };

  const resolveProjectStatusLabel = (status: TStatus) => {
    if (getProjectStatusLabel) return getProjectStatusLabel(status);
    return String(status);
  };

  const filteredProjects = useMemo(() => {
    const query = searchTerm.trim().toLowerCase();
    const filtered = projects.filter((project) => {
      if (statusFilter !== 'ALL' && project.status !== statusFilter) return false;

      if (!query) return true;
      const projectTitle = resolveProjectTitleLabel(project).toLowerCase();
      const projectId = project.id.toLowerCase();
      const projectStatus = resolveProjectStatusLabel(project.status).toLowerCase();

      return (
        projectTitle.includes(query) || projectId.includes(query) || projectStatus.includes(query)
      );
    });

    const toTimestamp = (value?: string | null) => {
      if (!value) return 0;
      const timestamp = new Date(value).getTime();
      return Number.isFinite(timestamp) ? timestamp : 0;
    };

    filtered.sort((a, b) => {
      switch (sortMode) {
        case 'updated_asc':
          return toTimestamp(a.updatedAt) - toTimestamp(b.updatedAt);
        case 'title_asc':
          return resolveProjectTitleLabel(a).localeCompare(resolveProjectTitleLabel(b), 'pt-BR', {
            sensitivity: 'base',
          });
        case 'title_desc':
          return resolveProjectTitleLabel(b).localeCompare(resolveProjectTitleLabel(a), 'pt-BR', {
            sensitivity: 'base',
          });
        case 'created_desc':
          return toTimestamp(b.createdAt) - toTimestamp(a.createdAt);
        case 'updated_desc':
        default:
          return toTimestamp(b.updatedAt) - toTimestamp(a.updatedAt);
      }
    });

    return filtered;
  }, [projects, searchTerm, statusFilter, sortMode, getProjectTitleLabel, getProjectStatusLabel]);

  const totalPages = Math.max(1, Math.ceil(filteredProjects.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pageStartIndex = (currentPage - 1) * pageSize;
  const pageProjects = filteredProjects.slice(pageStartIndex, pageStartIndex + pageSize);
  const visibleStart = filteredProjects.length === 0 ? 0 : pageStartIndex + 1;
  const visibleEnd = pageStartIndex + pageProjects.length;
  const visibleProjectIds = pageProjects.map((project) => project.id);
  const visibleProjectIdsKey = visibleProjectIds.join('|');

  const selectionCount = selectedIds.size;
  const pageSelectedCount = pageProjects.reduce(
    (count, project) => (selectedIds.has(project.id) ? count + 1 : count),
    0
  );
  const allVisibleSelected =
    pageProjects.length > 0 && pageSelectedCount === pageProjects.length;
  const hasSelection = selectionCount > 0;
  const hasActiveFilters = searchTerm.trim().length > 0 || statusFilter !== 'ALL';

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  useEffect(() => {
    const existingProjectIds = new Set(projects.map((project) => project.id));

    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set(Array.from(prev).filter((projectId) => existingProjectIds.has(projectId)));
      return next.size === prev.size ? prev : next;
    });

    setMenuProjectId((prev) => (prev && existingProjectIds.has(prev) ? prev : null));
    setMobileActionProjectId((prev) => (prev && existingProjectIds.has(prev) ? prev : null));
  }, [projects]);

  const setSearchTerm = (value: string) => {
    setSearchTermState(value);
    setPage(1);
  };

  const setStatusFilter = (value: ProjectGalleryStatusFilter<TStatus>) => {
    setStatusFilterState(value);
    setPage(1);
  };

  const setSortMode = (value: ProjectGallerySortMode) => {
    setSortModeState(value);
    setPage(1);
  };

  const clearFilters = () => {
    setSearchTermState('');
    setStatusFilterState('ALL');
    setSortModeState(initialSortMode);
    setPage(1);
  };

  const closeMenus = () => {
    setMenuProjectId(null);
    setMenuPlacement('down');
    setMobileActionProjectId(null);
  };

  const openProjectActionsMenu = (
    event: React.MouseEvent<HTMLButtonElement>,
    projectId: string
  ) => {
    event.stopPropagation();

    const isMobileViewport = window.matchMedia('(max-width: 639px)').matches;
    if (isMobileViewport) {
      setMenuProjectId(null);
      setMobileActionProjectId(projectId);
      return;
    }

    const triggerRect = event.currentTarget.getBoundingClientRect();
    const estimatedMenuHeight = 132;
    const spaceBelow = window.innerHeight - triggerRect.bottom;
    const spaceAbove = triggerRect.top;
    const placement: ProjectGalleryMenuPlacement =
      spaceBelow < estimatedMenuHeight && spaceAbove > estimatedMenuHeight ? 'up' : 'down';

    setMobileActionProjectId(null);
    setMenuPlacement(placement);
    setMenuProjectId((prev) => (prev === projectId ? null : projectId));
  };

  const toggleProjectSelection = (projectId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  };

  const toggleSelectVisibleProjects = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const allSelected =
        visibleProjectIds.length > 0 && visibleProjectIds.every((projectId) => next.has(projectId));

      if (allSelected) {
        visibleProjectIds.forEach((projectId) => next.delete(projectId));
      } else {
        visibleProjectIds.forEach((projectId) => next.add(projectId));
      }
      return next;
    });
  };

  const clearSelection = () => {
    setSelectedIds(new Set());
  };

  const removeProjectsFromState = (projectIds: string[]) => {
    if (projectIds.length === 0) return;
    const idsSet = new Set(projectIds);
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set(prev);
      projectIds.forEach((projectId) => next.delete(projectId));
      return next;
    });
    setMenuProjectId((prev) => (prev && idsSet.has(prev) ? null : prev));
    setMobileActionProjectId((prev) => (prev && idsSet.has(prev) ? null : prev));
  };

  return {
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
    pageStartIndex,
    visibleStart,
    visibleEnd,
    visibleProjectIds,
    visibleProjectIdsKey,
    hasActiveFilters,
    selectedIds,
    setSelectedIds,
    clearSelection,
    selectionCount,
    pageSelectedCount,
    allVisibleSelected,
    hasSelection,
    toggleProjectSelection,
    toggleSelectVisibleProjects,
    removeProjectsFromState,
    menuProjectId,
    setMenuProjectId,
    menuPlacement,
    setMenuPlacement,
    mobileActionProjectId,
    setMobileActionProjectId,
    closeMenus,
    openProjectActionsMenu,
  };
}
