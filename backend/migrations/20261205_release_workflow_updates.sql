-- CivicConnect release workflow migration
-- Run against the existing CivicConnect PostgreSQL database.
-- This is an upgrade migration, not a complete initial schema.

BEGIN;

-- Classify citizen report uploads separately from officer resolution evidence.
ALTER TABLE public.issue_attachments
    ADD COLUMN IF NOT EXISTS attachment_type VARCHAR(20) NOT NULL DEFAULT 'REPORT';

-- Permit one escalation record per issue, escalation type and level.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'public.issue_escalations'::regclass
          AND conname = 'issue_escalations_issue_id_escalation_type_key'
    ) THEN
        ALTER TABLE public.issue_escalations
            DROP CONSTRAINT issue_escalations_issue_id_escalation_type_key;
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'public.issue_escalations'::regclass
          AND conname = 'issue_escalations_issue_type_level_key'
    ) THEN
        ALTER TABLE public.issue_escalations
            ADD CONSTRAINT issue_escalations_issue_type_level_key
            UNIQUE (issue_id, escalation_type, escalation_level);
    END IF;
END $$;

COMMIT;
