<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://github.com/user-attachments/assets/0aa67016-6eaf-458a-adb2-6e31a0763ed6" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/drive/1f4uimU9d81xsvCEE6-GDQQIl_WcwsaK8

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Create frontend env from `.env.example` (or set `.env.local`) with `VITE_API_BASE`
3. Run the app:
   `npm run dev`

## Backend Local Setup

1. Start PostgreSQL (or run `docker compose up -d postgres`).
2. Create backend env from `backend/.env.example`.
3. Install backend deps:
   `cd backend && npm install`
4. Sync schema:
   `npm run prisma:push`
5. Run backend:
   `npm run dev`
6. (Optional, recomendado em produção) run worker separado:
   `npm run dev:worker`
7. Health checks:
   `GET /health` and `GET /ready`
8. Metrics endpoint:
   `GET /metrics`
9. Run backend integration tests:
   `cd backend && npm run test:integration`

## Production-like Docker Stack (API + Worker + Redis)

1. Build and start services:
   `docker compose up -d --build postgres redis backend worker`
2. Check health:
   `curl http://127.0.0.1:3001/health`
3. Follow queue logs:
   `docker compose logs -f worker`
4. Toggle mode with one command:
   `./scripts/stack-mode.sh bullmq`
5. NPM shortcut:
   `npm run stack:bullmq`

## Inline Docker Stack (Dev)

1. Start API + DB in inline mode (without worker):
   `docker compose -f docker-compose.yml -f docker-compose.inline.yml up -d --build postgres redis backend`
2. Check health:
   `curl http://127.0.0.1:3001/health`
   `queueMode` must be `inline`.
3. Toggle mode with one command:
   `./scripts/stack-mode.sh inline`
4. NPM shortcut:
   `npm run stack:inline`

## BYOK (Bring Your Own Key)

- O sistema não usa créditos internos nem limite por plano.
- Cada usuário configura sua própria chave Google AI Studio em `PUT /user/api-key`.
- Sem chave configurada, geração e regeneração retornam erro orientando o cadastro da chave.

## CI Checks

- `Backend Integration Tests`: `.github/workflows/backend-integration.yml`
- `Frontend Build`: `.github/workflows/frontend-build.yml`
- To enforce both checks on merge, configure branch protection rules in GitHub repository settings.

## Optimize Style Preview Assets

To regenerate lightweight `.webp` previews for style cards:

`npm run assets:optimize`

Behavior:
- Uses `.png` files from `src/assets` when available.
- If no `.png` exists in `src/assets`, it automatically falls back to the latest `_archive/original_png_*/src/assets`.
