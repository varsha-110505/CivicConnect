
const amqp = require("amqplib");

let connection;
let channel;

const MAIN_QUEUE = "issue_ai_processing";
const RETRY_QUEUE = "issue_ai_retry";
const DEAD_QUEUE = "issue_ai_dead";

async function connectRabbitMQ() {
    connection = await amqp.connect(
        process.env.RABBITMQ_URL || "amqp://localhost:5672"
    );

    channel = await connection.createChannel();

    // Main processing queue
    await channel.assertQueue(MAIN_QUEUE, {
        durable: true
    });

    // Retry queue: messages return to the main queue
    // automatically after the configured delay.
    const retryDelay = Math.max(
        Number(process.env.AI_RETRY_DELAY_MS) || 30000,
        1000
    );

    await channel.assertQueue(RETRY_QUEUE, {
        durable: true,
        arguments: {
            "x-message-ttl": retryDelay,
            "x-dead-letter-exchange": "",
            "x-dead-letter-routing-key": MAIN_QUEUE
        }
    });

    // Permanently failed messages
    await channel.assertQueue(DEAD_QUEUE, {
        durable: true
    });

    console.log("RabbitMQ connected successfully");
    console.log(`AI retry delay: ${retryDelay} ms`);
    console.log("AI retry and dead-letter queues ready");

    connection.on("error", (error) => {
        console.error("RabbitMQ connection error:", error.message);
    });

    connection.on("close", () => {
        console.error("RabbitMQ connection closed");
        channel = null;
    });
}

function getChannel() {
    if (!channel) {
        throw new Error("RabbitMQ channel not initialized");
    }

    return channel;
}

module.exports = {
    connectRabbitMQ,
    getChannel
};
