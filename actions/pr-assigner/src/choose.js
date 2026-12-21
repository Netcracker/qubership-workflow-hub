// Pure choice of the users: no logging, no core, no process.env. The log lines are returned in order.

// Values that gh itself understands in --add-assignee; they keep their leading @.
const GH_SPECIAL_ASSIGNEES = new Set(["@me", "@copilot"]);

// Why an entry cannot be an assignee, or null when it is passed to gh as it is.
export function skipReason(user) {
    if (GH_SPECIAL_ASSIGNEES.has(user)) return null;
    if (user.includes("/")) return "a team, not a user";
    if (user.includes("@")) return "an e-mail address";
    return null;
}

function shuffleArray(array, random) {
    for (let i = array.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [array[i], array[j]] = [array[j], array[i]];
    }
    return array;
}

// Returns { logs, skipped, skippedEntries, candidates, excluded, assignees, reviewers, nobody, failure }.
// failure is { summary, message } when the action has to stop; nobody is true when the author is the only candidate.
export function chooseUsers({ source, author, selfAssign, inputCount, needReviewers, random = Math.random }) {
    const logs = [];
    const result = { logs, skipped: [], skippedEntries: [], candidates: [], excluded: "", assignees: [], reviewers: [], nobody: false, failure: null };
    let count = inputCount ?? source.count ?? 1;
    let assignees = source.entries;

    logs.push(["dim", `Count for shuffle: ${count}`]);
    logs.push(["dim", `Assignees: ${assignees}`]);
    logs.push(["dim", `Source used: ${source.label}`]);

    // One entry must be one login: gh reads a comma-separated value as several users.
    // An entry with a double quote is dropped whole: gh reads the value as CSV, so the quotes change how it is split.
    const skipped = result.skipped;
    assignees = assignees.filter(entry => {
        const text = String(entry ?? "");
        if (text.includes('"')) {
            skipped.push(`${text} (contains a double quote)`);
            result.skippedEntries.push({ value: text, reason: "contains a double quote" });
        }
        return !text.includes('"');
    });
    assignees = assignees
        .flatMap(entry => String(entry ?? "").split(/[\s,]+/))
        // The leading @ is removed once, after splitting. The configuration file and the input may use the gh values @me and @copilot, CODEOWNERS may not.
        .map(user => (source.ghValues && GH_SPECIAL_ASSIGNEES.has(user) ? user : user.replace(/^@/, "")))
        .filter(user => user !== "");
    if (assignees.length === 0 && skipped.length === 0) {
        result.failure = { summary: "failed: no assignees in the source", message: `No assignees found in the ${source.name}.` };
        return result;
    }

    // Teams and e-mail addresses cannot be assigned: skip them.
    assignees = assignees.filter(user => {
        const reason = skipReason(user);
        if (reason) {
            skipped.push(`${user} (${reason})`);
            result.skippedEntries.push({ value: user, reason });
        }
        return reason === null;
    });
    if (skipped.length > 0) {
        logs.push(["warn", `⚠️ Skipped entries that cannot be assigned: ${JSON.stringify(skipped)}`]);
    }
    if (assignees.length === 0) {
        result.failure = { summary: "failed: every entry was skipped", message: `No assignees left in the ${source.name}: every entry was skipped.` };
        return result;
    }
    const seen = new Set();
    assignees = assignees.filter(user => {
        const key = user.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });

    if (!author) {
        result.failure = { summary: "failed: the author of the pull request is unknown", message: "Can't read the author of the pull request." };
        return result;
    }
    logs.push(["dim", `Pull request author: ${author}`]);

    const authorLogin = author.toLowerCase();
    const isAuthor = user => user.toLowerCase() === authorLogin;
    const authorAssignee = assignees.filter(isAuthor);

    if (selfAssign && authorAssignee.length > 0) {
        assignees = authorAssignee;
        result.candidates = [...assignees];
        logs.push(["dim", `The author is in the list, assigning to self: ${assignees}`]);
    } else {
        if (!selfAssign && authorAssignee.length > 0) {
            assignees = assignees.filter(user => !isAuthor(user));
            result.excluded = author;
            logs.push(["dim", `self-assign is off, the author is excluded: ${assignees}`]);
            if (assignees.length === 0) {
                result.nobody = true;
                return result;
            }
        }

        result.candidates = [...assignees];

        if (count > assignees.length) {
            logs.push(["warn", `⚠️ Requested ${count} assignees, but only ${assignees.length} available. Using ${assignees.length}.`]);
            count = assignees.length;
        }

        if (assignees.length > 1) {
            assignees = shuffleArray(assignees, random);
        }
        assignees = assignees.slice(0, count);
    }

    // The reviewers are drawn from the same pool, never taken from the existing assignees.
    // GitHub does not allow a review from the author; @me would be the account of the token.
    let reviewers = [];
    if (needReviewers) {
        reviewers = assignees.filter(user => !isAuthor(user) && user !== "@me");
        if (reviewers.length === 0) logs.push(["info", "ℹ️ Nobody to ask for a review: the author cannot review their own pull request."]);
    }
    logs.push(["dim", `Final assignees to assign: ${assignees}`]);

    result.assignees = assignees;
    result.reviewers = reviewers;
    return result;
}
