const fs = require("fs/promises");
const path = require("path");

const issueService = require("../services/issueService");
const { uploadDirectory } = require("../middleware/uploadMiddleware");

// --------------------------------------------------
// HELPERS
// --------------------------------------------------

function getUserId(req) {
    return req.user?.id ?? req.user?.userId;
}

async function removeUploadedFiles(files = []) {
    await Promise.all(
        files.map(async (file) => {
            try {
                await fs.unlink(file.path);
            } catch (error) {
                if (error.code !== "ENOENT") {
                    console.error(
                        "Unable to remove uploaded file:",
                        error.message
                    );
                }
            }
        })
    );
}

function getKnownAssignmentError(message) {
    const errors = {
        ISSUE_NOT_FOUND: "Issue not found",
        INVALID_ISSUE_STATUS:
            "Issue cannot be assigned in its current state",
        OFFICER_NOT_FOUND: "Officer not found",
        USER_NOT_OFFICER: "Selected user is not an officer",
        OFFICER_HAS_NO_DEPARTMENT:
            "Officer has no department",
        NOT_AUTHORIZED_TO_ASSIGN:
            "You are not authorized to assign issues",
        DEPARTMENT_MISMATCH:
            "Officer belongs to another department",
        ISSUE_DEPARTMENT_MISMATCH:
            "This issue belongs to another department",
        INVALID_STATUS_TRANSITION:
            "Invalid status transition",
        RESOLUTION_EVIDENCE_REQUIRED:
            "Upload resolution evidence before marking the issue resolved.",
        NO_ACTIVE_ASSIGNMENT:
            "Issue has no active officer assignment",
        NOT_ASSIGNED_OFFICER:
            "You are not the officer assigned to this issue",
        USER_NOT_FOUND: "User not found",
        NOT_ISSUE_OWNER: "Only the reporting citizen can perform this action",
        DEPARTMENT_MISMATCH:
    "You cannot manage issues belonging to another department",
    };

    return errors[message];
}

// --------------------------------------------------
// CREATE ISSUE WITH OPTIONAL PHOTOS
// --------------------------------------------------

async function createIssue(req, res) {
    const files = req.files || [];

    try {
        const userId = getUserId(req);

        if (!userId) {
            await removeUploadedFiles(files);

            return res.status(401).json({
                success: false,
                message: "User not authenticated",
            });
        }

        const {
            title,
            description,
            categoryId,
            latitude,
            longitude,
            address,
            citizenSeverity,
        } = req.body;

        if (
            typeof title !== "string" ||
            !title.trim() ||
            typeof description !== "string" ||
            !description.trim() ||
            !categoryId ||
            !Number.isInteger(Number(categoryId))
        ) {
            await removeUploadedFiles(files);

            return res.status(400).json({
                success: false,
                message:
                    "Valid title, description and category are required",
            });
        }

        if (
            (latitude !== undefined && !Number.isFinite(Number(latitude))) ||
            (longitude !== undefined && !Number.isFinite(Number(longitude)))
        ) {
            await removeUploadedFiles(files);

            return res.status(400).json({
                success: false,
                message: "Invalid issue coordinates",
            });
        }

        const attachments = files.map((file) => ({
            fileName: file.originalname,
            storedName: file.filename,
            mimeType: file.mimetype,
            fileSize: file.size,
        }));

        const issue = await issueService.createIssue({
            title: title.trim(),
            description: description.trim(),
            categoryId: Number(categoryId),
            reportedBy: userId,
            latitude:
                latitude !== undefined ? Number(latitude) : null,
            longitude:
                longitude !== undefined ? Number(longitude) : null,
            address:
                typeof address === "string"
                    ? address.trim() || null
                    : null,
            citizenSeverity:
                citizenSeverity !== undefined
                    ? Number(citizenSeverity)
                    : 3,
            attachments,
        });

        return res.status(201).json({
            success: true,
            message: "Issue created successfully",
            data: issue,
        });
    } catch (error) {
        console.error("createIssue controller error:", error);

        await removeUploadedFiles(files);

        return res.status(500).json({
            success: false,
            message: "Failed to create issue",
        });
    }
}

// --------------------------------------------------
// GET CITIZEN ISSUES
// --------------------------------------------------

