const pool = require("../config/db");
const { getIO } = require("../config/socket");

const CHANNEL = "civicconnect_notifications";

let listenerClient = null;
let reconnectTimer = null;
let stopping = false;

async function emitStoredNotification(payloadText) {
    let event;

    try {
        event = JSON.parse(payloadText);
    } catch (error) {
        console.error("[Notification Listener] Invalid notification payload:", error);
        return;
    }

    const notificationId = Number(event.notification_id);
    const userId = Number(event.user_id);

    if (
        !Number.isSafeInteger(notificationId) ||
        notificationId <= 0 ||
        !Number.isSafeInteger(userId) ||
        userId <= 0
    ) {
        console.error("[Notification Listener] Invalid notification IDs.");
        return;
    }

    try {
        // Fetch the complete notification from PostgreSQL.
        const result = await pool.query(
            `SELECT
                id,
                user_id,
                issue_id,
                type,
                title,
                message,
                is_read,
                created_at,
                read_at,
                metadata
             FROM notifications
             WHERE id = $1 AND user_id = $2`,
            [notificationId, userId]
        );

        if (result.rows.length === 0) {
            return;
        }

        // Deliver only to the authenticated user's private room.
        const io = getIO();

        io.to(`user_${userId}`).emit(
            "notification:new",
            result.rows[0]
        );

    } catch (error) {
        console.error(
            "[Notification Listener] Realtime broadcast failed:",
            error
        );
    }
}

function scheduleReconnect() {
    if (stopping || reconnectTimer) {
        return;
    }

    reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        void connectListener();
    }, 5000);

    if (typeof reconnectTimer.unref === "function") {
        reconnectTimer.unref();
    }
}

async function connectListener() {
    if (stopping || listenerClient) {
        return;
    }

    let client;

    try {
        client = await pool.connect();
        listenerClient = client;

        client.on("notification", (message) => {
            if (
                message.channel === CHANNEL &&
                message.payload
            ) {
                void emitStoredNotification(message.payload);
            }
        });

        client.on("error", (error) => {
            console.error(
                "[Notification Listener] PostgreSQL connection error:",
                error
            );

            if (listenerClient === client) {
                listenerClient = null;
            }

            try {
                client.release(true);
            } catch (releaseError) {
                console.error(
                    "[Notification Listener] Client release failed:",
                    releaseError
                );
            }

            scheduleReconnect();
        });

        client.on("end", () => {
            if (listenerClient === client) {
                listenerClient = null;
                scheduleReconnect();
            }
        });

        await client.query(`LISTEN ${CHANNEL}`);

        console.log(
            "[Notification Listener] Listening for new notifications."
        );

    } catch (error) {
        console.error(
            "[Notification Listener] Unable to start:",
            error
        );

        if (listenerClient === client) {
            listenerClient = null;
        }

        if (client) {
            try {
                client.release(true);
            } catch (releaseError) {
                console.error(
                    "[Notification Listener] Client release failed:",
                    releaseError
                );
            }
        }

        scheduleReconnect();
    }
}

async function startNotificationListener() {
    stopping = false;
    await connectListener();
}

async function stopNotificationListener() {
    stopping = true;

    if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
    }

    if (listenerClient) {
        const client = listenerClient;
        listenerClient = null;

        try {
            await client.query(`UNLISTEN ${CHANNEL}`);
        } catch (error) {
            console.error(
                "[Notification Listener] UNLISTEN failed:",
                error
            );
        }

        try {
            client.release();
        } catch (error) {
            console.error(
                "[Notification Listener] Client release failed:",
                error
            );
        }
    }
}

module.exports = {
    startNotificationListener,
    stopNotificationListener
};