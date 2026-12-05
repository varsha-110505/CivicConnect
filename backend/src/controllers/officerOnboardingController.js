
const crypto = require("crypto");
const pool = require("../config/db");

const ALLOWED_APPLICATION_STATUSES = new Set([
    "PENDING",
    "APPROVED",
    "REJECTED",
    "ACTIVATED"
]);

function getActorId(req) {
    return req.user?.id ?? req.user?.userId ?? null;
}

function getRoleId(req) {
    return Number(req.user?.role_id ?? req.user?.roleId);
}

function getDepartmentId(req) {
    const value = req.user?.department_id;
    return value == null ? null : Number(value);
}

function isValidId(value) {
    return Number.isSafeInteger(Number(value)) && Number(value) > 0;
}

function generateApplicationCode() {
    return `APP-${crypto.randomBytes(5).toString("hex").toUpperCase()}`;
}

function hashActivationCode(code) {
    return crypto
        .createHash("sha256")
        .update(code)
        .digest("hex");
}

function generateActivationCode() {
    return crypto.randomBytes(24).toString("base64url");
}

function sendError(res, status, message) {
    return res.status(status).json({
        success: false,
        message
    });
}

function canAccessDepartment(req, departmentId) {
    const roleId = getRoleId(req);

    if (roleId === 4) {
        return true;
    }

    return (
        roleId === 3 &&
        getDepartmentId(req) === Number(departmentId)
    );
}

// =====================================================
// 1. PUBLIC OFFICER APPLICATION
// POST /api/officer-onboarding/applications
// =====================================================

async function createApplication(req, res) {
    const {
        fullName,
        email,
        departmentId,
        categoryIds,
        applicantMessage
    } = req.body || {};

    const normalizedName = String(fullName || "").trim();

    const normalizedEmail = String(email || "")
        .trim()
        .toLowerCase();

    if (
        normalizedName.length < 2 ||
        normalizedName.length > 120
    ) {
        return sendError(
            res,
            400,
            "Enter a name between 2 and 120 characters."
        );
    }

    if (
        normalizedEmail.length > 255 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)
    ) {
        return sendError(
            res,
            400,
            "Enter a valid email address."
        );
    }

    if (!isValidId(departmentId)) {
        return sendError(
            res,
            400,
            "Choose a valid department."
        );
    }

    if (
        !Array.isArray(categoryIds) ||
        categoryIds.length === 0
    ) {
        return sendError(
            res,
            400,
            "Choose at least one problem category."
        );
    }

    const uniqueCategoryIds = [
        ...new Set(categoryIds.map(Number))
    ];

    if (
        uniqueCategoryIds.some(
            (id) => !Number.isSafeInteger(id) || id <= 0
        )
    ) {
        return sendError(
            res,
            400,
            "One or more selected categories are invalid."
        );
    }

    const message = String(applicantMessage || "").trim();

    if (message.length > 1000) {
        return sendError(
            res,
            400,
            "The application message cannot exceed 1000 characters."
        );
    }

    let client;
    let transactionStarted = false;

    try {
        client = await pool.connect();

        await client.query("BEGIN");
        transactionStarted = true;

        const departmentResult = await client.query(
            `
            SELECT id
            FROM departments
            WHERE id = $1
            `,
            [Number(departmentId)]
        );

        if (departmentResult.rows.length === 0) {
            throw new Error("INVALID_DEPARTMENT");
        }

        const categoryResult = await client.query(
            `
            SELECT id
            FROM issue_categories
            WHERE id = ANY($1::int[])
            `,
            [uniqueCategoryIds]
        );

        if (
            categoryResult.rows.length !== uniqueCategoryIds.length
        ) {
            throw new Error("INVALID_CATEGORIES");
        }

        const applicationCode = generateApplicationCode();

        const applicationResult = await client.query(
            `
            INSERT INTO officer_applications (
                application_code,
                full_name,
                email,
                department_id,
                applicant_message
            )
            VALUES ($1, $2, $3, $4, $5)
            RETURNING
                id,
                application_code,
                status,
                created_at
            `,
            [
                applicationCode,
                normalizedName,
                normalizedEmail,
                Number(departmentId),
                message || null
            ]
        );

        const application = applicationResult.rows[0];

        for (const categoryId of uniqueCategoryIds) {
            await client.query(
                `
                INSERT INTO officer_application_categories (
                    application_id,
                    category_id
                )
                VALUES ($1, $2)
                `,
                [application.id, categoryId]
            );
        }

        await client.query("COMMIT");
        transactionStarted = false;

        return res.status(201).json({
            success: true,
            message:
                "Officer application submitted. An administrator must review it before an account can be activated.",
            data: application
        });

    } catch (error) {
        if (client && transactionStarted) {
            await client.query("ROLLBACK");
            transactionStarted = false;
        }

        if (error.code === "23505") {
            return sendError(
                res,
                409,
                "An active application already exists for this email."
            );
        }

        if (error.message === "INVALID_DEPARTMENT") {
            return sendError(
                res,
                400,
                "The selected department does not exist."
            );
        }

        if (error.message === "INVALID_CATEGORIES") {
            return sendError(
                res,
                400,
                "One or more selected categories do not exist."
            );
        }

        console.error("createApplication error:", error);

        return sendError(
            res,
            500,
            "Unable to submit the officer application."
        );

    } finally {
        if (client) client.release();
    }
}

