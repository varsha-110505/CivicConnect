const express = require("express");

const officerOnboardingController = require("../controllers/officerOnboardingController");
const officerActivationController = require("../controllers/officerActivationController");

const {
    authenticateToken
} = require("../middleware/authMiddleware");

const {
    authorizeRoles
} = require("../middleware/roleMiddleware");

const officerAvailabilityController = require(
    "../controllers/officerAvailabilityController"
);

const router = express.Router();

// --------------------------------------------------
// PUBLIC ROUTES
// --------------------------------------------------

// Submit an officer application
router.post(
    "/applications",
    officerOnboardingController.createApplication
);

// Activate an approved officer account
router.post(
    "/activate",
    officerActivationController.activateOfficer
);

// --------------------------------------------------
// ADMIN ROUTES
// Department Admin (3) / System Admin (4)
// --------------------------------------------------

// List applications for review
router.get(
    "/applications",
    authenticateToken,
    authorizeRoles(3, 4),
    officerOnboardingController.listApplications
);

// Approve an application
router.post(
    "/applications/:id/approve",
    authenticateToken,
    authorizeRoles(3, 4),
    officerOnboardingController.approveApplication
);

// Reject an application
router.post(
    "/applications/:id/reject",
    authenticateToken,
    authorizeRoles(3, 4),
    officerOnboardingController.rejectApplication
);

// List officers
router.get(
    "/",
    authenticateToken,
    authorizeRoles(3, 4),
    officerOnboardingController.listOfficers
);

// Get officer details, including assigned and solved issues
router.get(
    "/:id",
    authenticateToken,
    authorizeRoles(3, 4),
    officerOnboardingController.getOfficerDetails
);

// Officer's own availability
router.get(
    "/me/availability",
    authenticateToken,
    authorizeRoles(2),
    officerAvailabilityController.getMyAvailability
);

router.patch(
    "/me/availability",
    authenticateToken,
    authorizeRoles(2),
    officerAvailabilityController.updateMyAvailability
);

module.exports = router;