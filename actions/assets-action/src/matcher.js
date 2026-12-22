import fs from "node:fs";
import path from "node:path";
import * as core from "@actions/core";
import * as glob from "@actions/glob";

// True when filePath lies inside directory. Decided on the relative path, not on a text prefix:
// "app-backup" and "app.jar" are not inside "app", a name such as "..config" is.
export function isDescendant(directory, filePath, pathApi = path) {
    const relative = pathApi.relative(directory, filePath);
    return relative !== ""
        && relative !== ".."
        && !relative.startsWith(`..${pathApi.sep}`)
        && !pathApi.isAbsolute(relative);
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
            const outer = [...taken.keys()].find(directory => isDescendant(directory, filePath));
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
            if (count > 0) log.info(`📁 Directory taken whole: ${directory} (${count} ${count === 1 ? "entry" : "entries"} inside left out)`);
        }
    }
    return { items: [...items], directories, leftOut };
}
