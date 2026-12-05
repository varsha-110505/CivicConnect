const pool = require("../config/db");

// --------------------------------------------------
// CREATE ISSUE
// --------------------------------------------------

async function createIssue({
    title,
    description,
    categoryId,
    reportedBy,
    latitude,
    longitude,
    address,
    citizenSeverity
}) {
    const result = await pool.query(
        `
        INSERT INTO issues (
            title,
            description,
            category_id,
            reported_by,
            latitude,
            longitude,
            address,
            citizen_severity
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING
            id,
            title,
            description,
            category_id,
            reported_by,
            status,
            priority,
            latitude,
            longitude,
            address,
            citizen_severity,
            created_at,
            updated_at
        `,
        [
            title,
            description,
            categoryId,
            reportedBy,
            latitude,
            longitude,
            address,
            citizenSeverity
        ]
    );

    return result.rows[0];
}


// --------------------------------------------------
// GET CITIZEN'S ISSUES
// --------------------------------------------------

async function getIssuesByUser(userId) {
    const result = await pool.query(
        `
        SELECT
            i.id,
            i.title,
            i.description,
            i.category_id,
            c.name AS category_name,
            i.status,
            i.priority,
            i.latitude,
            i.longitude,
            i.address,
            i.citizen_severity,
            i.department_id,
            i.created_at,
            i.updated_at
        FROM issues i
        JOIN issue_categories c
            ON c.id = i.category_id
        WHERE i.reported_by = $1
        ORDER BY i.created_at DESC
        `,
        [userId]
    );

    return attachAttachmentsToIssues(result.rows);
}


// --------------------------------------------------
// GET OFFICER'S ASSIGNED ISSUES
// --------------------------------------------------

async function getAssignedIssues(officerId) {
    const result = await pool.query(
        `
        SELECT
            i.id,
            i.title,
            i.description,
            c.name AS category_name,
            i.status,
            i.priority,
            i.latitude,
            i.longitude,
            i.address,
            i.citizen_severity,
            i.department_id,
            i.created_at,
            i.updated_at,
            ia.assigned_at
        FROM issues i
        JOIN issue_categories c
            ON c.id = i.category_id
        JOIN LATERAL (
            SELECT
                officer_id,
                assigned_at
            FROM issue_assignments
            WHERE issue_id = i.id
            ORDER BY assigned_at DESC
            LIMIT 1
        ) ia ON TRUE
        WHERE ia.officer_id = $1
        ORDER BY
            CASE
                WHEN i.status IN ('RESOLVED', 'VERIFIED', 'CLOSED')
                    THEN 2
                ELSE 1
            END,
            CASE i.priority
                WHEN 'CRITICAL' THEN 1
                WHEN 'HIGH' THEN 2
                WHEN 'MEDIUM' THEN 3
                ELSE 4
            END,
            i.created_at ASC
        `,
        [officerId]
    );

    return attachAttachmentsToIssues(result.rows);
}



// --------------------------------------------------
// GET DEPARTMENT ISSUES
// --------------------------------------------------

async function getDepartmentIssues(departmentId) {
    const result = await pool.query(
        `
        SELECT
            i.id,
            i.title,
            i.description,
            c.name AS category_name,
            i.status,
            i.priority,
            i.latitude,
            i.longitude,
            i.address,
            i.citizen_severity,
            i.department_id,
            i.created_at,
            i.updated_at,
            u.name AS officer_name,
            ia.officer_id
        FROM issues i
        JOIN issue_categories c
            ON c.id = i.category_id
        LEFT JOIN LATERAL (
            SELECT
                officer_id,
                assigned_at
            FROM issue_assignments
            WHERE issue_id = i.id
              AND unassigned_at IS NULL
            ORDER BY assigned_at DESC
            LIMIT 1
        ) ia ON true
        LEFT JOIN users u
            ON u.id = ia.officer_id
        WHERE (
    $1::INTEGER IS NULL
    OR i.department_id = $1
)
        ORDER BY i.created_at DESC
        `,
        [departmentId]
    );

    return attachAttachmentsToIssues(result.rows);
}


// --------------------------------------------------
// GET SINGLE ISSUE
// --------------------------------------------------