// =====================================================
// 2. LIST OFFICER APPLICATIONS
// GET /api/officer-onboarding/applications
// =====================================================

async function listApplications(req, res) {
    const roleId = getRoleId(req);

    const requestedStatus = String(
        req.query.status || "PENDING"
    ).toUpperCase();

    if (!ALLOWED_APPLICATION_STATUSES.has(requestedStatus)) {
        return sendError(
            res,
            400,
            "Invalid application status."
        );
    }

    const values = [requestedStatus];

    let departmentCondition = "";

    if (roleId === 3) {
        const departmentId = getDepartmentId(req);

        if (!departmentId) {
            return sendError(
                res,
                403,
                "Your administrator account has no department."
            );
        }

        values.push(departmentId);

        departmentCondition = `
            AND a.department_id = $${values.length}
        `;
    }

    try {
        const result = await pool.query(
            `
            SELECT
                a.id,
                a.application_code,
                a.full_name,
                a.email,
                a.department_id,
                d.name AS department_name,
                a.status,
                a.applicant_message,
                a.reviewed_by,
                a.reviewed_at,
                a.review_notes,
                a.created_at,

                COALESCE(
                    ARRAY_AGG(DISTINCT c.name)
                    FILTER (WHERE c.name IS NOT NULL),
                    ARRAY[]::text[]
                ) AS requested_categories

            FROM officer_applications a

            JOIN departments d
                ON d.id = a.department_id

            LEFT JOIN officer_application_categories ac
                ON ac.application_id = a.id

            LEFT JOIN issue_categories c
                ON c.id = ac.category_id

            WHERE a.status = $1
                ${departmentCondition}

            GROUP BY a.id, d.name

            ORDER BY a.created_at DESC
            `,
            values
        );

        return res.status(200).json({
            success: true,
            data: result.rows
        });

    } catch (error) {
        console.error("listApplications error:", error);

        return sendError(
            res,
            500,
            "Unable to load officer applications."
        );
    }
}

// =====================================================
// 3. APPROVE APPLICATION AND CREATE OFFICER PROFILE
//
// POST /api/officer-onboarding/applications/:id/approve
//
// Required request body:
// stationName
// stationAddress
// stationLatitude
// stationLongitude
// maxActiveIssues
// =====================================================

