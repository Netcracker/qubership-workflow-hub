import path from "node:path";
import { JsonArchive, TarArchive, ZipArchive } from "archiver";

// The one list of the archive types: a type is supported if it is here.
export const ARCHIVERS = new Map([["zip", ZipArchive], ["tar", TarArchive], ["tar.gz", TarArchive], ["json", JsonArchive]]);

// The name an item gets in the release: a file keeps its own, a directory is uploaded as <name>.<archive-type>.
// The one place for the name and for the check of the type, so that a dry run says what a real run does.
export function assetName(itemPath, isDirectory, archiveType) {
    if (!isDirectory) return path.basename(itemPath);
    if (!ARCHIVERS.has(archiveType)) {
        throw new Error(`Unsupported archive type: ${archiveType}`);
    }
    return `${path.basename(itemPath)}.${archiveType}`;
}
