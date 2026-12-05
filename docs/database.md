# Database setup notes

This archive does not contain an authoritative full initial schema or seed dataset. Use the project's existing CivicConnect schema as the starting point. Apply `backend/migrations/20261205_release_workflow_updates.sql` after confirming the core tables `issue_attachments` and `issue_escalations` exist.

The migration is designed to be re-runnable for the two release changes. Keep a PostgreSQL backup before applying migrations to a database containing important records.