async function approveApplication(req, res) {
    const applicationId = Number(req.params.id);
    const administratorId = getActorId(req);

    const {
        stationName,
        stationAddress,
        stationLatitude,
        stationLongitude,
        maxActiveIssues = 5
    } = req.body || {};

    if (
        !isValidId(applicationId) ||
        !isValidId(administratorId)
    ) {
        return sendError(
            res,
            400,
            "Invalid application or administrator ID."
        );
    }

    // Validate station name
    const normalizedStationName =
        String(stationName || "").trim();

    if (
        normalizedStationName.length < 2 ||
        normalizedStationName.length > 150
    ) {
        return sendError(
            res,
            400,
            "Enter a station name between 2 and 150 characters."
        );
    }

    // Validate station address
    const normalizedStationAddress =
        String(stationAddress || "").trim();

    if (
        normalizedStationAddress.length < 5 ||
        normalizedStationAddress.length > 1000
    ) {
        return sendError(
            res,
            400,
            "Enter a valid station address."
        );
    }

    // Validate coordinates
    const hasLatitude =
        stationLatitude !== undefined &&
        stationLatitude !== null &&
        String(stationLatitude).trim() !== "";

    const hasLongitude =
        stationLongitude !== undefined &&
        stationLongitude !== null &&
        String(stationLongitude).trim() !== "";

    const latitude = Number(stationLatitude);
    const longitude = Number(stationLongitude);

    if (
        !hasLatitude ||
        !hasLongitude ||
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        latitude < -90 ||
        latitude > 90 ||
        longitude < -180 ||
        longitude > 180
    ) {
        return sendError(
            res,
            400,
            "Enter valid station latitude and longitude."
        );
    }

    // Validate workload capacity
    const capacity = Number(maxActiveIssues);

    if (
        !Number.isInteger(capacity) ||
        capacity < 1 ||
        capacity > 50
    ) {
        return sendError(
            res,
            400,
            "Maximum active issues must be between 1 and 50."
        );
    }

    let client;
    let transactionStarted = false;

    try {
        client = await pool.connect();

        await client.query("BEGIN");
        transactionStarted = true;

        const applicationResult = await client.query(
            `
            SELECT *
            FROM officer_applications
            WHERE id = $1
            FOR UPDATE
            `,
            [applicationId]
        );

        if (applicationResult.rows.length === 0) {
            await client.query("ROLLBACK");
            transactionStarted = false;

            return sendError(
                res,
                404,
                "Officer application not found."
            );
        }

        const application = applicationResult.rows[0];

        if (!canAccessDepartment(req, application.department_id)) {
            await client.query("ROLLBACK");
            transactionStarted = false;

            return sendError(
                res,
                403,
                "You cannot approve applications for this department."
            );
        }

        if (application.status !== "PENDING") {
            await client.query("ROLLBACK");
            transactionStarted = false;

            return sendError(
                res,
                409,
                "This application has already been reviewed."
            );
        }

        // Officer ID is an identifier, not a password.
        const officerCode =
            `OFF-${String(application.id).padStart(6, "0")}`;

        const activationCode = generateActivationCode();

        const activationHash =
            hashActivationCode(activationCode);

        // Create profile with station information.
        // Officers start OFF_DUTY until they explicitly
        // mark themselves available after activation.
        const profileResult = await client.query(
            `
            INSERT INTO officer_profiles (
                officer_code,
                application_id,
                department_id,
                status,
                approved_by,
                station_name,
                station_address,
                station_latitude,
                station_longitude,
                availability_status,
                max_active_issues
            )
            VALUES (
                $1,
                $2,
                $3,
                'PENDING_ACTIVATION',
                $4,
                $5,
                $6,
                $7,
                $8,
                'OFF_DUTY',
                $9
            )
            RETURNING
                id,
                officer_code,
                department_id,
                status,
                station_name,
                station_address,
                station_latitude,
                station_longitude,
                availability_status,
                max_active_issues,
                approved_at
            `,
            [
                officerCode,
                application.id,
                application.department_id,
                administratorId,
                normalizedStationName,
                normalizedStationAddress,
                latitude,
                longitude,
                capacity
            ]
        );

        const profile = profileResult.rows[0];

        // Copy requested categories into approved officer categories.
        await client.query(
            `
            INSERT INTO officer_categories (
                officer_profile_id,
                category_id
            )
            SELECT $1, category_id
            FROM officer_application_categories
            WHERE application_id = $2
            `,
            [profile.id, application.id]
        );

        // Store only the activation code hash.
        await client.query(
            `
            UPDATE officer_applications
            SET
                status = 'APPROVED',
                reviewed_by = $1,
                reviewed_at = CURRENT_TIMESTAMP,
                activation_code_hash = $2,
                activation_expires_at =
                    CURRENT_TIMESTAMP + INTERVAL '24 hours',
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $3
            `,
            [
                administratorId,
                activationHash,
                application.id
            ]
        );

        await client.query("COMMIT");
        transactionStarted = false;

        return res.status(200).json({
            success: true,
            message:
                "Application approved. Share the activation code securely with the verified applicant.",
            data: {
                applicationCode: application.application_code,
                officerCode: profile.officer_code,
                officerProfileId: profile.id,
                departmentId: profile.department_id,

                station: {
                    name: profile.station_name,
                    address: profile.station_address,
                    latitude: profile.station_latitude,
                    longitude: profile.station_longitude
                },

                availabilityStatus: profile.availability_status,
                maxActiveIssues: profile.max_active_issues,

                activationCode,
                activationExpiresInHours: 24
            }
        });

    } catch (error) {
        if (client && transactionStarted) {
            await client.query("ROLLBACK");
            transactionStarted = false;
        }

        if (error.code === "23505") {
            return sendError(
                res,
                409,
                "An officer profile already exists for this application."
            );
        }

        console.error("approveApplication error:", error);

        return sendError(
            res,
            500,
            "Unable to approve the officer application."
        );

    } finally {
        if (client) client.release();
    }
}

