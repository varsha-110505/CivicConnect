const { getChannel } = require("../config/rabbitmq");
const pool = require("../config/db");

const issueRepository = require("../repositories/issueRepository");

const {
    assignIssueIntelligently
} = require("../services/smartAssignmentService");


// --------------------------------------------------
// PROCESS ONE AI JOB
// --------------------------------------------------

async function processAIJob(job) {
    const {
        issueId,
        description
    } = job;

    try {

        // ------------------------------------------
        // GET ISSUE INFORMATION
        // ------------------------------------------

        const issueResult = await pool.query(
            `
            SELECT
                i.id,
                i.category_id,
                c.name AS current_category,
                i.citizen_severity,
                i.latitude,
                i.longitude
            FROM issues i
            LEFT JOIN issue_categories c
                ON c.id = i.category_id
            WHERE i.id = $1
            `,
            [issueId]
        );

        if (issueResult.rows.length === 0) {
            throw new Error(
                `Issue ${issueId} not found`
            );
        }

        const issue = issueResult.rows[0];


        // ------------------------------------------
        // 1. AI CATEGORY PREDICTION
        // ------------------------------------------

        const categoryResponse = await fetch(
            `${process.env.AI_SERVICE_URL}/predict`,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    description
                })
            }
        );

        if (!categoryResponse.ok) {
            throw new Error(
                `Category AI request failed: ${categoryResponse.status}`
            );
        }

        const categoryPrediction =
            await categoryResponse.json();

        console.log(
            `AI category for issue ${issueId}:`,
            categoryPrediction
        );


        // ------------------------------------------
        // FIND AI CATEGORY IN DATABASE
        // ------------------------------------------

        const categoryResult = await pool.query(
            `
            SELECT
                id,
                name
            FROM issue_categories
            WHERE name = $1
            LIMIT 1
            `,
            [categoryPrediction.category]
        );


        // ------------------------------------------
        // 2. DETERMINE FINAL CATEGORY
        // ------------------------------------------

        let finalCategoryId =
            issue.category_id;

        let assignmentCategory =
            issue.current_category;

        if (
            categoryResult.rows.length > 0 &&
            Number(categoryPrediction.confidence) >= 0.5
        ) {
            finalCategoryId =
                categoryResult.rows[0].id;

            assignmentCategory =
                categoryResult.rows[0].name;

            console.log(
                `Using confident AI category: ${assignmentCategory}`
            );

        } else {

            console.log(
                `AI confidence is low for issue ${issueId}. ` +
                `Using citizen category: ${issue.current_category}`
            );
        }


        // ------------------------------------------
        // UPDATE CATEGORY
        // ------------------------------------------

        if (
            finalCategoryId &&
            finalCategoryId !== issue.category_id
        ) {
            await issueRepository.updateIssueCategory(
                issueId,
                finalCategoryId
            );
        }


        // ------------------------------------------
        // 3. AI PRIORITY PREDICTION
        // ------------------------------------------

        const priorityResponse = await fetch(
            `${process.env.AI_SERVICE_URL}/priority`,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    category_id:
                        finalCategoryId,
                    citizen_severity:
                        issue.citizen_severity || 3,
                    description_length:
                        description.length
                })
            }
        );

        if (!priorityResponse.ok) {
            throw new Error(
                `Priority AI request failed: ${priorityResponse.status}`
            );
        }

        const priorityPrediction =
            await priorityResponse.json();

        console.log(
            `AI priority for issue ${issueId}:`,
            priorityPrediction
        );


        // ------------------------------------------
        // UPDATE ISSUE PRIORITY
        // ------------------------------------------

        await pool.query(
            `
            UPDATE issues
            SET
                priority = $1,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $2
            `,
            [
                priorityPrediction.priority,
                issueId
            ]
        );


        // ------------------------------------------
        // 4. SAVE AI RESULT
        // ------------------------------------------

        await issueRepository.saveAIResult({
            issueId,
            predictedCategory:
                categoryPrediction.category,
            confidence:
                categoryPrediction.confidence,
            predictedPriority:
                priorityPrediction.priority,
            priorityConfidence:
                priorityPrediction.confidence
        });


        // ------------------------------------------
// 5. AUTOMATIC SMART ASSIGNMENT
// ------------------------------------------

