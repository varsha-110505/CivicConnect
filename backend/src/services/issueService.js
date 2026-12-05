const issueRepository = require("../repositories/issueRepository");
const { getChannel } = require("../config/rabbitmq");

// --------------------------------------------------
// CREATE ISSUE WITH OPTIONAL PHOTO ATTACHMENTS
// --------------------------------------------------

async function createIssue({
    title,
    description,
    categoryId,
    reportedBy,
    latitude,
    longitude,
    address,
    citizenSeverity,
    attachments = [],
}) {
    // The repository will save the issue and its attachment
    // metadata together in a database transaction.
    const issue = await issueRepository.createIssueWithAttachments({
        title,
        description,
        categoryId,
        reportedBy,
        latitude,
        longitude,
        address,
        citizenSeverity,
        attachments,
    });

    // Queue AI processing only after the issue and its
    // attachment metadata have been saved successfully.
    const channel = getChannel();

    if (!channel) {
        throw new Error("RabbitMQ channel is not available");
    }

    const job = {
        issueId: issue.id,
        description,
    };

    const queued = channel.sendToQueue(
        "issue_ai_processing",
        Buffer.from(JSON.stringify(job)),
        { persistent: true }
    );

    if (!queued) {
        console.warn(
            `RabbitMQ queue buffer is full for issue ${issue.id}`
        );
    }

    console.log(
        `AI processing job queued for issue ${issue.id}`
    );

    return issue;
}

// --------------------------------------------------
// CITIZEN ISSUES
// --------------------------------------------------

async function getIssuesByUser(userId) {
    return issueRepository.getIssuesByUser(userId);
}

// --------------------------------------------------
// OFFICER ISSUES
// --------------------------------------------------

async function getAssignedIssues(officerId) {
    return issueRepository.getAssignedIssues(officerId);
}

// --------------------------------------------------
// DEPARTMENT ISSUES
// --------------------------------------------------

async function getDepartmentIssues(departmentId) {
    return issueRepository.getDepartmentIssues(departmentId);
}

// --------------------------------------------------
// SINGLE ISSUE
// --------------------------------------------------

async function getIssueById(issueId) {
    return issueRepository.getIssueById(issueId);
}

// --------------------------------------------------
// OFFICER WORKLOAD
// --------------------------------------------------

async function getOfficerWorkload(departmentId) {
    return issueRepository.getOfficerWorkload(departmentId);
}

// --------------------------------------------------
// MANUAL ASSIGNMENT
// --------------------------------------------------

async function assignIssue(issueId, officerId, assignedBy) {
    return issueRepository.assignIssue(
        issueId,
        officerId,
        assignedBy
    );
}

// --------------------------------------------------
// UPDATE ISSUE STATUS
// --------------------------------------------------

async function updateIssueStatus(
    issueId,
    newStatus,
    changedBy,
    reason
) {
    return issueRepository.updateIssueStatus(
        issueId,
        newStatus,
        changedBy,
        reason
    );
}

async function addResolutionEvidence(
    issueId,
    officerId,
    attachments
) {
    return issueRepository.addResolutionEvidence(
        issueId,
        officerId,
        attachments
    );
}

// --------------------------------------------------
// ISSUE HISTORY
// --------------------------------------------------

async function getIssueHistory(issueId) {
    return issueRepository.getIssueHistory(issueId);
}

// --------------------------------------------------
// VERIFY ISSUE ACCESS
// --------------------------------------------------

async function canAccessIssue(issueId, accessContext) {
    return issueRepository.canAccessIssue(
        issueId,
        accessContext
    );
}

// --------------------------------------------------
// AUTHORIZED PHOTO RETRIEVAL
// --------------------------------------------------

async function getIssueAttachment(attachmentId, accessContext) {
    return issueRepository.getIssueAttachment(
        attachmentId,
        accessContext
    );
}

// --------------------------------------------------
// EXPORTS
// --------------------------------------------------

module.exports = {
    createIssue,
    getIssuesByUser,
    getAssignedIssues,
    getDepartmentIssues,
    getIssueById,
    getOfficerWorkload,
    assignIssue,
    updateIssueStatus,
    getIssueHistory,
    getIssueAttachment,
    canAccessIssue,
    addResolutionEvidence,
};