// =====================================================
// 4. REJECT APPLICATION
// POST /api/officer-onboarding/applications/:id/reject
// =====================================================

async function rejectApplication(req, res) {
    const applicationId = Number(req.params.id);
    const administratorId = getActorId(req);

    const reviewNotes = String(
        req.body?.reviewNotes || ""
    ).trim();

    if (
        !isValidId(applicationId) ||
        !isValidId(administratorId)
    ) {
        return sendError(
            res,
            400,
            "Invalid application or administrator ID."
        );
    }

    if (reviewNotes.length > 1000) {
        return sendError(
            res,
            400,
            "Review notes cannot exceed 1000 characters."
        );
    }

    let client;
    let transactionStarted = false;

    try {
        client = await pool.connect();

        await client.query("BEGIN");
        transactionStarted = true;

        const result = await client.query(
            `
            SELECT id, status, department_id
            FROM officer_applications
            WHERE id = $1
            FOR UPDATE
            `,
            [applicationId]
        );

        if (result.rows.length === 0) {
            await client.query("ROLLBACK");
            transactionStarted = false;

            return sendError(
                res,
                404,
                "Officer application not found."
            );
        }

        const application = result.rows[0];

        if (!canAccessDepartment(req, application.department_id)) {
            await client.query("ROLLBACK");
            transactionStarted = false;

            return sendError(
                res,
                403,
                "You cannot reject applications for this department."
            );
        }

        if (application.status !== "PENDING") {
            await client.query("ROLLBACK");
            transactionStarted = false;

            return sendError(
                res,
                409,
                "Only pending applications can be rejected."
            );
        }

        await client.query(
            `
            UPDATE officer_applications
            SET
                status = 'REJECTED',
                reviewed_by = $1,
                reviewed_at = CURRENT_TIMESTAMP,
                review_notes = $2,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $3
            `,
            [
                administratorId,
                reviewNotes || null,
                applicationId
            ]
        );

        await client.query("COMMIT");
        transactionStarted = false;

        return res.status(200).json({
            success: true,
            message: "Officer application rejected."
        });

    } catch (error) {
        if (client && transactionStarted) {
            await client.query("ROLLBACK");
            transactionStarted = false;
        }

        console.error("rejectApplication error:", error);

        return sendError(
            res,
            500,
            "Unable to reject the officer application."
        );

    } finally {
        if (client) client.release();
    }
}

// =====================================================
// 5. LIST OFFICERS
// GET /api/officer-onboarding
// =====================================================

