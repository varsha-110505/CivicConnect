const express = require("express");
const issueController = require("../controllers/issueController");

const {
    authenticateToken,
} = require("../middleware/authMiddleware");

const {
    authorizeRoles,
} = require("../middleware/roleMiddleware");

const {
    uploadIssuePhotos,
} = require("../middleware/uploadMiddleware");

const smartAssignmentController = require(
    "../controllers/smartAssignmentController"
);
const issueEscalationController = require(
    "../controllers/issueEscalationController"
);
const notificationController = require("../controllers/notificationController");

const duplicateController = require(
    "../controllers/duplicateController"
);
const router = express.Router();

// --------------------------------------------------
// CITIZEN
// --------------------------------------------------

// Analyze a photo with Gemini without creating a report.
router.post(
    "/analyze-image",
    authenticateToken,
    authorizeRoles(1),
    uploadIssuePhotos,
    issueController.analyzeIssueImage
);

// Create an issue with optional photos.
router.post(
    "/",
    authenticateToken,
    authorizeRoles(1),
    uploadIssuePhotos,
    issueController.createIssue
);

// Get the citizen's own issues.
router.get(
    "/my",
    authenticateToken,
    authorizeRoles(1),
    issueController.getMyIssues
);

// --------------------------------------------------
// OFFICER
// --------------------------------------------------

// Get issues assigned to the logged-in officer.
router.get(
    "/assigned",
    authenticateToken,
    authorizeRoles(2),
    issueController.getAssignedIssues
);

// Update the status of an assigned issue.
router.patch(
    "/:id/status",
    authenticateToken,
    authorizeRoles(1, 2, 3, 4),
    issueController.updateIssueStatus
);
router.post(
    "/:id/resolution-evidence",
    authenticateToken,
    authorizeRoles(2),
    uploadIssuePhotos,
    issueController.uploadResolutionEvidence
);
// --------------------------------------------------
// DEPARTMENT ADMIN / SYSTEM ADMIN
// --------------------------------------------------
router.get(
    "/department",
    authenticateToken,
    authorizeRoles(3, 4),
    issueController.getDepartmentIssues
);

router.get(
    "/workload",
    authenticateToken,
    authorizeRoles(3, 4),
    issueController.getOfficerWorkload
);

router.post(
    "/:id/assign",
    authenticateToken,
    authorizeRoles(3, 4),
    issueController.assignIssue
);

// View SLA escalations
router.get(
    "/escalations",
    authenticateToken,
    authorizeRoles(3, 4),
    issueEscalationController.getEscalations
);

// --------------------------------------------------
// NOTIFICATIONS
// --------------------------------------------------

// Get notifications for the logged-in user
router.get(
    "/notifications",
    authenticateToken,
    notificationController.getNotifications
);

// Get unread notification count
router.get(
    "/notifications/unread-count",
    authenticateToken,
    notificationController.getUnreadCount
);

// Mark all notifications as read
router.patch(
    "/notifications/read-all",
    authenticateToken,
    notificationController.markAllAsRead
);

// Mark one notification as read
router.patch(
    "/notifications/:id/read",
    authenticateToken,
    notificationController.markAsRead
);

// --------------------------------------------------
// DUPLICATE ISSUE REVIEW
// --------------------------------------------------

// Retrieve duplicate candidates for administrators.
router.get(
    "/duplicates",
    authenticateToken,
    authorizeRoles(3, 4),
    duplicateController.getDuplicateCandidates
);

// Confirm or reject a duplicate candidate.
router.patch(
    "/duplicates/:candidateId/review",
    authenticateToken,
    authorizeRoles(3, 4),
    duplicateController.reviewDuplicateCandidate
);
// --------------------------------------------------
// PHOTO RETRIEVAL
// --------------------------------------------------

router.get(
    "/:issueId/attachments/:attachmentId",
    authenticateToken,
    authorizeRoles(1, 2, 3, 4),
    issueController.getIssueAttachment
);

// --------------------------------------------------
// COMMON
// --------------------------------------------------

router.get(
    "/:id",
    authenticateToken,
    authorizeRoles(1, 2, 3, 4),
    issueController.getIssueById
);

router.get(
    "/:id/history",
    authenticateToken,
    authorizeRoles(1, 2, 3, 4),
    issueController.getIssueHistory
);

// Smart officer assignment
router.post(
    "/:id/auto-assign",
    authenticateToken,
    authorizeRoles(3, 4),
    smartAssignmentController.autoAssignIssue
);



module.exports = router;