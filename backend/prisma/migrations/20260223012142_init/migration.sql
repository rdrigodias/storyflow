-- CreateEnum
CREATE TYPE "Plan" AS ENUM ('PLAN_30_DAYS', 'PLAN_3_MONTHS', 'PLAN_6_MONTHS', 'PLAN_1_YEAR');

-- CreateEnum
CREATE TYPE "Status" AS ENUM ('PENDING', 'ACTIVE', 'BANNED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('USER', 'ADMIN');

-- CreateEnum
CREATE TYPE "ProjectStatus" AS ENUM ('DRAFT', 'PROCESSING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "SceneMotionEffect" AS ENUM ('none', 'zoom_in', 'ken_burns_classic', 'organic', 'organic_v2');

-- CreateEnum
CREATE TYPE "ClipMotionEffect" AS ENUM ('none', 'ken_burns_classic');

-- CreateEnum
CREATE TYPE "ProcessingJobType" AS ENUM ('STORYBOARD_GENERATION', 'VIDEO_RENDER', 'BATCH_PROCESSING');

-- CreateEnum
CREATE TYPE "ProcessingJobStatus" AS ENUM ('QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "VideoClipAssetStatus" AS ENUM ('PENDING', 'PROCESSING', 'READY', 'FAILED');

-- CreateEnum
CREATE TYPE "VideoCompositionStatus" AS ENUM ('PENDING', 'PROCESSING', 'READY', 'FAILED');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "first_name" TEXT,
    "last_name" TEXT,
    "instagram" TEXT,
    "avatar_url" TEXT,
    "whatsapp" TEXT,
    "plan" "Plan" NOT NULL DEFAULT 'PLAN_30_DAYS',
    "status" "Status" NOT NULL DEFAULT 'PENDING',
    "role" "Role" NOT NULL DEFAULT 'USER',
    "expiresAt" TIMESTAMP(3),
    "google_api_key" TEXT,
    "together_api_key" TEXT,
    "openai_api_key" TEXT,
    "openai_model" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StoryboardProject" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT 'Projeto sem título',
    "status" "ProjectStatus" NOT NULL DEFAULT 'DRAFT',
    "motion_effect" "SceneMotionEffect" NOT NULL DEFAULT 'none',
    "inputJson" JSONB,
    "resultJson" JSONB,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StoryboardProject_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_versions" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "version_number" INTEGER NOT NULL,
    "snapshot_json" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,

    CONSTRAINT "project_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "processing_jobs" (
    "job_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "project_id" TEXT,
    "type" "ProcessingJobType" NOT NULL,
    "status" "ProcessingJobStatus" NOT NULL DEFAULT 'QUEUED',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "message" TEXT,
    "result" JSONB,
    "error" TEXT,
    "payload_json" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),

    CONSTRAINT "processing_jobs_pkey" PRIMARY KEY ("job_id")
);

-- CreateTable
CREATE TABLE "video_clip_assets" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "project_id" TEXT,
    "scene_number" INTEGER NOT NULL,
    "duration_seconds" DOUBLE PRECISION NOT NULL,
    "fps" INTEGER NOT NULL DEFAULT 25,
    "resolution" TEXT NOT NULL,
    "motion_effect" "ClipMotionEffect" NOT NULL DEFAULT 'none',
    "image_source_hash" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "status" "VideoClipAssetStatus" NOT NULL DEFAULT 'PENDING',
    "file_path" TEXT,
    "size_bytes" BIGINT,
    "render_ms" INTEGER,
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "video_clip_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "video_compositions" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "project_id" TEXT,
    "fps" INTEGER NOT NULL DEFAULT 25,
    "resolution" TEXT NOT NULL,
    "status" "VideoCompositionStatus" NOT NULL DEFAULT 'PENDING',
    "audio_hash" TEXT,
    "file_path" TEXT,
    "size_bytes" BIGINT,
    "duration_seconds" DOUBLE PRECISION,
    "render_ms" INTEGER,
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "video_compositions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "video_composition_items" (
    "id" TEXT NOT NULL,
    "composition_id" TEXT NOT NULL,
    "order_index" INTEGER NOT NULL,
    "clip_asset_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "video_composition_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "StoryboardProject_userId_updatedAt_idx" ON "StoryboardProject"("userId", "updatedAt");

-- CreateIndex
CREATE INDEX "project_versions_project_id_created_at_idx" ON "project_versions"("project_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "project_versions_project_id_version_number_key" ON "project_versions"("project_id", "version_number");

-- CreateIndex
CREATE INDEX "processing_jobs_user_id_created_at_idx" ON "processing_jobs"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "processing_jobs_project_id_created_at_idx" ON "processing_jobs"("project_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "video_clip_assets_fingerprint_key" ON "video_clip_assets"("fingerprint");

-- CreateIndex
CREATE INDEX "video_clip_assets_project_id_scene_number_idx" ON "video_clip_assets"("project_id", "scene_number");

-- CreateIndex
CREATE INDEX "video_clip_assets_status_updated_at_idx" ON "video_clip_assets"("status", "updated_at" DESC);

-- CreateIndex
CREATE INDEX "video_clip_assets_user_id_created_at_idx" ON "video_clip_assets"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "video_compositions_status_updated_at_idx" ON "video_compositions"("status", "updated_at" DESC);

-- CreateIndex
CREATE INDEX "video_compositions_user_id_created_at_idx" ON "video_compositions"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "video_compositions_project_id_created_at_idx" ON "video_compositions"("project_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "video_composition_items_clip_asset_id_idx" ON "video_composition_items"("clip_asset_id");

-- CreateIndex
CREATE UNIQUE INDEX "video_composition_items_composition_id_order_index_key" ON "video_composition_items"("composition_id", "order_index");

-- AddForeignKey
ALTER TABLE "StoryboardProject" ADD CONSTRAINT "StoryboardProject_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_versions" ADD CONSTRAINT "project_versions_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "StoryboardProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processing_jobs" ADD CONSTRAINT "processing_jobs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "processing_jobs" ADD CONSTRAINT "processing_jobs_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "StoryboardProject"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "video_clip_assets" ADD CONSTRAINT "video_clip_assets_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "video_clip_assets" ADD CONSTRAINT "video_clip_assets_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "StoryboardProject"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "video_compositions" ADD CONSTRAINT "video_compositions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "video_compositions" ADD CONSTRAINT "video_compositions_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "StoryboardProject"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "video_composition_items" ADD CONSTRAINT "video_composition_items_composition_id_fkey" FOREIGN KEY ("composition_id") REFERENCES "video_compositions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "video_composition_items" ADD CONSTRAINT "video_composition_items_clip_asset_id_fkey" FOREIGN KEY ("clip_asset_id") REFERENCES "video_clip_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
