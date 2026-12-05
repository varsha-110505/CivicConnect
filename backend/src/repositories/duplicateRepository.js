const pool = require("../config/db");

const CATEGORY_DEPARTMENT_MAP = {
    ROAD_DAMAGE: "ROADS",
    GARBAGE: "SANITATION",
    STREETLIGHT: "ELECTRICAL",
    WATER_LEAKAGE: "WATER",
    DRAINAGE: "DRAINAGE",
    TRAFFIC: "TRAFFIC"
};

async function resolveIssueDepartment(client, issue) {
    if (issue.department_id != null) {
        return Number(issue.department_id);
    }

    const categoryName = String(
        issue.category_name || ""
    ).trim().toUpperCase();

    const departmentName =
        CATEGORY_DEPARTMENT_MAP[categoryName];

    if (!departmentName) return null;

    const result = await client.query(
        `SELECT id FROM departments WHERE name = $1`,
        [departmentName]
    );

    return result.rows.length
        ? Number(result.rows[0].id)
        : null;
}

// --------------------------------------------------
// GET DUPLICATE CANDIDATES
// --------------------------------------------------

async function getDuplicateCandidates({
    status = "PENDING",
    roleId,
    departmentId = null,
    limit = 50
}) {
    const result = await pool.query(
        `
        SELECT
            dc.id,
            dc.issue_id,
            dc.candidate_issue_id,
            dc.similarity_score,
            dc.status,
            dc.created_at,
            dc.reviewed_by,
            dc.reviewed_at,
            dc.review_notes,

            i.title AS issue_title,
            i.description AS issue_description,
            i.status AS issue_status,
            i.department_id,

            c.name AS category_name,

            ci.title AS candidate_title,
            ci.description AS candidate_description,
            ci.status AS candidate_status,
            ci.created_at AS candidate_created_at

        FROM duplicate_candidates dc

        JOIN issues i
            ON i.id = dc.issue_id

        JOIN issues ci
            ON ci.id = dc.candidate_issue_id

        LEFT JOIN issue_categories c
            ON c.id = i.category_id

        LEFT JOIN issue_categories cc
            ON cc.id = ci.category_id

        LEFT JOIN departments mapped_i
            ON mapped_i.name = CASE UPPER(c.name)
                WHEN 'ROAD_DAMAGE' THEN 'ROADS'
                WHEN 'GARBAGE' THEN 'SANITATION'
                WHEN 'STREETLIGHT' THEN 'ELECTRICAL'
                WHEN 'WATER_LEAKAGE' THEN 'WATER'
                WHEN 'DRAINAGE' THEN 'DRAINAGE'
                WHEN 'TRAFFIC' THEN 'TRAFFIC'
                ELSE NULL
            END

        LEFT JOIN departments mapped_ci
            ON mapped_ci.name = CASE UPPER(cc.name)
                WHEN 'ROAD_DAMAGE' THEN 'ROADS'
                WHEN 'GARBAGE' THEN 'SANITATION'
                WHEN 'STREETLIGHT' THEN 'ELECTRICAL'
                WHEN 'WATER_LEAKAGE' THEN 'WATER'
                WHEN 'DRAINAGE' THEN 'DRAINAGE'
                WHEN 'TRAFFIC' THEN 'TRAFFIC'
                ELSE NULL
            END

        WHERE dc.status = $1

          AND (
                $2::INTEGER = 4

                OR (
                    $2::INTEGER = 3

                    AND COALESCE(
                        i.department_id,
                        mapped_i.id
                    ) = $3

                    AND COALESCE(
                        ci.department_id,
                        mapped_ci.id
                    ) = $3
                )
          )

        ORDER BY
            dc.similarity_score DESC,
            dc.created_at DESC

        LIMIT $4
        `,
        [status, roleId, departmentId, limit]
    );

    return result.rows;
}


// --------------------------------------------------
// REVIEW DUPLICATE CANDIDATE
// --------------------------------------------------


