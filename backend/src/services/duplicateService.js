const duplicateRepository = require("../repositories/duplicateRepository");

// Get duplicate candidates
async function getDuplicateCandidates(filters) {
    return duplicateRepository.getDuplicateCandidates(filters);
}

// Review a duplicate candidate
async function reviewDuplicateCandidate(reviewData) {
    return duplicateRepository.reviewDuplicateCandidate(reviewData);
}

module.exports = {
    getDuplicateCandidates,
    reviewDuplicateCandidate
};