async function getIssueById(issueId) {
    const result = await pool.query(
        `
        SELECT
            i.*,
            c.name AS category_name,
            d.name AS department_name
        FROM issues i
        LEFT JOIN issue_categories c
            ON c.id = i.category_id
        LEFT JOIN departments d
            ON d.id = i.department_id
        WHERE i.id = $1
        `,
        [issueId]
    );

    const issuesWithAttachments =
    await attachAttachmentsToIssues(result.rows);

    return issuesWithAttachments[0] || null;
}


// --------------------------------------------------
// GET OFFICER WORKLOAD
// --------------------------------------------------

async function getOfficerWorkload(departmentId) {
    const result = await pool.query(
        `
        SELECT
            u.id,
            u.name,
            u.email,
            u.department_id,
            COUNT(ia.id) AS active_issue_count
        FROM users u
        LEFT JOIN issue_assignments ia
            ON ia.officer_id = u.id
            AND ia.unassigned_at IS NULL
        WHERE u.role_id = 2
          AND u.department_id = $1
        GROUP BY
            u.id,
            u.name,
            u.email,
            u.department_id
        ORDER BY active_issue_count ASC, u.id ASC
        `,
        [departmentId]
    );

    return result.rows;
}


// --------------------------------------------------
// MANUAL ASSIGNMENT / REASSIGNMENT
// --------------------------------------------------

async function assignIssue(issueId, officerId, assignedBy) {
    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const issueResult = await client.query(
            `
            SELECT
                id,
                status,
                reported_by,
                department_id
            FROM issues
            WHERE id = $1
            FOR UPDATE
            `,
            [issueId]
        );

        if (issueResult.rows.length === 0) {
            throw new Error("ISSUE_NOT_FOUND");
        }

        const issue = issueResult.rows[0];

        if (
    ![
        "REPORTED",
        "UNDER_REVIEW",
        "ASSIGNED",
        "REOPENED"
    ].includes(issue.status)
) {
            throw new Error("INVALID_ISSUE_STATUS");
        }

        const officerResult = await client.query(
            `
            SELECT
                id,
                name,
                role_id,
                department_id
            FROM users
            WHERE id = $1
            `,
            [officerId]
        );

        if (officerResult.rows.length === 0) {
            throw new Error("OFFICER_NOT_FOUND");
        }

        const officer = officerResult.rows[0];

        if (officer.role_id !== 2) {
            throw new Error("USER_NOT_OFFICER");
        }

        if (officer.department_id === null) {
            throw new Error("OFFICER_HAS_NO_DEPARTMENT");
        }

        if (assignedBy) {
            const assignerResult = await client.query(
                `
                SELECT
                    id,
                    role_id,
                    department_id
                FROM users
                WHERE id = $1
                `,
                [assignedBy]
            );

            if (assignerResult.rows.length === 0) {
                throw new Error("ASSIGNER_NOT_FOUND");
            }

            const assigner = assignerResult.rows[0];

if (![3, 4].includes(assigner.role_id)) {
    throw new Error("NOT_AUTHORIZED_TO_ASSIGN");
}

// Department administrators cannot assign issues
// that already belong to another department.
if (
    assigner.role_id === 3 &&
    issue.department_id !== null &&
    Number(assigner.department_id) !== Number(issue.department_id)
) {
    throw new Error("ISSUE_DEPARTMENT_MISMATCH");
}

// Department administrators can only assign to
// officers belonging to their own department.
if (
    assigner.role_id === 3 &&
    Number(assigner.department_id) !== Number(officer.department_id)
) {
    throw new Error("DEPARTMENT_MISMATCH");
}
        }

        // End any previous active assignment
        await client.query(
            `
            UPDATE issue_assignments
            SET unassigned_at = CURRENT_TIMESTAMP
            WHERE issue_id = $1
              AND unassigned_at IS NULL
            `,
            [issueId]
        );

        await client.query(
            `
            UPDATE issues
            SET
                department_id = $1,
                status = 'ASSIGNED',
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $2
            `,
            [officer.department_id, issueId]
        );

        await client.query(
            `
            INSERT INTO issue_assignments (
                issue_id,
                officer_id,
                assigned_by
            )
            VALUES ($1, $2, $3)
            `,
            [issueId, officerId, assignedBy || null]
        );

        await client.query(
            `
            INSERT INTO issue_status_history (
                issue_id,
                changed_by,
                from_status,
                to_status,
                reason
            )
            VALUES ($1, $2, $3, 'ASSIGNED', $4)
            `,
            [
                issueId,
                assignedBy || null,
                issue.status,
                assignedBy
                    ? "Issue manually assigned to officer"
                    : "Issue automatically assigned by system"
            ]
        );

        await client.query("COMMIT");

        return {
            issueId,
            officerId,
            departmentId: officer.department_id,
            status: "ASSIGNED"
        };

    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}


