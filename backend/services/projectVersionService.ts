import {
  Prisma,
  ProjectStatus,
  SceneMotionEffect,
  type StoryboardProject,
} from '@prisma/client';
import { prisma } from '../lib/prisma';
import { toPrismaNullableJson, toPrismaJson } from './jsonService';
import { DEFAULT_MOTION_EFFECT, normalizeSceneMotionEffect } from './motionEffect';

type TxClient = Prisma.TransactionClient;

const PROJECT_VERSION_LIMIT = Math.max(1, Number(process.env.PROJECT_VERSION_LIMIT || 20));
const PROJECT_TX_MAX_WAIT_MS = Math.max(
  1000,
  Number(process.env.PROJECT_TX_MAX_WAIT_MS || 10000)
);
const PROJECT_TX_TIMEOUT_MS = Math.max(
  5000,
  Number(process.env.PROJECT_TX_TIMEOUT_MS || 30000)
);

type SnapshotShape = {
  title: string;
  status: ProjectStatus;
  motionEffect: SceneMotionEffect;
  inputJson: unknown;
  resultJson: unknown;
  lastError: string | null;
};

function isUntitledProjectTitle(title?: string | null) {
  if (!title) return true;
  const normalized = title.trim().toLowerCase();
  return normalized === '' || normalized === 'projeto sem título' || normalized === 'projeto sem titulo';
}

function buildAutomaticProjectTitle(projectId: string) {
  return `Projeto ${projectId.slice(0, 8)}`;
}

function buildSnapshot(project: StoryboardProject): SnapshotShape {
  return {
    title: project.title,
    status: project.status,
    motionEffect: normalizeSceneMotionEffect(project.motionEffect, DEFAULT_MOTION_EFFECT),
    inputJson: project.inputJson,
    resultJson: project.resultJson,
    lastError: project.lastError,
  };
}

async function trimProjectVersions(tx: TxClient, projectId: string) {
  const staleVersions = await tx.projectVersion.findMany({
    where: { projectId },
    orderBy: { versionNumber: 'desc' },
    skip: PROJECT_VERSION_LIMIT,
    select: { id: true },
  });

  if (staleVersions.length === 0) return;

  await tx.projectVersion.deleteMany({
    where: {
      id: {
        in: staleVersions.map((item) => item.id),
      },
    },
  });
}

function snapshotSignature(snapshot: SnapshotShape | Prisma.JsonValue) {
  return JSON.stringify(snapshot ?? null);
}

export async function createProjectVersionTx(
  tx: TxClient,
  projectId: string,
  createdBy?: string | null,
  snapshotOverride?: SnapshotShape,
  forceCreate = false
) {
  await tx.$queryRaw`SELECT id FROM "StoryboardProject" WHERE id = ${projectId} FOR UPDATE`;

  const project = snapshotOverride
    ? null
    : await tx.storyboardProject.findUnique({ where: { id: projectId } });

  if (!snapshotOverride && !project) {
    throw new Error('Projeto não encontrado para versionamento.');
  }

  const snapshotToSave = snapshotOverride || buildSnapshot(project!);

  const latest = await tx.projectVersion.findFirst({
    where: { projectId },
    orderBy: { versionNumber: 'desc' },
    select: { versionNumber: true, snapshotJson: true },
  });

  if (!forceCreate && latest) {
    const lastSignature = snapshotSignature(latest.snapshotJson);
    const currentSignature = snapshotSignature(snapshotToSave);
    if (lastSignature === currentSignature) {
      return null;
    }
  }

  const versionNumber = (latest?.versionNumber || 0) + 1;

  const version = await tx.projectVersion.create({
    data: {
      projectId,
      versionNumber,
      snapshotJson: toPrismaJson(snapshotToSave),
      createdBy: createdBy || null,
    },
  });

  await trimProjectVersions(tx, projectId);
  return version;
}

async function runSerializableTransaction<T>(
  task: (tx: TxClient) => Promise<T>,
  retryCount = 3
): Promise<T> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= retryCount; attempt += 1) {
    try {
      return await prisma.$transaction(task, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: PROJECT_TX_MAX_WAIT_MS,
        timeout: PROJECT_TX_TIMEOUT_MS,
      });
    } catch (error: any) {
      lastError = error;
      const isRetryable =
        error?.code === 'P2002' ||
        error?.code === 'P2034' ||
        /Serialization|deadlock|concurrent/i.test(String(error?.message || ''));

      if (!isRetryable || attempt === retryCount) {
        throw error;
      }
    }
  }

  throw lastError;
}

export async function createProjectWithInitialVersion(
  data: Prisma.StoryboardProjectCreateInput,
  createdBy?: string | null
) {
  return runSerializableTransaction(async (tx) => {
    let project = await tx.storyboardProject.create({ data });

    if (isUntitledProjectTitle(project.title)) {
      project = await tx.storyboardProject.update({
        where: { id: project.id },
        data: {
          title: buildAutomaticProjectTitle(project.id),
        },
      });
    }

    await createProjectVersionTx(tx, project.id, createdBy, buildSnapshot(project));
    return project;
  });
}

export async function updateProjectWithVersion(
  projectId: string,
  data: Prisma.StoryboardProjectUpdateInput,
  createdBy?: string | null
) {
  return runSerializableTransaction(async (tx) => {
    const project = await tx.storyboardProject.update({
      where: { id: projectId },
      data,
    });

    await createProjectVersionTx(tx, project.id, createdBy, buildSnapshot(project));
    return project;
  });
}

export async function listProjectVersions(projectId: string) {
  return prisma.projectVersion.findMany({
    where: { projectId },
    orderBy: { versionNumber: 'desc' },
    select: {
      id: true,
      projectId: true,
      versionNumber: true,
      createdAt: true,
      createdBy: true,
    },
  });
}

export async function getProjectVersion(projectId: string, versionId: string) {
  return prisma.projectVersion.findFirst({
    where: { id: versionId, projectId },
    select: {
      id: true,
      projectId: true,
      versionNumber: true,
      snapshotJson: true,
      createdAt: true,
      createdBy: true,
    },
  });
}

export async function restoreProjectVersion(
  projectId: string,
  versionId: string,
  restoredBy?: string | null
) {
  return runSerializableTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "StoryboardProject" WHERE id = ${projectId} FOR UPDATE`;

    const version = await tx.projectVersion.findFirst({
      where: { id: versionId, projectId },
    });

    if (!version) {
      throw new Error('Versão do projeto não encontrada.');
    }

    const snapshot = (version.snapshotJson || {}) as Partial<SnapshotShape>;
    const snapshotTitle = typeof snapshot.title === 'string' ? snapshot.title : '';
    const restoredTitle = isUntitledProjectTitle(snapshotTitle)
      ? buildAutomaticProjectTitle(projectId)
      : snapshotTitle.trim();
    const restoredMotionEffect = normalizeSceneMotionEffect(snapshot.motionEffect, DEFAULT_MOTION_EFFECT);

    const restored = await tx.storyboardProject.update({
      where: { id: projectId },
      data: {
        title: restoredTitle,
        status: snapshot.status || ProjectStatus.DRAFT,
        motionEffect: restoredMotionEffect,
        inputJson: toPrismaNullableJson(snapshot.inputJson),
        resultJson: toPrismaNullableJson(snapshot.resultJson),
        lastError: snapshot.lastError ?? null,
      },
    });

    await createProjectVersionTx(
      tx,
      restored.id,
      restoredBy,
      buildSnapshot(restored),
      true
    );

    return {
      restored,
      version,
    };
  });
}
