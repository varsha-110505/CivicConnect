const { Server } = require("socket.io");
const jwt = require("jsonwebtoken");
const pool = require("./db");

let io;

function initializeSocket(server) {
    const allowedOrigins = (
        process.env.FRONTEND_URL || "http://localhost:5173"
    )
        .split(",")
        .map((origin) => origin.trim())
        .filter(Boolean);

    io = new Server(server, {
        cors: {
            origin: allowedOrigins,
            methods: ["GET", "POST"]
        }
    });

    // Authenticate every socket connection using the existing JWT.
    io.use(async (socket, next) => {
        try {
            const token = socket.handshake.auth?.token;

            if (!token) {
                return next(new Error("Authentication required"));
            }

            const decoded = jwt.verify(
                token,
                process.env.JWT_SECRET
            );

            const userId = Number(
                decoded.id ?? decoded.userId
            );

            if (!Number.isSafeInteger(userId) || userId <= 0) {
                return next(new Error("Invalid authentication token"));
            }

            // Confirm that the account still exists.
            const result = await pool.query(
                `
                SELECT id
                FROM users
                WHERE id = $1
                `,
                [userId]
            );

            if (result.rows.length === 0) {
                return next(new Error("User account not found"));
            }

            socket.data.userId = userId;

            next();

        } catch (error) {
            if (
                error.name === "TokenExpiredError" ||
                error.name === "JsonWebTokenError"
            ) {
                return next(new Error("Invalid or expired token"));
            }

            console.error("Socket authentication error:", error);

            return next(new Error("Socket authentication failed"));
        }
    });

    io.on("connection", (socket) => {
        const userId = socket.data.userId;

        // Each connection joins only its authenticated user's room.
        socket.join(`user_${userId}`);

        console.log(
            `Authenticated socket connected: user ${userId}`
        );

        socket.on("disconnect", () => {
            console.log(
                `Socket disconnected: user ${userId}`
            );
        });
    });

    console.log("Authenticated Socket.IO server initialized");

    return io;
}

function getIO() {
    if (!io) {
        throw new Error("Socket.IO not initialized");
    }

    return io;
}

module.exports = {
    initializeSocket,
    getIO
};