async function reviewDuplicateCandidate({
    candidateId,
    decision,
    reviewerId,
    roleId,
    departmentId = null,
    reviewNotes = null
}) {
    const client = await pool.connect();
    let transactionStarted = false;

    try {
        await client.query("BEGIN");
        transactionStarted = true;

        // 1. Find the issue associated with this duplicate candidate.
        const referenceResult = await client.query(
            `
            SELECT issue_id
            FROM duplicate_candidates
            WHERE id = $1
            `,
            [candidateId]
        );

        if (referenceResult.rows.length === 0) {
            throw new Error("DUPLICATE_CANDIDATE_NOT_FOUND");
        }

        const issueId = referenceResult.rows[0].issue_id;

        // 2. Lock the issue first.
        // This serializes reviews of multiple candidates for the same issue.
        const issueResult = await client.query(
            `
            SELECT
                i.id,
                i.title,
                i.status,
                i.department_id,
                c.name AS category_name
            FROM issues i
            LEFT JOIN issue_categories c
                ON c.id = i.category_id
            WHERE i.id = $1
            FOR UPDATE OF i
            `,
            [issueId]
        );

        if (issueResult.rows.length === 0) {
            throw new Error("ISSUE_NOT_FOUND");
        }

        const issue = issueResult.rows[0];

        // 3. Lock and retrieve the actual duplicate candidate.
        const candidateResult = await client.query(
            `
            SELECT
                id,
                issue_id,
                candidate_issue_id,
                similarity_score,
                status,
                created_at,
                reviewed_by,
                reviewed_at,
                review_notes
            FROM duplicate_candidates
            WHERE id = $1
              AND issue_id = $2
            FOR UPDATE
            `,
            [candidateId, issueId]
        );

        if (candidateResult.rows.length === 0) {
            throw new Error("DUPLICATE_CANDIDATE_NOT_FOUND");
        }

        const candidate = candidateResult.rows[0];

        // 4. Enforce department-level review permissions.
        if (Number(roleId) === 3) {
            if (departmentId == null) {
                throw new Error("DUPLICATE_CANDIDATE_NOT_FOUND");
            }

            const issueDepartmentId =
                await resolveIssueDepartment(client, issue);

            if (
                issueDepartmentId == null ||
                Number(issueDepartmentId) !== Number(departmentId)
            ) {
                throw new Error("DUPLICATE_CANDIDATE_NOT_FOUND");
            }

            const otherIssueResult = await client.query(
                `
                SELECT
                    i.department_id,
                    c.name AS category_name
                FROM issues i
                LEFT JOIN issue_categories c
                    ON c.id = i.category_id
                WHERE i.id = $1
                `,
                [candidate.candidate_issue_id]
            );

            const otherIssue = otherIssueResult.rows[0];

            if (!otherIssue) {
                throw new Error("DUPLICATE_CANDIDATE_NOT_FOUND");
            }

            const otherDepartmentId =
                await resolveIssueDepartment(client, otherIssue);

            if (
                otherDepartmentId == null ||
                Number(otherDepartmentId) !== Number(departmentId)
            ) {
                throw new Error("DUPLICATE_CANDIDATE_NOT_FOUND");
            }
        }

        // 5. Verify that the candidate is still awaiting review.
        if (candidate.status !== "PENDING") {
            throw new Error("DUPLICATE_ALREADY_REVIEWED");
        }

        // 6. Reject a duplicate suggestion.
        if (decision === "REJECTED") {
            const updateResult = await client.query(
                `
                UPDATE duplicate_candidates
                SET
                    status = 'REJECTED',
                    reviewed_by = $1,
                    reviewed_at = CURRENT_TIMESTAMP,
                    review_notes = $2
                WHERE id = $3
                  AND status = 'PENDING'
                RETURNING *
                `,
                [reviewerId, reviewNotes, candidateId]
            );

            if (updateResult.rows.length === 0) {
                throw new Error("DUPLICATE_ALREADY_REVIEWED");
            }

            await client.query("COMMIT");
            transactionStarted = false;

            return {
                decision: "REJECTED",
                candidate: updateResult.rows[0]
            };
        }

        // 7. Validate confirmation decision.
        if (decision !== "CONFIRMED") {
            throw new Error("INVALID_DUPLICATE_DECISION");
        }

        const allowedStatuses = [
            "REPORTED",
            "UNDER_REVIEW",
            "ASSIGNED",
            "IN_PROGRESS",
            "REOPENED"
        ];

        if (!allowedStatuses.includes(issue.status)) {
            throw new Error("ISSUE_NOT_ELIGIBLE_FOR_DUPLICATE");
        }

        // 8. Mark the reported issue as a duplicate.
        await client.query(
            `
            UPDATE issues
            SET
                status = 'DUPLICATE',
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $1
            `,
            [candidate.issue_id]
        );

        // 9. Record the status transition.
        await client.query(
            `
            INSERT INTO issue_status_history (
                issue_id,
                changed_by,
                from_status,
                to_status,
                reason
            )
            VALUES ($1, $2, $3, 'DUPLICATE', $4)
            `,
            [
                candidate.issue_id,
                reviewerId,
                issue.status,
                `Confirmed as a duplicate of issue #${candidate.candidate_issue_id}. ${
                    reviewNotes || ""
                }`.trim()
            ]
        );

        // 10. End any active officer assignment.
        await client.query(
            `
            UPDATE issue_assignments
            SET unassigned_at = CURRENT_TIMESTAMP
            WHERE issue_id = $1
              AND unassigned_at IS NULL
            `,
            [candidate.issue_id]
        );

        // 11. Save the review decision.
        const updateResult = await client.query(
            `
            UPDATE duplicate_candidates
            SET
                status = 'CONFIRMED',
                reviewed_by = $1,
                reviewed_at = CURRENT_TIMESTAMP,
                review_notes = $2
            WHERE id = $3
              AND status = 'PENDING'
            RETURNING *
            `,
            [reviewerId, reviewNotes, candidateId]
        );

        if (updateResult.rows.length === 0) {
            throw new Error("DUPLICATE_ALREADY_REVIEWED");
        }

        // 12. Automatically close other pending suggestions
        // associated with this now-confirmed duplicate issue.
        await client.query(
            `
            UPDATE duplicate_candidates
            SET
                status = 'REJECTED',
                reviewed_by = $1,
                reviewed_at = CURRENT_TIMESTAMP,
                review_notes = COALESCE(
                    review_notes,
                    'Automatically closed because another duplicate was confirmed.'
                )
            WHERE issue_id = $2
              AND id <> $3
              AND status = 'PENDING'
            `,
            [
                reviewerId,
                candidate.issue_id,
                candidateId
            ]
        );

        await client.query("COMMIT");
        transactionStarted = false;

        return {
            decision: "CONFIRMED",
            issueId: candidate.issue_id,
            duplicateOfIssueId: candidate.candidate_issue_id,
            previousStatus: issue.status,
            status: "DUPLICATE",
            candidate: updateResult.rows[0]
        };

    } catch (error) {
        if (transactionStarted) {
            try {
                await client.query("ROLLBACK");
            } catch (rollbackError) {
                console.error(
                    "Duplicate review rollback failed:",
                    rollbackError
                );
            }
        }

        throw error;

    } finally {
        client.release();
    }
}

module.exports = {
    getDuplicateCandidates,
    reviewDuplicateCandidate
};