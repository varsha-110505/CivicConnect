
const pool = require("../config/db");

function getUserId(req) {
    const id = Number(req.user?.id ?? req.user?.userId);

    return Number.isSafeInteger(id) && id > 0 ? id : null;
}

async function fetchAvailability(userId) {
    const result = await pool.query(
        `
        SELECT
            op.id AS officer_profile_id,
            op.officer_code,
            op.status AS officer_status,
            op.department_id,

            op.station_name,
            op.station_address,
            op.station_latitude,
            op.station_longitude,

            op.availability_status,
            op.availability_updated_at,
            op.max_active_issues,

            COALESCE(w.active_issue_count, 0)::integer
                AS active_issue_count,

            GREATEST(
                op.max_active_issues -
                COALESCE(w.active_issue_count, 0),
                0
            )::integer AS available_slots,

            CASE
                WHEN op.status <> 'ACTIVE'
                    THEN 'NOT_ACTIVE'

                WHEN op.availability_status = 'OFF_DUTY'
                    THEN 'OFF_DUTY'

                WHEN COALESCE(w.active_issue_count, 0)
                    >= op.max_active_issues
                    THEN 'BUSY'

                ELSE 'AVAILABLE'
            END AS operational_status

        FROM officer_profiles op

        LEFT JOIN LATERAL (
            SELECT
                COUNT(DISTINCT ia.issue_id) AS active_issue_count
            FROM issue_assignments ia
            JOIN issues i
                ON i.id = ia.issue_id
            WHERE ia.officer_id = op.user_id
              AND ia.unassigned_at IS NULL
              AND i.status NOT IN (
                  'RESOLVED',
                  'VERIFIED',
                  'CLOSED',
                  'REJECTED',
                  'DUPLICATE',
                  'CANCELLED'
              )
        ) w ON TRUE

        WHERE op.user_id = $1
          AND op.status = 'ACTIVE'
        `,
        [userId]
    );

    return result.rows[0] || null;
}

// GET /api/officer-onboarding/me/availability
async function getMyAvailability(req, res) {
    try {
        const userId = getUserId(req);

        if (!userId) {
            return res.status(401).json({
                success: false,
                message: "Invalid officer account."
            });
        }

        const availability = await fetchAvailability(userId);

        if (!availability) {
            return res.status(404).json({
                success: false,
                message: "Active officer profile not found."
            });
        }

        return res.status(200).json({
            success: true,
            data: availability
        });

    } catch (error) {
        console.error("getMyAvailability error:", error);

        return res.status(500).json({
            success: false,
            message: "Unable to load officer availability."
        });
    }
}

// PATCH /api/officer-onboarding/me/availability
async function updateMyAvailability(req, res) {
    try {
        const userId = getUserId(req);

        if (!userId) {
            return res.status(401).json({
                success: false,
                message: "Invalid officer account."
            });
        }

        const requestedStatus = String(
            req.body?.availabilityStatus || ""
        ).trim().toUpperCase();

        if (!["AVAILABLE", "OFF_DUTY"].includes(requestedStatus)) {
            return res.status(400).json({
                success: false,
                message:
                    "Availability must be AVAILABLE or OFF_DUTY."
            });
        }

        const updateResult = await pool.query(
            `
            UPDATE officer_profiles
            SET
                availability_status = $1,
                availability_updated_at = CURRENT_TIMESTAMP,
                updated_at = CURRENT_TIMESTAMP
            WHERE user_id = $2
              AND status = 'ACTIVE'
            RETURNING id
            `,
            [requestedStatus, userId]
        );

        if (updateResult.rowCount !== 1) {
            return res.status(404).json({
                success: false,
                message: "Active officer profile not found."
            });
        }

        const availability = await fetchAvailability(userId);

        return res.status(200).json({
            success: true,
            message: `Availability updated to ${requestedStatus}.`,
            data: availability
        });

    } catch (error) {
        console.error("updateMyAvailability error:", error);

        return res.status(500).json({
            success: false,
            message: "Unable to update officer availability."
        });
    }
}

module.exports = {
    getMyAvailability,
    updateMyAvailability
};