async function getMyIssues(req, res) {
    try {
        const userId = getUserId(req);

        if (!userId) {
            return res.status(401).json({
                success: false,
                message: "User not authenticated",
            });
        }

        const issues = await issueService.getIssuesByUser(userId);

        return res.status(200).json({
            success: true,
            data: issues,
        });
    } catch (error) {
        console.error("getMyIssues controller error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to load issues",
        });
    }
}

// --------------------------------------------------
// GET OFFICER QUEUE
// --------------------------------------------------

async function getAssignedIssues(req, res) {
    try {
        const userId = getUserId(req);

        if (!userId) {
            return res.status(401).json({
                success: false,
                message: "User not authenticated",
            });
        }

        const issues = await issueService.getAssignedIssues(userId);

        return res.status(200).json({
            success: true,
            data: issues,
        });
    } catch (error) {
        console.error("getAssignedIssues controller error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to load assigned issues",
        });
    }
}

// --------------------------------------------------
// GET DEPARTMENT ISSUES
// --------------------------------------------------

async function getDepartmentIssues(req, res) {
    try {
        const roleId = Number(req.user?.role_id);

        if (![3, 4].includes(roleId)) {
            return res.status(403).json({
                success: false,
                message: "You are not authorized to view these issues",
            });
        }

        // System administrators can view all departments.
        const departmentId =
            roleId === 4
                ? null
                : Number(req.user?.department_id);

        // Department administrators must have a valid department.
        if (
            roleId === 3 &&
            (!Number.isSafeInteger(departmentId) || departmentId <= 0)
        ) {
            return res.status(400).json({
                success: false,
                message: "No valid department is associated with this account",
            });
        }

        const issues =
            await issueService.getDepartmentIssues(departmentId);

        return res.status(200).json({
            success: true,
            data: issues,
        });
    } catch (error) {
        console.error("getDepartmentIssues controller error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to load issues",
        });
    }
}

// --------------------------------------------------
// GET SINGLE ISSUE
// --------------------------------------------------

async function getIssueById(req, res) {
    try {
        const issueId = Number(req.params.id);

        if (!Number.isSafeInteger(issueId) || issueId <= 0) {
            return res.status(400).json({
                success: false,
                message: "Invalid issue ID",
            });
        }

        const accessContext = {
            userId: getUserId(req),
            roleId: Number(req.user?.role_id),
            departmentId: req.user?.department_id ?? null,
        };

        const allowed = await issueService.canAccessIssue(
            issueId,
            accessContext
        );

        if (!allowed) {
            return res.status(404).json({
                success: false,
                message: "Issue not found",
            });
        }

        const issue = await issueService.getIssueById(issueId);

        if (!issue) {
            return res.status(404).json({
                success: false,
                message: "Issue not found",
            });
        }

        return res.status(200).json({
            success: true,
            data: issue,
        });
    } catch (error) {
        console.error("getIssueById controller error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to load issue",
        });
    }
}

// --------------------------------------------------
// GET OFFICER WORKLOAD
// --------------------------------------------------

async function getOfficerWorkload(req, res) {
    try {
        const departmentId = req.user?.department_id;

        if (!departmentId) {
            return res.status(400).json({
                success: false,
                message: "No department is associated with this user",
            });
        }

        const workload =
            await issueService.getOfficerWorkload(departmentId);

        return res.status(200).json({
            success: true,
            data: workload,
        });
    } catch (error) {
        console.error("getOfficerWorkload controller error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to load officer workload",
        });
    }
}

// --------------------------------------------------
// MANUAL ASSIGNMENT
// --------------------------------------------------

async function assignIssue(req, res) {
    try {
        const issueId = Number(req.params.id);
        const officerId = Number(req.body.officerId);
        const assignedBy = getUserId(req);

        if (
            !Number.isSafeInteger(issueId) ||
            issueId <= 0 ||
            !Number.isSafeInteger(officerId) ||
            officerId <= 0
        ) {
            return res.status(400).json({
                success: false,
                message: "Issue ID and officer ID are required",
            });
        }

        const result = await issueService.assignIssue(
            issueId,
            officerId,
            assignedBy
        );

        return res.status(200).json({
            success: true,
            message: "Issue assigned successfully",
            data: result,
        });
    } catch (error) {
        console.error("assignIssue controller error:", error);

        return res.status(400).json({
            success: false,
            message:
                getKnownAssignmentError(error.message) ||
                "Failed to assign issue",
        });
    }
}

