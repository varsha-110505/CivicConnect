# Architecture overview

## Components

- **React + Vite frontend:** role-aware dashboard, issue reporting, attachment previews, notification bell and Socket.IO client.
- **Express backend:** REST API, authentication/authorization middleware, controllers, services and PostgreSQL repositories.
- **PostgreSQL:** users, departments, categories, issues, assignments, attachments, issue history, escalation records and notifications.
- **RabbitMQ:** asynchronous AI jobs with a main queue, delayed retry queue and dead-letter queue.
- **FastAPI AI service:** text category classification, prototype priority estimation, duplicate similarity checks and Gemini image analysis.

## Issue lifecycle

The backend status workflow includes reporting, assignment, work in progress, resolution, verification, closure and reopening. Status changes are written to `issue_status_history`. Resolution completion requires at least one attachment classified as `RESOLUTION`.

## SLA escalation

Level 1 escalation is directed to department administrators. Level 2 is directed to system administrators after the configured delay from the corresponding Level 1 record. The default delay is 24 hours.

## Notification flow

The backend stores notification records in PostgreSQL and publishes a PostgreSQL notification event. The notification listener retrieves the stored record and emits it to the authenticated user's Socket.IO room.
