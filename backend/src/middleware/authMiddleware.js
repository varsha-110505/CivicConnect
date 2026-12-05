const jwt = require("jsonwebtoken");
const pool = require("../config/db");


// --------------------------------------------------
// AUTHENTICATION MIDDLEWARE
// --------------------------------------------------

async function authenticateToken(req, res, next) {
    try {
        const authHeader =
            req.headers.authorization;

        if (!authHeader) {
            return res.status(401).json({
                success: false,
                message: "Authentication token required"
            });
        }

        const [scheme, token] =
            authHeader.split(" ");

        if (
            scheme !== "Bearer" ||
            !token
        ) {
            return res.status(401).json({
                success: false,
                message: "Invalid authorization header"
            });
        }

        // Verify JWT
        const decoded =
            jwt.verify(
                token,
                process.env.JWT_SECRET
            );

        const userId =
            decoded.id ??
            decoded.userId;

        if (!userId) {
            return res.status(401).json({
                success: false,
                message: "Invalid authentication token"
            });
        }

        // Get fresh user information
        const result = await pool.query(
            `
            SELECT
                id,
                name,
                email,
                role_id,
                department_id
            FROM users
            WHERE id = $1
            `,
            [userId]
        );

        if (result.rows.length === 0) {
            return res.status(401).json({
                success: false,
                message: "User account no longer exists"
            });
        }

        // Attach current database user
        req.user = result.rows[0];

        next();

    } catch (error) {

        if (
            error.name === "TokenExpiredError"
        ) {
            return res.status(401).json({
                success: false,
                message: "Authentication token expired"
            });
        }

        if (
            error.name === "JsonWebTokenError"
        ) {
            return res.status(401).json({
                success: false,
                message: "Invalid authentication token"
            });
        }

        console.error(
            "Authentication error:",
            error
        );

        return res.status(500).json({
            success: false,
            message: "Authentication failed"
        });
    }
}


module.exports = {
    authenticateToken
};