// --------------------------------------------------
// UPDATE ISSUE STATUS
// --------------------------------------------------


async function updateIssueStatus(req, res) {
    try {
        const issueId = Number(req.params.id);
        const { status, reason } = req.body || {};
        const changedBy = getUserId(req);

        if (
            !Number.isSafeInteger(issueId) ||
            issueId <= 0 ||
            typeof status !== "string" ||
            !status.trim()
        ) {
            return res.status(400).json({
                success: false,
                message: "Valid issue ID and status are required"
            });
        }

        const result = await issueService.updateIssueStatus(
            issueId,
            status,
            changedBy,
            reason
        );

        return res.status(200).json({
            success: true,
            message: "Issue status updated successfully",
            data: result
        });

    } catch (error) {
        console.error("updateIssueStatus error:", error);

        const forbidden = [
            "NOT_ASSIGNED_OFFICER",
            "NOT_ISSUE_OWNER",
            "DEPARTMENT_MISMATCH"
        ].includes(error.message);

        const statusCode =
            error.message === "ISSUE_NOT_FOUND" ? 404 :
            error.message === "USER_NOT_FOUND" ? 401 :
            forbidden ? 403 : 400;

        return res.status(statusCode).json({
            success: false,
            message:
                getKnownAssignmentError(error.message) ||
                "Failed to update issue status"
        });
    }
}


// --------------------------------------------------
// GET ISSUE HISTORY
// --------------------------------------------------

async function getIssueHistory(req, res) {
    try {
        const issueId = Number(req.params.id);

        if (!Number.isSafeInteger(issueId) || issueId <= 0) {
            return res.status(400).json({
                success: false,
                message: "Invalid issue ID",
            });
        }

        const accessContext = {
            userId: getUserId(req),
            roleId: Number(req.user?.role_id),
            departmentId: req.user?.department_id ?? null,
        };

        const allowed = await issueService.canAccessIssue(
            issueId,
            accessContext
        );

        if (!allowed) {
            return res.status(404).json({
                success: false,
                message: "Issue not found",
            });
        }

        const history = await issueService.getIssueHistory(issueId);

        return res.status(200).json({
            success: true,
            data: history,
        });
    } catch (error) {
        console.error("getIssueHistory controller error:", error);

        return res.status(500).json({
            success: false,
            message: "Failed to load issue history",
        });
    }
}

// --------------------------------------------------
// GEMINI IMAGE ANALYSIS
// --------------------------------------------------

async function analyzeIssueImage(req, res) {
    const files = req.files || [];

    try {
        if (files.length !== 1) {
            return res.status(400).json({
                success: false,
                message: "Please upload exactly one photo for analysis.",
            });
        }

        const file = files[0];

        const allowedTypes = [
            "image/jpeg",
            "image/png",
            "image/webp",
        ];

        if (!allowedTypes.includes(file.mimetype)) {
            return res.status(400).json({
                success: false,
                message: "Use a JPG, PNG, or WebP image.",
            });
        }

        // Read the temporary upload.
        const imageBuffer = await fs.readFile(file.path);

        // Forward the photo to the Python AI service.
        const formData = new FormData();

        formData.append(
            "file",
            new Blob([imageBuffer], {
                type: file.mimetype,
            }),
            file.originalname
        );

        const aiServiceUrl = (
            process.env.AI_SERVICE_URL ||
            "http://localhost:8000"
        ).replace(/\/+$/, "");

        const response = await fetch(
            `${aiServiceUrl}/predict-image`,
            {
                method: "POST",
                body: formData,
            }
        );

        const result = await response.json().catch(() => ({}));

        if (!response.ok) {
            console.error(
                "AI image analysis failed:",
                result.detail || response.status
            );

            return res.status(502).json({
                success: false,
                message:
                    result.detail ||
                    "Image analysis failed. Please choose a category manually.",
            });
        }

        return res.status(200).json({
            success: true,
            data: result,
        });
    } catch (error) {
        console.error("Image analysis controller error:", error);

        return res.status(502).json({
            success: false,
            message:
                "Image analysis is unavailable. You can still report the issue manually.",
        });
    } finally {
        await removeUploadedFiles(files);
    }
}


