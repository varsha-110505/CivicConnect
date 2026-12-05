
const pool = require("../config/db");

let monitorTimer = null;
let isRunning = false;


async function createEscalationNotifications(
    client,
    escalatedRows,
    escalationType,
    escalationLevel
) {
    const issueIds = [
        ...new Set(
            escalatedRows.map(row => Number(row.id))
        )
    ];

    if (issueIds.length === 0) return;

    const recipientRoleId = escalationLevel === 1 ? 3 : 4;

    const title = escalationLevel === 1
        ? "SLA Level 1 Escalation"
        : "SLA Level 2 Escalation";

    const message =
        `${escalationType.replace("_", " ")}: ` +
        `Issue requires administrator intervention. ` +
        `Escalation Level ${escalationLevel}.`;

    await client.query(
        `
        WITH inserted_notifications AS (
            INSERT INTO notifications (
                user_id,
                issue_id,
                type,
                title,
                message,
                metadata
            )
            SELECT
                u.id,
                i.id,
                'SLA_ESCALATION',
                $4,
                $5,
                jsonb_build_object(
                    'escalation_type', $3,
                    'escalation_level', $6,
                    'issue_id', i.id
                )
            FROM issues i
            JOIN users u
                ON u.role_id = $2
               AND (
                    $2 = 4
                    OR u.department_id = i.department_id
               )
            WHERE i.id = ANY($1::INTEGER[])
            RETURNING id, user_id
        )
        SELECT pg_notify(
            'civicconnect_notifications',
            json_build_object(
                'notification_id', id,
                'user_id', user_id
            )::TEXT
        )
        FROM inserted_notifications
        `,
        [
            issueIds,
            recipientRoleId,
            escalationType,
            title,
            message,
            escalationLevel
        ]
    );
}


const TERMINAL_STATUSES = [
    "RESOLVED",
    "VERIFIED",
    "CLOSED",
    "REJECTED",
    "DUPLICATE",
    "CANCELLED"
];

function getLevel2DelayHours() {
    const configured = Number(process.env.SLA_LEVEL2_DELAY_HOURS);
    return Number.isFinite(configured) && configured > 0
        ? configured
        : 24;
}

