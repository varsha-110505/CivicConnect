const {
    assignIssueIntelligently
} = require("../services/smartAssignmentService");

// --------------------------------------------------
// ADMINISTRATOR SMART ASSIGNMENT
// --------------------------------------------------

async function autoAssignIssue(req, res) {
    const issueId = Number(req.params.id);
    const actorId = Number(req.user?.id ?? req.user?.userId);
    const roleId = Number(req.user?.role_id);

    if (
        !Number.isSafeInteger(issueId) ||
        issueId <= 0 ||
        !Number.isSafeInteger(actorId) ||
        actorId <= 0
    ) {
        return res.status(400).json({
            success: false,
            message: "Invalid issue or administrator ID."
        });
    }

    if (![3, 4].includes(roleId)) {
        return res.status(403).json({
            success: false,
            message: "Only administrators can assign issues."
        });
    }

    let departmentId = null;
    let enforceDepartmentId = false;

    if (roleId === 3) {
        departmentId = req.user?.department_id;

        if (!departmentId) {
            return res.status(403).json({
                success: false,
                message: "Administrator has no department."
            });
        }

        enforceDepartmentId = true;
    } else if (req.body?.departmentId != null) {
        departmentId = Number(req.body.departmentId);

        if (
            !Number.isSafeInteger(departmentId) ||
            departmentId <= 0
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid department ID."
            });
        }
    }

    try {
        const result = await assignIssueIntelligently({
            issueId,
            departmentId,
            enforceDepartmentId,
            assignedBy: actorId
        });

        if (!result.assigned) {
            return res.status(200).json({
                success: true,
                assigned: false,
                message:
                    result.reason === "NO_DEPARTMENT_MAPPING"
                        ? "No department mapping exists for this issue."
                        : "No eligible officer is currently available. The issue remains in the department queue.",
                data: result
            });
        }

        return res.status(200).json({
            success: true,
            assigned: true,
            message: result.alreadyAssigned
                ? "This issue is already assigned."
                : "Issue intelligently assigned successfully.",
            data: result
        });

    } catch (error) {
        const knownErrors = {
            INVALID_ISSUE_ID: [
                400,
                "Invalid issue ID."
            ],
            ISSUE_NOT_FOUND: [
                404,
                "Issue not found."
            ],
            ISSUE_NOT_ASSIGNABLE: [
                400,
                "This issue cannot be assigned in its current state."
            ],
            ISSUE_CATEGORY_REQUIRED: [
                400,
                "Issue category is required for skill matching."
            ],
            DEPARTMENT_MISMATCH: [
                403,
                "Issue belongs to another department."
            ],
            INVALID_DEPARTMENT: [
                400,
                "Invalid department ID."
            ],
            DEPARTMENT_REQUIRED: [
                400,
                "A department ID is required."
            ],
            DEPARTMENT_NOT_FOUND: [
                404,
                "Department not found."
            ]
        };

        const known = knownErrors[error.message];

        if (known) {
            return res.status(known[0]).json({
                success: false,
                message: known[1]
            });
        }

        console.error("Smart assignment controller error:", error);

        return res.status(500).json({
            success: false,
            message: "Smart assignment failed."
        });
    }
}

module.exports = {
    autoAssignIssue
};