// --------------------------------------------------
// UPDATE ISSUE STATUS
// --------------------------------------------------


async function updateIssueStatus(
    issueId,
    newStatus,
    changedBy,
    reason = null
) {
    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const issueResult = await client.query(
            `
            SELECT
                id,
                status,
                reported_by,
                department_id
            FROM issues
            WHERE id = $1
            FOR UPDATE
            `,
            [issueId]
        );

        if (issueResult.rows.length === 0) {
            throw new Error("ISSUE_NOT_FOUND");
        }

        const issue = issueResult.rows[0];

        const actorResult = await client.query(
            `
            SELECT id, role_id, department_id
            FROM users
            WHERE id = $1
            `,
            [changedBy]
        );

        if (actorResult.rows.length === 0) {
            throw new Error("USER_NOT_FOUND");
        }

        const actor = actorResult.rows[0];

        const currentStatus = issue.status;
        const targetStatus = String(newStatus)
            .trim()
            .toUpperCase();

        const roleId = Number(actor.role_id);
        const isAdmin = [3, 4].includes(roleId);
        const isCitizen = roleId === 1;
        const isOfficer = roleId === 2;

        let authorized = false;

        // OFFICER WORKFLOW
        if (isOfficer) {

            const assignmentResult = await client.query(
                `
                SELECT officer_id
                FROM issue_assignments
                WHERE issue_id = $1
                  AND unassigned_at IS NULL
                ORDER BY assigned_at DESC
                LIMIT 1
                `,
                [issueId]
            );

            if (assignmentResult.rows.length === 0) {
                throw new Error("NO_ACTIVE_ASSIGNMENT");
            }

            if (
                Number(assignmentResult.rows[0].officer_id)
                !== Number(changedBy)
            ) {
                throw new Error("NOT_ASSIGNED_OFFICER");
            }

            authorized =
                (currentStatus === "ASSIGNED" &&
                    targetStatus === "IN_PROGRESS") ||
                (currentStatus === "IN_PROGRESS" &&
                    targetStatus === "RESOLVED");
        }

        // CITIZEN WORKFLOW
        else if (isCitizen) {

            if (
                Number(issue.reported_by) !== Number(changedBy)
            ) {
                throw new Error("NOT_ISSUE_OWNER");
            }

            authorized =
                (currentStatus === "RESOLVED" &&
                    targetStatus === "VERIFIED") ||
                (
                    ["RESOLVED", "VERIFIED", "CLOSED"].includes(
                        currentStatus
                    ) &&
                    targetStatus === "REOPENED"
                );
        }

        // ADMIN WORKFLOW
        else if (isAdmin) {

            if (
                roleId === 3 &&
                Number(actor.department_id) !==
                    Number(issue.department_id)
            ) {
                throw new Error("DEPARTMENT_MISMATCH");
            }

            authorized =
                (
                    currentStatus === "RESOLVED" &&
                    ["VERIFIED", "REOPENED"].includes(targetStatus)
                ) ||
                (
                    currentStatus === "VERIFIED" &&
                    ["CLOSED", "REOPENED"].includes(targetStatus)
                ) ||
                (
                    currentStatus === "CLOSED" &&
                    targetStatus === "REOPENED"
                );
        }

        if (!authorized) {
            throw new Error("INVALID_STATUS_TRANSITION");
        }

        // Resolution requires at least one uploaded RESOLUTION attachment.
        // This protects the workflow even when the API is called directly.
        if (targetStatus === "RESOLVED") {
            const evidenceResult = await client.query(
                `SELECT 1
                 FROM issue_attachments
                 WHERE issue_id = $1
                   AND attachment_type = 'RESOLUTION'
                 LIMIT 1`,
                [issueId]
            );

            if (evidenceResult.rows.length === 0) {
                throw new Error("RESOLUTION_EVIDENCE_REQUIRED");
            }
        }

        // UPDATE ISSUE
        await client.query(
            `
            UPDATE issues
            SET
                status = $1,
                updated_at = CURRENT_TIMESTAMP,
                sla_resolved_at = CASE
                    WHEN $1 = 'RESOLVED'
                        THEN CURRENT_TIMESTAMP
                    WHEN $1 = 'REOPENED'
                        THEN NULL
                    ELSE sla_resolved_at
                END
            WHERE id = $2
            `,
            [targetStatus, issueId]
        );

        // RECORD STATUS HISTORY
        const historyReason =
            typeof reason === "string" && reason.trim()
                ? reason.trim().slice(0, 500)
                : `Status changed from ${currentStatus} to ${targetStatus}`;

        await client.query(
            `
            INSERT INTO issue_status_history (
                issue_id,
                changed_by,
                from_status,
                to_status,
                reason
            )
            VALUES ($1, $2, $3, $4, $5)
            `,
            [
                issueId,
                changedBy,
                currentStatus,
                targetStatus,
                historyReason
            ]
        );

        // Close active assignment when resolving or reopening.
        if (
            targetStatus === "RESOLVED" ||
            targetStatus === "REOPENED"
        ) {
            await client.query(
                `
                UPDATE issue_assignments
                SET unassigned_at = CURRENT_TIMESTAMP
                WHERE issue_id = $1
                  AND unassigned_at IS NULL
                `,
                [issueId]
            );
        }

        await client.query("COMMIT");

        return {
            issueId,
            previousStatus: currentStatus,
            status: targetStatus
        };

    } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;

    } finally {
        client.release();
    }
}

