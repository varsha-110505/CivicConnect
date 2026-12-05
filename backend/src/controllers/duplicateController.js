const duplicateService = require("../services/duplicateService");

// --------------------------------------------------
// GET DUPLICATE CANDIDATES
// --------------------------------------------------

async function getDuplicateCandidates(req, res) {
    try {
        const roleId = Number(req.user?.role_id);

        if (![3, 4].includes(roleId)) {
            return res.status(403).json({
                success: false,
                message: "Only administrators can review duplicates."
            });
        }

        const status = String(
            req.query.status || "PENDING"
        ).toUpperCase();

        const allowedStatuses = [
            "PENDING",
            "CONFIRMED",
            "REJECTED"
        ];

        if (!allowedStatuses.includes(status)) {
            return res.status(400).json({
                success: false,
                message: "Invalid duplicate status."
            });
        }

        const requestedLimit = Number(req.query.limit || 50);

        const limit = Number.isFinite(requestedLimit)
            ? Math.min(100, Math.max(1, Math.floor(requestedLimit)))
            : 50;

        const departmentId =
            roleId === 3
                ? Number(req.user?.department_id)
                : null;

        if (
            roleId === 3 &&
            (!Number.isSafeInteger(departmentId) || departmentId <= 0)
        ) {
            return res.status(403).json({
                success: false,
                message: "No valid department is associated with this account."
            });
        }

        const candidates =
            await duplicateService.getDuplicateCandidates({
                status,
                roleId,
                departmentId,
                limit
            });

        return res.status(200).json({
            success: true,
            count: candidates.length,
            data: candidates
        });

    } catch (error) {
        console.error("getDuplicateCandidates error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to load duplicate candidates."
        });
    }
}


// --------------------------------------------------
// REVIEW DUPLICATE CANDIDATE
// --------------------------------------------------

async function reviewDuplicateCandidate(req, res) {
    try {
        const candidateId = Number(req.params.candidateId);
        const reviewerId = Number(
            req.user?.id ?? req.user?.userId
        );
        const roleId = Number(req.user?.role_id);

        const decision = String(
            req.body?.decision || ""
        ).toUpperCase();

        const reviewNotes =
            typeof req.body?.reviewNotes === "string"
                ? req.body.reviewNotes.trim()
                : null;

        if (
            !Number.isSafeInteger(candidateId) ||
            candidateId <= 0 ||
            !Number.isSafeInteger(reviewerId) ||
            reviewerId <= 0
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid candidate or reviewer ID."
            });
        }

        if (![3, 4].includes(roleId)) {
            return res.status(403).json({
                success: false,
                message: "Only administrators can review duplicates."
            });
        }

        if (!["CONFIRMED", "REJECTED"].includes(decision)) {
            return res.status(400).json({
                success: false,
                message: "Decision must be CONFIRMED or REJECTED."
            });
        }

        if (reviewNotes && reviewNotes.length > 1000) {
            return res.status(400).json({
                success: false,
                message: "Review notes cannot exceed 1000 characters."
            });
        }

        const departmentId =
            roleId === 3
                ? Number(req.user?.department_id)
                : null;

        if (
            roleId === 3 &&
            (!Number.isSafeInteger(departmentId) || departmentId <= 0)
        ) {
            return res.status(403).json({
                success: false,
                message: "No valid department is associated with this account."
            });
        }

        const result =
            await duplicateService.reviewDuplicateCandidate({
                candidateId,
                decision,
                reviewerId,
                roleId,
                departmentId,
                reviewNotes
            });

        return res.status(200).json({
            success: true,
            message:
                decision === "CONFIRMED"
                    ? "Duplicate confirmed. Issue marked as a duplicate."
                    : "Duplicate candidate rejected.",
            data: result
        });

    } catch (error) {
        const knownErrors = {
            DUPLICATE_CANDIDATE_NOT_FOUND: [
                404,
                "Duplicate candidate not found."
            ],
            DUPLICATE_ALREADY_REVIEWED: [
                409,
                "This duplicate candidate has already been reviewed."
            ],
            ISSUE_NOT_FOUND: [
                404,
                "Associated issue not found."
            ],
            ISSUE_NOT_ELIGIBLE_FOR_DUPLICATE: [
                409,
                "This issue cannot be marked as a duplicate in its current state."
            ],
            INVALID_DUPLICATE_DECISION: [
                400,
                "Invalid duplicate review decision."
            ]
        };

        const known = knownErrors[error.message];

        if (known) {
            return res.status(known[0]).json({
                success: false,
                message: known[1]
            });
        }

        console.error("reviewDuplicateCandidate error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to review duplicate candidate."
        });
    }
}

module.exports = {
    getDuplicateCandidates,
    reviewDuplicateCandidate
};