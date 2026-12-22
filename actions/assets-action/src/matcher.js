import fs from "node:fs";
import path from "node:path";
import * as core from "@actions/core";
import * as glob from "@actions/glob";

// The directory of `taken` that filePath lies inside, or undefined. It walks up the parents of the path and looks
// each one up, so the cost follows the depth of the path, not the number of directories taken. Exact names are
// compared, not a text prefix: "app-backup" and "app.jar" are not inside "app", a name such as "..config" is.
export function takenAncestor(taken, filePath, pathApi = path) {
    for (let parent = pathApi.dirname(filePath); ; parent = pathApi.dirname(parent)) {
        if (taken.has(parent)) return parent;
        if (pathApi.dirname(parent) === parent) return undefined;
    }
}

// The files and directories that the patterns match.
// A directory that a pattern matches is taken whole (it is archived later): the entries inside it that the same pattern
// returns are left out, and the pattern goes on with what comes after the directory. The directories taken are
// kept for one pattern, the unique paths for the whole run, so the patterns stay independent of each other.
// Returns { items, directories, leftOut }; log, stat and createGlob can be replaced in the tests.
export async function collectMatchedItems(patterns, {
    log = { info: core.info, warning: core.warning },
    stat = fs.promises.stat,
    createGlob = glob.create,
} = {}) {
    const items = new Set();
    const directories = new Set();
    let leftOut = 0;

    for (const pattern of patterns) {
        log.info(`🔍 Processing pattern: ${pattern}`);
        const globber = await createGlob(pattern, { followSymbolicLinks: false, implicitDescendants: false });
        const taken = new Map(); // directory of this pattern -> number of entries left out inside it

        for await (const filePath of globber.globGenerator()) {
            const outer = takenAncestor(taken, filePath);
            if (outer) {
                taken.set(outer, taken.get(outer) + 1);
                continue;
            }
            try {
                const info = await stat(filePath);
                if (info.isDirectory()) {
                    items.add(filePath);
                    directories.add(filePath);
                    taken.set(filePath, 0);
                } else if (info.isFile()) {
                    items.add(filePath);
                } else {
                    log.warning(`Skipping non-file/non-directory: ${filePath}`);
                }
            } catch (error) {
                log.warning(`Could not access file: ${filePath}. Error: ${error.message}`);
            }
        }

        for (const [directory, count] of taken) {
            leftOut += count;
            log.info(count > 0
                ? `📁 Directory taken whole: ${directory} (${count} ${count === 1 ? "entry" : "entries"} inside left out)`
                : `📁 Directory taken whole: ${directory} (nothing inside to leave out)`);
        }
    }
    return { items: [...items], directories, leftOut };
}