// --------------------------------------------------
// ISSUE STATUS HISTORY
// --------------------------------------------------

async function getIssueHistory(issueId) {
    const result = await pool.query(
        `
        SELECT
            h.id,
            h.from_status,
            h.to_status,
            h.reason,
            h.changed_at,
            u.name AS changed_by
        FROM issue_status_history h
        LEFT JOIN users u
            ON u.id = h.changed_by
        WHERE h.issue_id = $1
        ORDER BY h.changed_at ASC
        `,
        [issueId]
    );

    return result.rows;
}


// --------------------------------------------------
// UPDATE ISSUE CATEGORY
// --------------------------------------------------

async function updateIssueCategory(issueId, categoryId) {
    await pool.query(
        `
        UPDATE issues
        SET
            category_id = $1,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = $2
        `,
        [categoryId, issueId]
    );
}


// --------------------------------------------------
// SAVE AI RESULT
// --------------------------------------------------

async function saveAIResult({
    issueId,
    predictedCategory,
    confidence,
    predictedPriority,
    priorityConfidence
}) {
    const result = await pool.query(
        `
        INSERT INTO ai_results (
            issue_id,
            predicted_category,
            confidence,
            predicted_priority,
            priority_confidence
        )
        VALUES ($1, $2, $3, $4, $5)
        RETURNING *
        `,
        [
            issueId,
            predictedCategory,
            confidence,
            predictedPriority,
            priorityConfidence
        ]
    );

    return result.rows[0];
}


// --------------------------------------------------
// FIND NEARBY ISSUES
// --------------------------------------------------

async function findNearbyIssues(
    issueId,
    latitude,
    longitude
) {
    const result = await pool.query(
        `
        SELECT
            id,
            title,
            description,
            category_id,
            latitude,
            longitude,
            status
        FROM issues
        WHERE id != $1
          AND latitude IS NOT NULL
          AND longitude IS NOT NULL
          AND latitude BETWEEN $2 - 0.01 AND $2 + 0.01
          AND longitude BETWEEN $3 - 0.01 AND $3 + 0.01
        ORDER BY created_at DESC
        LIMIT 20
        `,
        [issueId, latitude, longitude]
    );

    return result.rows;
}