async function listOfficers(req, res) {
    const roleId = getRoleId(req);

    const values = [];
    let departmentCondition = "";

    if (roleId === 3) {
        const departmentId = getDepartmentId(req);

        if (!departmentId) {
            return sendError(
                res,
                403,
                "Your administrator account has no department."
            );
        }

        values.push(departmentId);

        departmentCondition = `
            WHERE op.department_id = $1
        `;
    }

    try {
        const result = await pool.query(
            `
            SELECT
                op.id AS officer_profile_id,
                op.officer_code,
                op.user_id,
                op.department_id,
                d.name AS department_name,

                op.status,
                op.approved_at,
                op.activated_at,

                op.station_name,
                op.station_address,
                op.station_latitude,
                op.station_longitude,

                op.availability_status,
                op.availability_updated_at,
                op.max_active_issues,

                COALESCE(u.name, a.full_name) AS officer_name,
                COALESCE(u.email, a.email) AS email,

                COALESCE(
                    (
                        SELECT ARRAY_AGG(c.name ORDER BY c.name)
                        FROM officer_categories oc
                        JOIN issue_categories c
                            ON c.id = oc.category_id
                        WHERE oc.officer_profile_id = op.id
                    ),
                    ARRAY[]::text[]
                ) AS categories,

                COALESCE(w.total_issues, 0) AS total_issues,
                COALESCE(w.ongoing_issues, 0) AS ongoing_issues,
                COALESCE(w.completed_issues, 0) AS completed_issues,
                COALESCE(w.active_issues, 0) AS active_issues,

                GREATEST(
                    op.max_active_issues -
                    COALESCE(w.active_issues, 0),
                    0
                ) AS available_slots,

                CASE
                    WHEN op.status <> 'ACTIVE'
                        THEN 'NOT_ACTIVE'

                    WHEN op.availability_status = 'OFF_DUTY'
                        THEN 'OFF_DUTY'

                    WHEN COALESCE(w.active_issues, 0)
                         >= op.max_active_issues
                        THEN 'BUSY'

                    ELSE 'AVAILABLE'
                END AS operational_status

            FROM officer_profiles op

            JOIN officer_applications a
                ON a.id = op.application_id

            JOIN departments d
                ON d.id = op.department_id

            LEFT JOIN users u
                ON u.id = op.user_id

            LEFT JOIN LATERAL (
                SELECT
                    COUNT(DISTINCT i.id)::int AS total_issues,

                    COUNT(DISTINCT i.id) FILTER (
                        WHERE i.status NOT IN (
                            'RESOLVED',
                            'VERIFIED',
                            'CLOSED',
                            'REJECTED',
                            'DUPLICATE',
                            'CANCELLED'
                        )
                    )::int AS ongoing_issues,

                    COUNT(DISTINCT i.id) FILTER (
                        WHERE i.status IN (
                            'RESOLVED',
                            'VERIFIED',
                            'CLOSED'
                        )
                    )::int AS completed_issues,

                    COUNT(DISTINCT i.id) FILTER (
                        WHERE ia.unassigned_at IS NULL
                          AND i.status NOT IN (
                              'RESOLVED',
                              'VERIFIED',
                              'CLOSED',
                              'REJECTED',
                              'DUPLICATE',
                              'CANCELLED'
                          )
                    )::int AS active_issues

                FROM issue_assignments ia

                JOIN issues i
                    ON i.id = ia.issue_id

                WHERE ia.officer_id = op.user_id
            ) w ON true

            ${departmentCondition}

            ORDER BY op.created_at DESC
            `,
            values
        );

        return res.status(200).json({
            success: true,
            data: result.rows
        });

    } catch (error) {
        console.error("listOfficers error:", error);

        return sendError(
            res,
            500,
            "Unable to load the officer directory."
        );
    }
}

// =====================================================
// 6. OFFICER DETAILS AND ISSUE HISTORY
// GET /api/officer-onboarding/:id
//
// ID means officer_profiles.id.
// =====================================================

