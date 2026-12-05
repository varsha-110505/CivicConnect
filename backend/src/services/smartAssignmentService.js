const pool = require("../config/db");

const TERMINAL_STATUSES = [
    "RESOLVED",
    "VERIFIED",
    "CLOSED",
    "REJECTED",
    "DUPLICATE",
    "CANCELLED"
];

const CATEGORY_DEPARTMENT_MAP = {
    ROAD_DAMAGE: "ROADS",
    GARBAGE: "SANITATION",
    STREETLIGHT: "ELECTRICAL",
    WATER_LEAKAGE: "WATER",
    DRAINAGE: "DRAINAGE",
    TRAFFIC: "TRAFFIC",
    OTHER: null
};

function normalizeCategory(value) {
    return String(value || "")
        .trim()
        .toUpperCase()
        .replace(/[\s-]+/g, "_");
}

async function assignIssueIntelligently({
    issueId,
    categoryName = null,
    departmentId = null,
    enforceDepartmentId = false,
    assignedBy = null
}) {
    const parsedIssueId = Number(issueId);

    if (
        !Number.isSafeInteger(parsedIssueId) ||
        parsedIssueId <= 0
    ) {
        throw new Error("INVALID_ISSUE_ID");
    }

    const client = await pool.connect();
    let transactionStarted = false;

    try {
        await client.query("BEGIN");
        transactionStarted = true;

        // 1. Retrieve and lock the issue.
        const issueResult = await client.query(
            `
            SELECT
                i.id,
                i.status,
                i.category_id,
                i.department_id,
                i.latitude,
                i.longitude,
                c.name AS category_name
            FROM issues i
            LEFT JOIN issue_categories c
                ON c.id = i.category_id
            WHERE i.id = $1
            FOR UPDATE OF i
            `,
            [parsedIssueId]
        );

        if (issueResult.rows.length === 0) {
            throw new Error("ISSUE_NOT_FOUND");
        }

        const issue = issueResult.rows[0];

        if (TERMINAL_STATUSES.includes(issue.status)) {
            throw new Error("ISSUE_NOT_ASSIGNABLE");
        }

        if (!issue.category_id) {
            throw new Error("ISSUE_CATEGORY_REQUIRED");
        }

        // 2. Avoid creating duplicate active assignments.
        const existingAssignment = await client.query(
            `
            SELECT officer_id
            FROM issue_assignments
            WHERE issue_id = $1
              AND unassigned_at IS NULL
            ORDER BY assigned_at DESC
            LIMIT 1
            `,
            [parsedIssueId]
        );

        if (existingAssignment.rows.length > 0) {
            await client.query("COMMIT");
            transactionStarted = false;

            return {
                assigned: true,
                alreadyAssigned: true,
                issueId: parsedIssueId,
                officerId:
                    existingAssignment.rows[0].officer_id,
                departmentId: issue.department_id,
                status: issue.status
            };
        }

        // 3. Resolve the department.
        const normalizedCategory = normalizeCategory(
            categoryName || issue.category_name
        );

        const mappedDepartmentName =
            CATEGORY_DEPARTMENT_MAP[normalizedCategory];

        let selectedDepartmentId =
            departmentId == null || departmentId === ""
                ? null
                : Number(departmentId);

        if (
            selectedDepartmentId !== null &&
            (
                !Number.isSafeInteger(selectedDepartmentId) ||
                selectedDepartmentId <= 0
            )
        ) {
            throw new Error("INVALID_DEPARTMENT");
        }

        // AI classification determines the department
        // unless an administrator explicitly supplies one.
        if (
            selectedDepartmentId === null &&
            mappedDepartmentName
        ) {
            const mappedDepartment = await client.query(
                `
                SELECT id
                FROM departments
                WHERE name = $1
                `,
                [mappedDepartmentName]
            );

            if (mappedDepartment.rows.length === 0) {
                throw new Error("DEPARTMENT_NOT_FOUND");
            }

            selectedDepartmentId =
                mappedDepartment.rows[0].id;
        }

        // Fall back to an existing department assignment.
if (selectedDepartmentId === null) {
    selectedDepartmentId = issue.department_id;
}

// Categories without a department mapping should
// remain unassigned instead of repeatedly failing AI jobs.
if (selectedDepartmentId === null) {
    await client.query("COMMIT");
    transactionStarted = false;

    return {
        assigned: false,
        issueId: parsedIssueId,
        departmentId: null,
        reason: "NO_DEPARTMENT_MAPPING",
        message: "No department mapping exists for this category."
    };
}

        // Department administrators cannot cross departments.
        if (
            enforceDepartmentId &&
            issue.department_id !== null &&
            Number(issue.department_id) !== selectedDepartmentId
        ) {
            throw new Error("DEPARTMENT_MISMATCH");
        }

        const departmentResult = await client.query(
            `
            SELECT id, name
            FROM departments
            WHERE id = $1
            `,
            [selectedDepartmentId]
        );

        if (departmentResult.rows.length === 0) {
            throw new Error("DEPARTMENT_NOT_FOUND");
        }

        const department = departmentResult.rows[0];

        // 4. Find the best eligible officer.
        //
        // Eligibility:
        // - Same department
        // - Matching issue category
        // - Active officer profile
        // - Available for work
        // - Below maximum active workload
        //
        // Ranking:
        // - 65% station proximity
        // - 35% current workload

        const officerResult = await client.query(
            `
            SELECT
                op.id AS officer_profile_id,
                op.officer_code,

                u.id AS officer_id,
                u.name AS officer_name,

                op.department_id,
                op.station_name,
                op.availability_status,

                op.max_active_issues,

                COALESCE(
                    workload.active_issue_count,
                    0
                )::integer AS active_issue_count,

                GREATEST(
                    op.max_active_issues -
                    COALESCE(workload.active_issue_count, 0),
                    0
                )::integer AS available_slots,

                distance.distance_km,

                (
                    0.65 *
                    CASE
                        WHEN distance.distance_km IS NULL
                            THEN 0.5
                        ELSE LEAST(
                            1.0,
                            distance.distance_km / 25.0
                        )
                    END
                )
                +
                (
                    0.35 *
                    (
                        COALESCE(
                            workload.active_issue_count,
                            0
                        )::double precision
                        / op.max_active_issues
                    )
                ) AS assignment_score

            FROM officer_profiles op

            JOIN users u
                ON u.id = op.user_id

            JOIN officer_categories oc
                ON oc.officer_profile_id = op.id
               AND oc.category_id = $4

            LEFT JOIN LATERAL (
                SELECT
                    COUNT(DISTINCT ia.issue_id)
                        AS active_issue_count

                FROM issue_assignments ia

                JOIN issues wi
                    ON wi.id = ia.issue_id

                WHERE ia.officer_id = u.id
                  AND ia.unassigned_at IS NULL
                  AND wi.status NOT IN (
                      'RESOLVED',
                      'VERIFIED',
                      'CLOSED',
                      'REJECTED',
                      'DUPLICATE',
                      'CANCELLED'
                  )
            ) workload ON TRUE

            CROSS JOIN LATERAL (
                SELECT
                    CASE
                        WHEN $2::double precision IS NOT NULL
                         AND $3::double precision IS NOT NULL
                         AND op.station_latitude IS NOT NULL
                         AND op.station_longitude IS NOT NULL
                        THEN
                            6371 * 2 * ASIN(
                                SQRT(
                                    LEAST(
                                        1.0,
                                        GREATEST(
                                            0.0,
                                            POWER(
                                                SIN(
                                                    RADIANS(
                                                        $2::double precision
                                                        - op.station_latitude::double precision
                                                    ) / 2
                                                ),
                                                2
                                            )
                                            +
                                            COS(
                                                RADIANS(
                                                    $2::double precision
                                                )
                                            )
                                            *
                                            COS(
                                                RADIANS(
                                                    op.station_latitude::double precision
                                                )
                                            )
                                            *
                                            POWER(
                                                SIN(
                                                    RADIANS(
                                                        $3::double precision
                                                        - op.station_longitude::double precision
                                                    ) / 2
                                                ),
                                                2
                                            )
                                        )
                                    )
                                )
                            )
                        ELSE NULL
                    END AS distance_km
            ) distance

            WHERE op.department_id = $1
              AND op.status = 'ACTIVE'
              AND op.availability_status = 'AVAILABLE'
              AND u.role_id = 2
              AND op.max_active_issues > 0
              AND COALESCE(workload.active_issue_count, 0)
                    < op.max_active_issues

            ORDER BY
                assignment_score ASC,
                active_issue_count ASC,
                officer_id ASC

            LIMIT 1
            FOR UPDATE OF op SKIP LOCKED
            `,
            [
                selectedDepartmentId,
                issue.latitude,
                issue.longitude,
                issue.category_id
            ]
        );

        // 5. No eligible officer.
        // Keep the issue in the department's unassigned queue.
        if (officerResult.rows.length === 0) {
            await client.query(
                `
                UPDATE issues
                SET
                    department_id = $1,
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = $2
                `,
                [
                    selectedDepartmentId,
                    parsedIssueId
                ]
            );

            await client.query("COMMIT");
            transactionStarted = false;

            return {
                assigned: false,
                issueId: parsedIssueId,
                departmentId: selectedDepartmentId,
                departmentName: department.name,
                reason: "NO_ELIGIBLE_OFFICER"
            };
        }

        const officer = officerResult.rows[0];

        // 6. Update the issue.
        await client.query(
            `
            UPDATE issues
            SET
                department_id = $1,
                status = 'ASSIGNED',
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $2
            `,
            [
                selectedDepartmentId,
                parsedIssueId
            ]
        );

        // 7. Record the assignment.
        await client.query(
            `
            INSERT INTO issue_assignments (
                issue_id,
                officer_id,
                assigned_by
            )
            VALUES ($1, $2, $3)
            `,
            [
                parsedIssueId,
                officer.officer_id,
                assignedBy
            ]
        );

        // 8. Record status history.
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
                parsedIssueId,
                assignedBy,
                issue.status,
                "Smart assignment: category expertise, availability, workload capacity and station proximity."
            ]
        );

        // Notifications are created by the database
        // issue_assignments trigger. Do not insert them again here.

        await client.query("COMMIT");
        transactionStarted = false;

        console.log(
            `Issue ${parsedIssueId} intelligently assigned to ${officer.officer_name}`
        );

        return {
            assigned: true,
            alreadyAssigned: false,
            issueId: parsedIssueId,
            officerId: officer.officer_id,
            officerName: officer.officer_name,
            departmentId: selectedDepartmentId,
            departmentName: department.name,
            status: "ASSIGNED",
            matching: {
                categoryMatched: true,
                availability: officer.availability_status,
                activeIssuesBeforeAssignment:
                    Number(officer.active_issue_count),
                maxActiveIssues: Number(officer.max_active_issues),
                availableSlotsBeforeAssignment:
                    Number(officer.available_slots),
                distanceKm:
                    officer.distance_km === null
                        ? null
                        : Number(
                            Number(officer.distance_km).toFixed(2)
                        ),
                assignmentScore:
                    Number(
                        Number(officer.assignment_score).toFixed(4)
                    )
            }
        };

    } catch (error) {
        if (transactionStarted) {
            try {
                await client.query("ROLLBACK");
            } catch (rollbackError) {
                console.error(
                    "Smart assignment rollback failed:",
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
    assignIssueIntelligently
};