// --------------------------------------------------
// SAVE DUPLICATE CANDIDATE
// --------------------------------------------------

async function saveDuplicateCandidate(
    issueId,
    candidateIssueId,
    similarity
) {
    const result = await pool.query(
        `
        INSERT INTO duplicate_candidates (
            issue_id,
            candidate_issue_id,
            similarity_score
        )
        VALUES ($1, $2, $3)
        ON CONFLICT (
            issue_id,
            candidate_issue_id
        )
        DO UPDATE SET
            similarity_score = EXCLUDED.similarity_score
        RETURNING *
        `,
        [
            issueId,
            candidateIssueId,
            similarity
        ]
    );

    return result.rows[0];
}

// --------------------------------------------------
// PHOTO ATTACHMENTS
// --------------------------------------------------

async function attachAttachmentsToIssues(issues) {
    if (!issues.length) {
        return issues;
    }

    const issueIds = issues.map((issue) => issue.id);

    const result = await pool.query(
        `
        SELECT
    id,
    issue_id,
    file_name,
    original_name,
    mime_type,
    file_size,
    attachment_type,
    created_at
FROM issue_attachments
WHERE issue_id = ANY($1::bigint[])
ORDER BY created_at ASC
        `,
        [issueIds]
    );

    const attachmentsByIssue = new Map();

    for (const attachment of result.rows) {
        const key = String(attachment.issue_id);

        if (!attachmentsByIssue.has(key)) {
            attachmentsByIssue.set(key, []);
        }

        attachmentsByIssue.get(key).push({
            id: attachment.id,
            original_name: attachment.original_name,
            mime_type: attachment.mime_type,
            file_size: attachment.file_size,
            created_at: attachment.created_at,
            attachment_type: attachment.attachment_type,
        });
    }

    return issues.map((issue) => ({
        ...issue,
        attachments:
            attachmentsByIssue.get(String(issue.id)) || [],
    }));
}


// Create an issue and its photo metadata in one transaction.
async function createIssueWithAttachments({
    title,
    description,
    categoryId,
    reportedBy,
    latitude,
    longitude,
    address,
    citizenSeverity,
    attachments = [],
}) {
    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        // 1. Create the issue in the correct table.
        const issueResult = await client.query(
            `
            INSERT INTO issues (
                title,
                description,
                category_id,
                reported_by,
                latitude,
                longitude,
                address,
                citizen_severity
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            RETURNING
                id,
                title,
                description,
                category_id,
                reported_by,
                status,
                priority,
                latitude,
                longitude,
                address,
                citizen_severity,
                created_at,
                updated_at
            `,
            [
                title,
                description,
                categoryId,
                reportedBy,
                latitude,
                longitude,
                address,
                citizenSeverity,
            ]
        );

        const issue = issueResult.rows[0];
        const savedAttachments = [];

        // 2. Save each photo's metadata against the new issue.
        for (const attachment of attachments) {
            if (!attachment.storedName) {
                throw new Error(
                    "Attachment is missing its unique stored filename."
                );
            }

            const attachmentResult = await client.query(
                `
                INSERT INTO issue_attachments (
                    issue_id,
                    uploaded_by,
                    file_name,
                    original_name,
                    stored_name,
                    mime_type,
                    file_size
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7)
                RETURNING
                    id,
                    issue_id,
                    file_name,
                    original_name,
                    stored_name,
                    mime_type,
                    file_size,
                    created_at
                `,
                [
                    issue.id,
                    reportedBy,
                    attachment.storedName,
                    attachment.fileName,
                    attachment.storedName,
                    attachment.mimeType,
                    attachment.fileSize,
                ]
            );

            savedAttachments.push(attachmentResult.rows[0]);
        }

        // 3. Commit issue and attachment records together.
        await client.query("COMMIT");

        issue.attachments = savedAttachments;

        return issue;
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}


