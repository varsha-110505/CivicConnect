
const pool = require("../config/db");

async function getEscalations(req, res) {
    try {
        const roleId = Number(req.user?.role_id);
        const departmentId = Number(req.user?.department_id);

        if (![3, 4].includes(roleId)) {
            return res.status(403).json({
                success: false,
                message: "Admin access required"
            });
        }

        if (roleId === 3 && !departmentId) {
            return res.status(400).json({
                success: false,
                message: "No department is associated with this admin"
            });
        }

        const result = await pool.query(
            `
            SELECT
                e.id AS escalation_id,
                e.issue_id,
                i.title,
                i.description,
                i.priority,
                i.status,

                e.escalation_type,
                e.escalation_level,
                e.escalated_to_role_id,
                e.message,
                e.triggered_at,

                i.department_id,
                d.name AS department_name,

                ia.officer_id,
                u.name AS officer_name,

                i.sla_response_due_at,
                i.sla_resolution_due_at,
                i.sla_response_breached_at,
                i.sla_resolution_breached_at

            FROM issue_escalations e

            JOIN issues i
                ON i.id = e.issue_id

            LEFT JOIN departments d
                ON d.id = i.department_id

            LEFT JOIN LATERAL (
                SELECT officer_id
                FROM issue_assignments
                WHERE issue_id = i.id
                  AND unassigned_at IS NULL
                ORDER BY assigned_at DESC
                LIMIT 1
            ) ia ON TRUE

            LEFT JOIN users u
                ON u.id = ia.officer_id

            WHERE
                ($1::INTEGER = 4 OR i.department_id = $2)

            ORDER BY e.triggered_at DESC
            LIMIT 200
            `,
            [roleId, departmentId || null]
        );

        const escalations = result.rows;

        const summary = {
            total: escalations.length,

            responseOverdue: escalations.filter(
                item => item.escalation_type === "RESPONSE_OVERDUE"
            ).length,

            resolutionOverdue: escalations.filter(
                item => item.escalation_type === "RESOLUTION_OVERDUE"
            ).length
        };

        return res.status(200).json({
            success: true,
            summary,
            data: escalations
        });

    } catch (error) {
        console.error("getEscalations error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to retrieve SLA escalations"
        });
    }
}

module.exports = {
    getEscalations
};
