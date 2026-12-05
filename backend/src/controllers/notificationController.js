const pool = require("../config/db");

function getUserId(req) {
    return Number(req.user?.id ?? req.user?.userId);
}

function sendError(res, status, message) {
    return res.status(status).json({
        success: false,
        message
    });
}


// =====================================================
// GET NOTIFICATIONS
// GET /api/issues/notifications
// =====================================================

async function getNotifications(req, res) {
    try {
        const userId = getUserId(req);

        if (!Number.isSafeInteger(userId) || userId <= 0) {
            return sendError(res, 401, "User not authenticated");
        }

        const requestedLimit = Number(req.query.limit) || 20;
        const limit = Math.min(Math.max(requestedLimit, 1), 100);

        const offsetValue = Number(req.query.offset) || 0;
        const offset = Math.max(0, offsetValue);

        const unreadOnly = req.query.unreadOnly === "true";

        const result = await pool.query(
            `
            SELECT
                id,
                issue_id,
                type,
                title,
                message,
                is_read,
                created_at,
                read_at,
                metadata
            FROM notifications
            WHERE user_id = $1
              AND ($2::BOOLEAN = FALSE OR is_read = FALSE)
            ORDER BY created_at DESC, id DESC
            LIMIT $3 OFFSET $4
            `,
            [userId, unreadOnly, limit, offset]
        );

        const countResult = await pool.query(
            `
            SELECT
                COUNT(*)::INTEGER AS total,
                COUNT(*) FILTER (
                    WHERE is_read = FALSE
                )::INTEGER AS unread
            FROM notifications
            WHERE user_id = $1
            `,
            [userId]
        );

        return res.status(200).json({
            success: true,
            data: result.rows,
            pagination: {
                limit,
                offset,
                total: countResult.rows[0].total
            },
            unreadCount: countResult.rows[0].unread
        });

    } catch (error) {
        console.error("getNotifications error:", error);

        return sendError(
            res,
            500,
            "Failed to retrieve notifications"
        );
    }
}


// =====================================================
// GET UNREAD NOTIFICATION COUNT
// GET /api/issues/notifications/unread-count
// =====================================================

async function getUnreadCount(req, res) {
    try {
        const userId = getUserId(req);

        if (!Number.isSafeInteger(userId) || userId <= 0) {
            return sendError(res, 401, "User not authenticated");
        }

        const result = await pool.query(
            `
            SELECT COUNT(*)::INTEGER AS unread_count
            FROM notifications
            WHERE user_id = $1
              AND is_read = FALSE
            `,
            [userId]
        );

        return res.status(200).json({
            success: true,
            unreadCount: result.rows[0].unread_count
        });

    } catch (error) {
        console.error("getUnreadCount error:", error);

        return sendError(
            res,
            500,
            "Failed to retrieve unread notification count"
        );
    }
}


// =====================================================
// MARK ONE NOTIFICATION AS READ
// PATCH /api/issues/notifications/:id/read
// =====================================================

async function markAsRead(req, res) {
    try {
        const userId = getUserId(req);
        const notificationId = Number(req.params.id);

        if (!Number.isSafeInteger(userId) || userId <= 0) {
            return sendError(res, 401, "User not authenticated");
        }

        if (
            !Number.isSafeInteger(notificationId) ||
            notificationId <= 0
        ) {
            return sendError(res, 400, "Invalid notification ID");
        }

        const result = await pool.query(
            `
            UPDATE notifications
            SET
                is_read = TRUE,
                read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
            WHERE id = $1
              AND user_id = $2
            RETURNING id, is_read, read_at
            `,
            [notificationId, userId]
        );

        if (result.rows.length === 0) {
            return sendError(
                res,
                404,
                "Notification not found"
            );
        }

        return res.status(200).json({
            success: true,
            message: "Notification marked as read",
            data: result.rows[0]
        });

    } catch (error) {
        console.error("markAsRead error:", error);

        return sendError(
            res,
            500,
            "Failed to update notification"
        );
    }
}


// =====================================================
// MARK ALL NOTIFICATIONS AS READ
// PATCH /api/issues/notifications/read-all
// =====================================================

async function markAllAsRead(req, res) {
    try {
        const userId = getUserId(req);

        if (!Number.isSafeInteger(userId) || userId <= 0) {
            return sendError(res, 401, "User not authenticated");
        }

        const result = await pool.query(
            `
            UPDATE notifications
            SET
                is_read = TRUE,
                read_at = CURRENT_TIMESTAMP
            WHERE user_id = $1
              AND is_read = FALSE
            RETURNING id
            `,
            [userId]
        );

        return res.status(200).json({
            success: true,
            message: "All notifications marked as read",
            updatedCount: result.rowCount
        });

    } catch (error) {
        console.error("markAllAsRead error:", error);

        return sendError(
            res,
            500,
            "Failed to mark notifications as read"
        );
    }
}


module.exports = {
    getNotifications,
    getUnreadCount,
    markAsRead,
    markAllAsRead
};