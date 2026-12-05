# CivicConnect

CivicConnect is a role-based civic issue reporting and tracking platform. Citizens can report local issues with location and photos; administrators can route and monitor reports; field officers can work assigned issues and submit resolution evidence. The backend also includes SLA escalation, notifications and an asynchronous AI-processing worker.

## Repository layout

```text
CivicConnect/
├── ai-service/              # FastAPI classification, priority and image-analysis endpoints
├── backend/                 # Express API, PostgreSQL access, RabbitMQ workers
│   ├── migrations/          # Upgrade migrations for an existing database
│   └── src/                 # Controllers, repositories, services, routes and workers
├── frontend/                # React + Vite dashboard
├── docs/                    # Architecture and setup notes
├── .gitignore
└── README.md
```

## Main capabilities in this source tree

- JWT authentication and role-based access for citizens, field officers, department administrators and system administrators.
- Citizen issue reporting with location, category, severity and optional photo attachments.
- AI-assisted image analysis and text-based category prediction through the FastAPI service.
- Priority estimation using the prototype rule-based estimator in `ai-service/priority_model.py`.
- RabbitMQ-based asynchronous issue processing, including bounded retries and a dead-letter queue.
- Department routing and intelligent officer assignment.
- Potential duplicate detection and administrator review.
- Issue status history and role-aware status transitions.
- Resolution evidence uploads and citizen-facing attachment retrieval.
- SLA Level 1 and Level 2 escalations, PostgreSQL notification events and Socket.IO delivery.

> AI note: the text classifier is trained on starter examples in the source, and the priority estimator is rule-based. Their confidence values should not be described as validated real-world model accuracy.

## Prerequisites

- Node.js and npm
- Python 3.10 or newer
- PostgreSQL
- RabbitMQ
- A Gemini API key for Gemini image-analysis functionality

## Configuration

Copy the example environment files and fill in local values:

```powershell
Copy-Item backend/.env.example backend/.env
Copy-Item ai-service/.env.example ai-service/.env
Copy-Item frontend/.env.example frontend/.env
```

Use a strong, unique `JWT_SECRET`. Do not commit real `.env` files, API keys, passwords, uploaded report photos or database credentials.

## Database

The repository currently includes an **upgrade migration**, not a full initial PostgreSQL schema dump. Start with the existing CivicConnect database schema, then apply:

```text
backend/migrations/20261205_release_workflow_updates.sql
```

The migration adds `issue_attachments.attachment_type` and updates the uniqueness constraint on `issue_escalations` so response and resolution escalations can each have levels 1 and 2.

A complete fresh-install setup requires the authoritative initial schema and seed data for roles, categories, departments and other tables. Those are not included in this source archive.

## Run locally

### 1. Backend

```powershell
cd backend
npm ci
npm run dev
```

The Express API defaults to `http://localhost:5000`. The health endpoint is `http://localhost:5000/api/health`.

### 2. AI service

```powershell
cd ai-service
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn main:app --host 0.0.0.0 --port 8000 --reload
```

Image analysis requires `GEMINI_API_KEY`.

### 3. Frontend

```powershell
cd frontend
npm ci
npm run dev
```

The Vite development server defaults to `http://localhost:5173`. Configure `VITE_API_URL` and `VITE_SOCKET_URL` for non-local deployments.

## Important runtime settings

- `AI_MAX_RETRIES`: maximum retry count for an AI job (default 3).
- `AI_RETRY_DELAY_MS`: retry queue delay in milliseconds (default 30000).
- `SLA_LEVEL2_DELAY_HOURS`: delay from Level 1 to Level 2 escalation (default 24).
- `SLA_MONITOR_INTERVAL_MS`: SLA monitor interval in milliseconds (default 60000).
- `FRONTEND_URL`: comma-separated allowed frontend origins for Express and Socket.IO.

## Current limitations

- No full initial database schema or seed-data script is included in this archive.
- A distinct System Administrator dashboard and complete analytics views are still future work.
- Search, filtering and pagination are not fully implemented across all issue APIs.
- Automated unit/integration test coverage and CI workflows are not included.
- Dead-lettered RabbitMQ jobs are retained for inspection; an admin replay interface is not included.

## Security and deployment

This source archive is a development/review release candidate, not a claim of production readiness. Before public production deployment, configure HTTPS, secure secrets, production CORS origins, database backups, upload storage and retention, rate limiting, security headers, monitoring and automated tests.
