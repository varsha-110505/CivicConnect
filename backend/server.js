const http = require("http");

const app = require("./src/app");
const pool = require("./src/config/db");

const {
    connectRabbitMQ
} = require("./src/config/rabbitmq");

const {
    startAIWorker
} = require("./src/workers/aiWorker");

const {
    initializeSocket
} = require("./src/config/socket");

const {
    startSlaMonitor
} = require("./src/workers/slaMonitor");
const {
    startNotificationListener
} = require("./src/workers/notificationBroadcaster");

const PORT = process.env.PORT || 5000;

async function startServer() {
    try {
        await pool.query("SELECT 1");
        console.log("PostgreSQL connected successfully");

        await connectRabbitMQ();
        await startAIWorker();

        const server = http.createServer(app);

        initializeSocket(server);

        server.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);

    startSlaMonitor();
    startNotificationListener();
});

    } catch (error) {
        console.error(
            "Server startup failed:",
            error.message
        );

        process.exit(1);
    }
}

startServer();