async function uploadResolutionEvidence(req, res) {
    const files = req.files || [];

    try {
        const issueId = Number(req.params.id);
        const officerId = getUserId(req);

        if (
            !Number.isSafeInteger(issueId) ||
            issueId <= 0 ||
            !officerId ||
            files.length === 0
        ) {
            await removeUploadedFiles(files);

            return res.status(400).json({
                success: false,
                message: "Issue ID and at least one evidence photo are required."
            });
        }

        const attachments = files.map((file) => ({
            fileName: file.originalname,
            storedName: file.filename,
            mimeType: file.mimetype,
            fileSize: file.size
        }));

        const saved = await issueService.addResolutionEvidence(
            issueId,
            officerId,
            attachments
        );

        return res.status(201).json({
            success: true,
            message: "Resolution evidence uploaded successfully.",
            data: saved
        });

    } catch (error) {
        await removeUploadedFiles(files);

        console.error("Resolution evidence upload failed:", error);

        const statusCode =
            error.message === "ISSUE_NOT_FOUND" ? 404 :
            error.message === "NOT_ASSIGNED_OFFICER" ? 403 :
            error.message === "ISSUE_NOT_IN_PROGRESS" ? 400 :
            500;

        const messages = {
            ISSUE_NOT_FOUND: "Issue not found.",
            NOT_ASSIGNED_OFFICER:
                "Only the assigned officer can upload resolution evidence.",
            ISSUE_NOT_IN_PROGRESS:
                "Evidence can only be uploaded while work is in progress."
        };

        return res.status(statusCode).json({
            success: false,
            message:
                messages[error.message] ||
                "Unable to upload resolution evidence."
        });
    }
}

// --------------------------------------------------
// VIEW AN ISSUE PHOTO
// --------------------------------------------------

async function getIssueAttachment(req, res) {
    try {
        const issueId = Number(req.params.issueId);
        const attachmentId = Number(req.params.attachmentId);
        const userId = getUserId(req);

        if (
            !Number.isSafeInteger(issueId) ||
            issueId <= 0 ||
            !Number.isSafeInteger(attachmentId) ||
            attachmentId <= 0 ||
            !userId
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid attachment request",
            });
        }

        const attachment =
            await issueService.getIssueAttachment(
                attachmentId,
                {
                    issueId,
                    userId,
                    roleId: req.user?.role_id,
                    departmentId: req.user?.department_id,
                }
            );

        if (!attachment) {
            return res.status(404).json({
                success: false,
                message: "Photo not found",
            });
        }

        const allowedMimeTypes = new Set([
            "image/jpeg",
            "image/png",
            "image/webp",
        ]);

        if (
            !allowedMimeTypes.has(attachment.mime_type) ||
            typeof attachment.stored_name !== "string" ||
            path.basename(attachment.stored_name) !==
                attachment.stored_name
        ) {
            return res.status(404).json({
                success: false,
                message: "Photo not found",
            });
        }

        const filePath = path.join(
            uploadDirectory,
            attachment.stored_name
        );

        res.setHeader(
            "Content-Type",
            attachment.mime_type
        );
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Cache-Control", "private, no-store");
        res.setHeader("Content-Disposition", "inline");

        return res.sendFile(filePath, (error) => {
            if (error && !res.headersSent) {
                console.error(
                    "Photo retrieval error:",
                    error.message
                );

                res.status(404).json({
                    success: false,
                    message: "Photo file not found",
                });
            }
        });
    } catch (error) {
        console.error(
            "getIssueAttachment controller error:",
            error
        );

        return res.status(500).json({
            success: false,
            message: "Failed to retrieve photo",
        });
    }
}

// --------------------------------------------------
// EXPORTS
// --------------------------------------------------

module.exports = {
    createIssue,
    getMyIssues,
    getAssignedIssues,
    getDepartmentIssues,
    getIssueById,
    getOfficerWorkload,
    assignIssue,
    updateIssueStatus,
    getIssueHistory,
    analyzeIssueImage,
    getIssueAttachment,
    uploadResolutionEvidence,
};