async function getOfficerDetails(req, res) {
    const profileId = Number(req.params.id);

    if (!isValidId(profileId)) {
        return sendError(
            res,
            400,
            "Invalid officer profile ID."
        );
    }

    try {
        const profileResult = await pool.query(
            `
            SELECT
                op.id AS officer_profile_id,
                op.officer_code,
                op.user_id,
                op.department_id,
                d.name AS department_name,

                op.status,
                op.approved_at,
                op.activated_at,

                op.station_name,
                op.station_address,
                op.station_latitude,
                op.station_longitude,

                op.availability_status,
                op.availability_updated_at,
                op.max_active_issues,

                COALESCE(u.name, a.full_name) AS officer_name,
                COALESCE(u.email, a.email) AS email,

                COALESCE(
                    (
                        SELECT ARRAY_AGG(c.name ORDER BY c.name)
                        FROM officer_categories oc
                        JOIN issue_categories c
                            ON c.id = oc.category_id
                        WHERE oc.officer_profile_id = op.id
                    ),
                    ARRAY[]::text[]
                ) AS categories,

                COALESCE(w.total_issues, 0) AS total_issues,
                COALESCE(w.ongoing_issues, 0) AS ongoing_issues,
                COALESCE(w.completed_issues, 0) AS completed_issues,
                COALESCE(w.active_issues, 0) AS active_issues,

                GREATEST(
                    op.max_active_issues -
                    COALESCE(w.active_issues, 0),
                    0
                ) AS available_slots,

                CASE
                    WHEN op.status <> 'ACTIVE'
                        THEN 'NOT_ACTIVE'

                    WHEN op.availability_status = 'OFF_DUTY'
                        THEN 'OFF_DUTY'

                    WHEN COALESCE(w.active_issues, 0)
                         >= op.max_active_issues
                        THEN 'BUSY'

                    ELSE 'AVAILABLE'
                END AS operational_status

            FROM officer_profiles op

            JOIN officer_applications a
                ON a.id = op.application_id

            JOIN departments d
                ON d.id = op.department_id

            LEFT JOIN users u
                ON u.id = op.user_id

            LEFT JOIN LATERAL (
                SELECT
                    COUNT(DISTINCT i.id)::int AS total_issues,

                    COUNT(DISTINCT i.id) FILTER (
                        WHERE i.status NOT IN (
                            'RESOLVED',
                            'VERIFIED',
                            'CLOSED',
                            'REJECTED',
                            'DUPLICATE',
                            'CANCELLED'
                        )
                    )::int AS ongoing_issues,

                    COUNT(DISTINCT i.id) FILTER (
                        WHERE i.status IN (
                            'RESOLVED',
                            'VERIFIED',
                            'CLOSED'
                        )
                    )::int AS completed_issues,

                    COUNT(DISTINCT i.id) FILTER (
                        WHERE ia.unassigned_at IS NULL
                          AND i.status NOT IN (
                              'RESOLVED',
                              'VERIFIED',
                              'CLOSED',
                              'REJECTED',
                              'DUPLICATE',
                              'CANCELLED'
                          )
                    )::int AS active_issues

                FROM issue_assignments ia

                JOIN issues i
                    ON i.id = ia.issue_id

                WHERE ia.officer_id = op.user_id
            ) w ON true

            WHERE op.id = $1
            `,
            [profileId]
        );

        if (profileResult.rows.length === 0) {
            return sendError(
                res,
                404,
                "Officer profile not found."
            );
        }

        const profile = profileResult.rows[0];

        if (!canAccessDepartment(req, profile.department_id)) {
            return sendError(
                res,
                403,
                "You cannot view officers in this department."
            );
        }

        let issues = [];

        if (profile.user_id) {
            const issueResult = await pool.query(
                `
                SELECT DISTINCT ON (i.id)
                    i.id,
                    i.title,
                    i.description,
                    i.status,
                    i.priority,
                    i.category_id,
                    c.name AS category_name,
                    i.latitude,
                    i.longitude,
                    i.address,
                    i.created_at,
                    i.updated_at,
                    ia.assigned_at,
                    ia.unassigned_at

                FROM issue_assignments ia

                JOIN issues i
                    ON i.id = ia.issue_id

                LEFT JOIN issue_categories c
                    ON c.id = i.category_id

                WHERE ia.officer_id = $1

                ORDER BY
                    i.id,
                    ia.assigned_at DESC
                `,
                [profile.user_id]
            );

            issues = issueResult.rows;
        }

        const completedIssues = issues.filter((issue) =>
            [
                "RESOLVED",
                "VERIFIED",
                "CLOSED"
            ].includes(String(issue.status).toUpperCase())
        );

        const ongoingIssues = issues.filter((issue) =>
            ![
                "RESOLVED",
                "VERIFIED",
                "CLOSED",
                "REJECTED",
                "DUPLICATE",
                "CANCELLED"
            ].includes(String(issue.status).toUpperCase())
        );

        return res.status(200).json({
            success: true,
            data: {
                officer: profile,

                statistics: {
                    totalIssues: issues.length,
                    ongoingIssues: ongoingIssues.length,
                    completedIssues: completedIssues.length,
                    activeIssues: Number(profile.active_issues),
                    availableSlots: Number(profile.available_slots)
                },

                issues
            }
        });

    } catch (error) {
        console.error("getOfficerDetails error:", error);

        return sendError(
            res,
            500,
            "Unable to load officer details."
        );
    }
}

module.exports = {
    createApplication,
    listApplications,
    approveApplication,
    rejectApplication,
    listOfficers,
    getOfficerDetails
};
