const express = require("express");
const cors = require("cors");

const categoryRoutes = require("./routes/categoryRoutes");
const authRoutes = require("./routes/authRoutes");
const issueRoutes = require("./routes/issueRoutes");
const officerOnboardingRoutes = require("./routes/officerOnboardingRoutes");

const { authenticateToken } = require("./middleware/authMiddleware");
const { authorizeRoles } = require("./middleware/roleMiddleware");

const app = express();

// --------------------------------------------------
// MIDDLEWARE
// --------------------------------------------------

const allowedOrigins = (
    process.env.FRONTEND_URL || "http://localhost:5173"
)
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

app.use(
    cors({
        origin: allowedOrigins
    })
);

app.use(express.json());

// --------------------------------------------------
// HEALTH CHECK
// --------------------------------------------------

app.get("/api/health", (req, res) => {
    res.status(200).json({
        status: "ok",
        message: "Civic Issue Platform API is running"
    });
});

// --------------------------------------------------
// APPLICATION ROUTES
// --------------------------------------------------

app.use("/api/categories", categoryRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/issues", issueRoutes);

// Officer applications, approvals and officer directory
app.use("/api/officer-onboarding", officerOnboardingRoutes);

// --------------------------------------------------
// AUTHENTICATION TEST ROUTE
// --------------------------------------------------

app.get(
    "/api/auth/me",
    authenticateToken,
    (req, res) => {
        res.status(200).json({
            success: true,
            user: req.user
        });
    }
);

// --------------------------------------------------
// ROLE-BASED TEST ROUTES
// --------------------------------------------------

// Citizen-only route
app.get(
    "/api/test/citizen",
    authenticateToken,
    authorizeRoles(1),
    (req, res) => {
        res.status(200).json({
            success: true,
            message: "Citizen-only resource accessed",
            user: req.user
        });
    }
);

// Admin-only route
app.get(
    "/api/test/admin",
    authenticateToken,
    authorizeRoles(3, 4),
    (req, res) => {
        res.status(200).json({
            success: true,
            message: "Admin resource accessed"
        });
    }
);

// --------------------------------------------------
// EXPORT
// --------------------------------------------------

module.exports = app;