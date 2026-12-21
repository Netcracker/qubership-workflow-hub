// Pure decisions: plain objects in, a result out, no side effects.

// Skips only on an explicit match: a missing field never skips a pull request.
export function getSkipReason(pullRequest, skipDrafts, skipBots) {
    if (skipDrafts && pullRequest.draft === true) return "the pull request is a draft";
    if (skipBots && pullRequest.user?.type === "Bot") return "the pull request was opened by a bot";
    return null;
}

// What has to be done: the assignees when there is none, the review request when asked for and there is none yet.
export function decideNeeds({ requestReview, currentAssignees, hasReviewRequests }) {
    return {
        needAssignees: !(currentAssignees && currentAssignees.length > 0),
        needReviewers: requestReview && !hasReviewRequests,
    };
}