if (assignmentCategory) {

    const assignment = await assignIssueIntelligently({
        issueId,
        categoryName: assignmentCategory
    });

    if (assignment.assigned) {

        if (assignment.alreadyAssigned) {
            console.log(
                `Issue ${issueId} is already assigned to officer ${assignment.officerId}`
            );
        } else {
            console.log(
                `Issue ${issueId} intelligently assigned to ${assignment.officerName}`
            );

            console.log(
                "Assignment matching details:",
                assignment.matching
            );
        }

    } else {

        console.log(
            `Issue ${issueId} remains unassigned. Reason: ${assignment.reason}`
        );

        if (assignment.departmentId) {
            console.log(
                `Issue ${issueId} remains in department ${assignment.departmentName} queue.`
            );
        }
    }

} else {

    console.log(
        `No category available for automatic assignment of issue ${issueId}`
    );
}


        // ------------------------------------------
        // 6. DUPLICATE DETECTION
        // ------------------------------------------

        if (
            issue.latitude !== null &&
            issue.longitude !== null
        ) {

            const nearbyIssues =
                await issueRepository.findNearbyIssues(
                    issueId,
                    issue.latitude,
                    issue.longitude
                );

            if (
                nearbyIssues.length > 0
            ) {

                const duplicateResponse =
                    await fetch(
                        `${process.env.AI_SERVICE_URL}/duplicate`,
                        {
                            method: "POST",
                            headers: {
                                "Content-Type":
                                    "application/json"
                            },
                            body: JSON.stringify({
                                description,
                                candidates:
                                    nearbyIssues.map(
                                        (candidate) => ({
                                            issue_id:
                                                candidate.id,
                                            description:
                                                candidate.description
                                        })
                                    )
                            })
                        }
                    );

                if (
                    duplicateResponse.ok
                ) {

                    const duplicate =
                        await duplicateResponse.json();

                    if (
                        duplicate.is_duplicate &&
                        duplicate.candidate_issue_id
                    ) {

                        await issueRepository
                            .saveDuplicateCandidate(
                                issueId,
                                duplicate.candidate_issue_id,
                                duplicate.similarity
                            );

                        console.log(
                            `Potential duplicate detected: ` +
                            `issue ${issueId} -> ` +
                            `${duplicate.candidate_issue_id}`
                        );
                    }
                }
            }
        }


        // ------------------------------------------
        // COMPLETED
        // ------------------------------------------

        console.log(
            `AI processing completed for issue ${issueId}`
        );

        console.log(
            `Category: ${categoryPrediction.category} ` +
            `(${categoryPrediction.confidence})`
        );

        console.log(
            `Priority: ${priorityPrediction.priority} ` +
            `(${priorityPrediction.confidence})`
        );

    } catch (error) {

        console.error(
            `AI processing failed for issue ${issueId}:`,
            error.message
        );

        throw error;
    }
}


// --------------------------------------------------
// START WORKER
// --------------------------------------------------


async function startAIWorker() {

    const channel = getChannel();

    const MAX_RETRIES = Math.max(
        Number(process.env.AI_MAX_RETRIES) || 3,
        0
    );

    // Process one job at a time
    await channel.prefetch(1);

    channel.consume(
        "issue_ai_processing",
        async (message) => {

            if (!message) return;

            let job;

            const headers =
                message.properties.headers || {};

            const retryCount =
                Number(headers["x-retry-count"] || 0);

            try {

                job = JSON.parse(
                    message.content.toString()
                );

                await processAIJob(job);

                // Successfully completed
                channel.ack(message);

                console.log(
                    `AI job completed: issue ${job.issueId}`
                );

            } catch (error) {

                console.error(
                    `AI processing failed for issue ${job?.issueId || "unknown"}:`,
                    error.message
                );

                const updatedHeaders = {
                    ...headers,
                    "x-retry-count": retryCount + 1,
                    "x-last-error": error.message.substring(0, 500)
                };

                try {

                    if (retryCount < MAX_RETRIES) {

                        // Send to delayed retry queue
                        channel.sendToQueue(
                            "issue_ai_retry",
                            message.content,
                            {
                                persistent: true,
                                contentType:
                                    message.properties.contentType,
                                correlationId:
                                    message.properties.correlationId,
                                headers: updatedHeaders
                            }
                        );

                        channel.ack(message);

                        console.log(
                            `AI job retry ${retryCount + 1}/${MAX_RETRIES}: ` +
                            `issue ${job?.issueId || "unknown"}`
                        );

                    } else {

                        // Maximum retries reached
                        channel.sendToQueue(
                            "issue_ai_dead",
                            message.content,
                            {
                                persistent: true,
                                contentType:
                                    message.properties.contentType,
                                correlationId:
                                    message.properties.correlationId,
                                headers: {
                                    ...updatedHeaders,
                                    "x-failed-at": new Date().toISOString()
                                }
                            }
                        );

                        channel.ack(message);

                        console.error(
                            `AI job moved to dead-letter queue: ` +
                            `issue ${job?.issueId || "unknown"}`
                        );
                    }

                } catch (queueError) {

                    console.error(
                        "Failed to route AI job:",
                        queueError.message
                    );

                    // Preserve the message if routing fails
                    channel.nack(message, false, true);
                }
            }
        },
        {
            noAck: false
        }
    );

    console.log("AI worker started");
    console.log(`Maximum AI retries: ${MAX_RETRIES}`);
}

module.exports = {
    startAIWorker
};