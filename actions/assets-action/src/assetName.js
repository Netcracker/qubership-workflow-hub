import path from "node:path";

const ARCHIVE_TYPES = ["zip", "tar", "tar.gz", "json"];

// The name an item gets in the release: a file keeps its own, a directory is uploaded as <name>.<archive-type>.
// The one place for the name and for the check of the type, so that a dry run says what a real run does.
export function assetName(itemPath, isDirectory, archiveType) {
    if (!isDirectory) return path.basename(itemPath);
    if (!ARCHIVE_TYPES.includes(archiveType)) {
        throw new Error(`Unsupported archive type: ${archiveType}`);
    }
    return `${path.basename(itemPath)}.${archiveType}`;
}