async function runSlaMonitorOnce() {
    if (isRunning) {
        return {
            skipped: true,
            reason: "Previous SLA check is still running"
        };
    }

    isRunning = true;

    let client;
    let transactionStarted = false;

    try {
        client = await pool.connect();

        await client.query("BEGIN");
        transactionStarted = true;

        // LEVEL 1: RESPONSE OVERDUE
        const responseLevel1 = await client.query(`
            WITH overdue_issues AS (
                SELECT i.id
                FROM issues i
                WHERE i.sla_first_response_at IS NULL
                  AND i.sla_response_breached_at IS NULL
                  AND i.sla_response_due_at <= CURRENT_TIMESTAMP
                  AND i.status NOT IN (
                      'IN_PROGRESS', 'RESOLVED', 'VERIFIED',
                      'CLOSED', 'REJECTED', 'DUPLICATE', 'CANCELLED'
                  )
                ORDER BY i.sla_response_due_at ASC
                LIMIT 100
                FOR UPDATE OF i SKIP LOCKED
            ),
            inserted_escalations AS (
                INSERT INTO issue_escalations (
                    issue_id,
                    escalation_type,
                    escalation_level,
                    escalated_to_role_id,
                    message
                )
                SELECT
                    id,
                    'RESPONSE_OVERDUE',
                    1,
                    3,
                    'First response SLA breached. Department admin review required.'
                FROM overdue_issues
                ON CONFLICT (
                    issue_id,
                    escalation_type,
                    escalation_level
                ) DO NOTHING
                RETURNING issue_id
            )
            UPDATE issues i
            SET
                sla_response_breached_at =
                    COALESCE(i.sla_response_breached_at, CURRENT_TIMESTAMP),
                sla_escalation_level = GREATEST(
                    COALESCE(i.sla_escalation_level, 0), 1
                ),
                sla_last_escalated_at = CURRENT_TIMESTAMP
            FROM inserted_escalations e
            WHERE i.id = e.issue_id
            RETURNING i.id
        `);

        // LEVEL 1: RESOLUTION OVERDUE
        const resolutionLevel1 = await client.query(`
            WITH overdue_issues AS (
                SELECT i.id
                FROM issues i
                WHERE i.sla_resolved_at IS NULL
                  AND i.sla_resolution_breached_at IS NULL
                  AND i.sla_resolution_due_at <= CURRENT_TIMESTAMP
                  AND i.status NOT IN (
                      'RESOLVED', 'VERIFIED', 'CLOSED',
                      'REJECTED', 'DUPLICATE', 'CANCELLED'
                  )
                ORDER BY i.sla_resolution_due_at ASC
                LIMIT 100
                FOR UPDATE OF i SKIP LOCKED
            ),
            inserted_escalations AS (
                INSERT INTO issue_escalations (
                    issue_id,
                    escalation_type,
                    escalation_level,
                    escalated_to_role_id,
                    message
                )
                SELECT
                    id,
                    'RESOLUTION_OVERDUE',
                    1,
                    3,
                    'Resolution SLA breached. Department admin review required.'
                FROM overdue_issues
                ON CONFLICT (
                    issue_id,
                    escalation_type,
                    escalation_level
                ) DO NOTHING
                RETURNING issue_id
            )
            UPDATE issues i
            SET
                sla_resolution_breached_at =
                    COALESCE(i.sla_resolution_breached_at, CURRENT_TIMESTAMP),
                sla_escalation_level = GREATEST(
                    COALESCE(i.sla_escalation_level, 0), 1
                ),
                sla_last_escalated_at = CURRENT_TIMESTAMP
            FROM inserted_escalations e
            WHERE i.id = e.issue_id
            RETURNING i.id
        `);

        const delayHours = getLevel2DelayHours();

        // LEVEL 2: RESPONSE OVERDUE
        const responseLevel2 = await client.query(`
            WITH eligible_issues AS (
                SELECT i.id
                FROM issue_escalations e
                JOIN issues i ON i.id = e.issue_id
                WHERE e.escalation_type = 'RESPONSE_OVERDUE'
                  AND e.escalation_level = 1
                  AND e.triggered_at <=
                      CURRENT_TIMESTAMP - ($1::INTEGER * INTERVAL '1 hour')
                  AND i.sla_first_response_at IS NULL
                  AND i.status NOT IN (
                      'IN_PROGRESS', 'RESOLVED', 'VERIFIED',
                      'CLOSED', 'REJECTED', 'DUPLICATE', 'CANCELLED'
                  )
                  AND NOT EXISTS (
                      SELECT 1
                      FROM issue_escalations e2
                      WHERE e2.issue_id = e.issue_id
                        AND e2.escalation_type = e.escalation_type
                        AND e2.escalation_level = 2
                  )
                ORDER BY e.triggered_at ASC
                LIMIT 100
                FOR UPDATE OF i SKIP LOCKED
            ),
            inserted_escalations AS (
                INSERT INTO issue_escalations (
                    issue_id,
                    escalation_type,
                    escalation_level,
                    escalated_to_role_id,
                    message
                )
                SELECT
                    id,
                    'RESPONSE_OVERDUE',
                    2,
                    4,
                    'First response remains overdue after Level 1 escalation. System administrator intervention required.'
                FROM eligible_issues
                ON CONFLICT (
                    issue_id,
                    escalation_type,
                    escalation_level
                ) DO NOTHING
                RETURNING issue_id
            )
            UPDATE issues i
            SET
                sla_escalation_level = GREATEST(
                    COALESCE(i.sla_escalation_level, 0), 2
                ),
                sla_last_escalated_at = CURRENT_TIMESTAMP
            FROM inserted_escalations e
            WHERE i.id = e.issue_id
            RETURNING i.id
        `, [delayHours]);

        // LEVEL 2: RESOLUTION OVERDUE
        const resolutionLevel2 = await client.query(`
            WITH eligible_issues AS (
                SELECT i.id
                FROM issue_escalations e
                JOIN issues i ON i.id = e.issue_id
                WHERE e.escalation_type = 'RESOLUTION_OVERDUE'
                  AND e.escalation_level = 1
                  AND e.triggered_at <=
                      CURRENT_TIMESTAMP - ($1::INTEGER * INTERVAL '1 hour')
                  AND i.sla_resolved_at IS NULL
                  AND i.status NOT IN (
                      'RESOLVED', 'VERIFIED', 'CLOSED',
                      'REJECTED', 'DUPLICATE', 'CANCELLED'
                  )
                  AND NOT EXISTS (
                      SELECT 1
                      FROM issue_escalations e2
                      WHERE e2.issue_id = e.issue_id
                        AND e2.escalation_type = e.escalation_type
                        AND e2.escalation_level = 2
                  )
                ORDER BY e.triggered_at ASC
                LIMIT 100
                FOR UPDATE OF i SKIP LOCKED
            ),
            inserted_escalations AS (
                INSERT INTO issue_escalations (
                    issue_id,
                    escalation_type,
                    escalation_level,
                    escalated_to_role_id,
                    message
                )
                SELECT
                    id,
                    'RESOLUTION_OVERDUE',
                    2,
                    4,
                    'Resolution remains overdue after Level 1 escalation. System administrator intervention required.'
                FROM eligible_issues
                ON CONFLICT (
                    issue_id,
                    escalation_type,
                    escalation_level
                ) DO NOTHING
                RETURNING issue_id
            )
            UPDATE issues i
            SET
                sla_escalation_level = GREATEST(
                    COALESCE(i.sla_escalation_level, 0), 2
                ),
                sla_last_escalated_at = CURRENT_TIMESTAMP
            FROM inserted_escalations e
            WHERE i.id = e.issue_id
            RETURNING i.id
        `, [delayHours]);

        
// Create and broadcast Level 1 notifications
await createEscalationNotifications(
    client,
    responseLevel1.rows,
    "RESPONSE_OVERDUE",
    1
);

await createEscalationNotifications(
    client,
    resolutionLevel1.rows,
    "RESOLUTION_OVERDUE",
    1
);

// Create and broadcast Level 2 notifications
await createEscalationNotifications(
    client,
    responseLevel2.rows,
    "RESPONSE_OVERDUE",
    2
);

await createEscalationNotifications(
    client,
    resolutionLevel2.rows,
    "RESOLUTION_OVERDUE",
    2
);

        await client.query("COMMIT");
        transactionStarted = false;

        const result = {
            responseLevel1: responseLevel1.rowCount,
            resolutionLevel1: resolutionLevel1.rowCount,
            responseLevel2: responseLevel2.rowCount,
            resolutionLevel2: resolutionLevel2.rowCount,
            level2DelayHours: delayHours
        };

        if (Object.entries(result)
            .some(([key, value]) =>
                key !== "level2DelayHours" && value > 0
            )) {
            console.log("[SLA Monitor] New escalations:", result);
        }

        return result;

    } catch (error) {
        if (client && transactionStarted) {
            await client.query("ROLLBACK").catch(() => {});
        }

        console.error("[SLA Monitor] Check failed:", error);
        throw error;

    } finally {
        if (client) client.release();
        isRunning = false;
    }
}

function startSlaMonitor() {
    if (monitorTimer) {
        console.log("[SLA Monitor] Already running.");
        return;
    }

    const configuredInterval = Number(
        process.env.SLA_MONITOR_INTERVAL_MS
    );

    const intervalMs = Math.max(
        Number.isFinite(configuredInterval) && configuredInterval > 0
            ? configuredInterval
            : 60000,
        15000
    );

    console.log(
        `[SLA Monitor] Started. Checking every ${intervalMs / 1000} seconds.`
    );

    console.log(
        `[SLA Monitor] Level 2 delay: ${getLevel2DelayHours()} hours.`
    );

    runSlaMonitorOnce().catch(() => {});

    monitorTimer = setInterval(() => {
        runSlaMonitorOnce().catch(() => {});
    }, intervalMs);
}

function stopSlaMonitor() {
    if (monitorTimer) {
        clearInterval(monitorTimer);
        monitorTimer = null;
        console.log("[SLA Monitor] Stopped.");
    }
}

module.exports = {
    startSlaMonitor,
    stopSlaMonitor,
    runSlaMonitorOnce
};
