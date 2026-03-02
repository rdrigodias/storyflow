# Backend

## Scripts

- `npm run dev`: run backend in development mode.
- `npm run dev:worker`: run worker in development mode.
- `npm run build`: compile TypeScript to `dist/`.
- `npm run worker`: run worker from `dist/`.
- `npm run debug:kenburns -- --input /path/image.png --effect organic_v2`: render repro for one motion effect.
- `npm run test:motion-effects -- --input /path/image.png`: smoke test (all effects, fps/duração/dup/drop).
- `npm run smoke:video -- --baseUrl https://api.seudominio.com --token <jwt>`: smoke E2E de render (`clips`, `legacy` e `outputMode`) com validação de downloads permitidos/bloqueados.
- `npm run test:integration`: run integration tests.
- `npm run prisma:push`: sync Prisma schema with the database.

## Prisma Migration Rollout

- Baseline em banco já existente (staging/prod): `npx prisma migrate resolve --applied 20260223012142_init`
- Deploy das migrations: `npx prisma migrate deploy`
- Verificação local segura: usar `DATABASE_URL` com schema isolado antes do deploy.

## Queue

- Production mode: set `REDIS_URL` and `JOB_QUEUE_MODE=bullmq`, then run API (`npm run dev`) and worker (`npm run dev:worker`) separately.
- Fallback mode: if Redis is not configured, queue runs in `inline` mode for local development only.
- Docker Compose (BullMQ/production-like): `docker compose up -d --build postgres redis backend worker`
- Docker Compose (inline/dev): `docker compose -f docker-compose.yml -f docker-compose.inline.yml up -d --build postgres redis backend`
- Quick toggle helper (repo root): `./scripts/stack-mode.sh inline|bullmq [--build]`
- NPM shortcuts (repo root): `npm run stack:status`, `npm run stack:inline`, `npm run stack:bullmq`
- In containerized split mode (`backend` + `worker`), keep `/tmp/storyflow-video-jobs` as shared volume between both services (already configured in this repo compose file).
- Queue diagnostics:
  - `docker compose logs -f worker`
  - `docker compose logs -f backend`

## BYOK

- Each user manages their own Google AI Studio key:
  - `PUT /user/api-key` to save/update.
  - `GET /user/api-key` to read the current key (for settings UI).
  - `DELETE /user/api-key` to remove it.
- User account:
  - `PUT /user/profile` to update first name, last name, instagram and avatar.
  - `POST /user/change-password` to update own password.
- Keys are encrypted at rest (`google_api_key`) and never stored in plain text.

## Admin

- `GET /admin/users?page=1&limit=80&q=email` list users with pagination and email search.
- `POST /admin/change-plan` update plan/status.
- `POST /admin/users/:userId/password` reset a user password.
- `DELETE /admin/users/:userId` delete a user and related data (except self-delete).

## Observability

- `GET /health`
- `GET /ready`
- `GET /metrics` (Prometheus format)

## HTTP Limits

- `BODY_LIMIT_MB` (default: `150`): request body limit in MB (Fastify `bodyLimit`), useful for large project payloads and long audio uploads in `/video/render/start`.

## Video Render Outputs

- `POST /video/render/start` accepts:
  - `outputMode=video_only` (default): expose final MP4.
  - `outputMode=clips_only`: expose ZIP with scene clips.
  - `outputMode=video_and_clips`: expose both.
- `GET /video/jobs/:jobId/result` returns legacy fields (`downloadPath`, `downloadUrl`) and new `outputs.video` / `outputs.clips`.
- `GET /video/jobs/:jobId/download`: download final MP4.
- `GET /video/jobs/:jobId/clips/download`: download ZIP with clips by scene (`scene-01.mp4`, ...).

## Ken Burns Debug

- `DEBUG_KEN_BURNS=true`: enable motion debug logs.
- `DEBUG_KEN_BURNS_JOB_ID=<job-id>`: restrict debug to one render job.
- `DEBUG_KEN_BURNS_SCENE_INDEX=0`: choose which scene index to log.
- `DEBUG_KEN_BURNS_SAMPLE_EVERY=5`: sample every N frames.
- `KEN_BURNS_ENABLE_GBLUR=true`: enable subtle anti-shimmer blur for classic/organic effects.
- `ORGANIC_V2_DEFAULT_GBLUR=true`: keep blur on by default for `organic_v2`.
- `MOTION_EFFECT_DEFAULT=none`: default motion effect for new renders/projects.