async function addResolutionEvidence(
    issueId,
    officerId,
    attachments = []
) {
    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const issueResult = await client.query(
            `
            SELECT id, status
            FROM issues
            WHERE id = $1
            FOR UPDATE
            `,
            [issueId]
        );

        if (!issueResult.rows.length) {
            throw new Error("ISSUE_NOT_FOUND");
        }

        if (issueResult.rows[0].status !== "IN_PROGRESS") {
            throw new Error("ISSUE_NOT_IN_PROGRESS");
        }

        const assignment = await client.query(
            `
            SELECT 1
            FROM issue_assignments
            WHERE issue_id = $1
              AND officer_id = $2
              AND unassigned_at IS NULL
            LIMIT 1
            `,
            [issueId, officerId]
        );

        if (!assignment.rows.length) {
            throw new Error("NOT_ASSIGNED_OFFICER");
        }

        const saved = [];

        for (const attachment of attachments) {
            const result = await client.query(
                `
                INSERT INTO issue_attachments (
                    issue_id,
                    uploaded_by,
                    file_name,
                    original_name,
                    stored_name,
                    mime_type,
                    file_size,
                    attachment_type
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, 'RESOLUTION')
                RETURNING
                    id,
                    issue_id,
                    original_name,
                    mime_type,
                    file_size,
                    attachment_type,
                    created_at
                `,
                [
                    issueId,
                    officerId,
                    attachment.storedName,
                    attachment.fileName,
                    attachment.storedName,
                    attachment.mimeType,
                    attachment.fileSize
                ]
            );

            saved.push(result.rows[0]);
        }

        await client.query("COMMIT");

        return saved;

    } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

// Return a photo only when the requesting user can access its issue.
async function getIssueAttachment(attachmentId, accessContext) {
    const {
        userId,
        roleId,
        departmentId,
        issueId,
    } = accessContext;

    const result = await pool.query(
        `
        SELECT
            a.id,
            a.issue_id,
            a.stored_name,
            a.mime_type,
            a.file_size,
            COALESCE(a.original_name, a.file_name) AS original_name
        FROM issue_attachments a
        JOIN issues i
            ON i.id = a.issue_id
        WHERE a.id = $1
          AND a.issue_id = $2
          AND (
                ($3 = 1 AND i.reported_by = $4)
             OR (
                    $3 = 2
                    AND EXISTS (
                        SELECT 1
                        FROM issue_assignments ia
                        WHERE ia.issue_id = i.id
                          AND ia.officer_id = $4
                    )
                )
             OR (
                    $3 = 3
                    AND i.department_id = $5
                )
             OR $3 = 4
          )
        LIMIT 1
        `,
        [
            attachmentId,
            issueId,
            roleId,
            userId,
            departmentId || null,
        ]
    );

    return result.rows[0] || null;
}

// --------------------------------------------------
// VERIFY ISSUE ACCESS
// --------------------------------------------------

async function canAccessIssue(issueId, accessContext) {
    const {
        userId,
        roleId,
        departmentId,
    } = accessContext;

    const result = await pool.query(
        `
        SELECT 1
        FROM issues i
        WHERE i.id = $1
          AND (
                -- Citizen: only their own reports
                ($2 = 1 AND i.reported_by = $3)

                -- Officer: only currently assigned issues
                OR (
                    $2 = 2
                    AND EXISTS (
                        SELECT 1
                        FROM issue_assignments ia
                        WHERE ia.issue_id = i.id
                          AND ia.officer_id = $3
                          AND ia.unassigned_at IS NULL
                    )
                )

                -- Department admin: their department
                OR (
                    $2 = 3
                    AND i.department_id = $4
                )

                -- System admin: unrestricted
                OR $2 = 4
          )
        LIMIT 1
        `,
        [
            issueId,
            roleId,
            userId,
            departmentId || null,
        ]
    );

    return result.rows.length > 0;
}

module.exports = {
    createIssue,
    getIssuesByUser,
    getAssignedIssues,
    getDepartmentIssues,
    getIssueById,
    getOfficerWorkload,
    assignIssue,
    updateIssueStatus,
    getIssueHistory,
    updateIssueCategory,
    saveAIResult,
    findNearbyIssues,
    saveDuplicateCandidate,
    createIssueWithAttachments,
    addResolutionEvidence,
    getIssueAttachment,
    canAccessIssue,
};