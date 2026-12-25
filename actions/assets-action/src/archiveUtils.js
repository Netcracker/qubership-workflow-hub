import * as core from "@actions/core";
import fs from "node:fs";
import path from "node:path";
import { ARCHIVERS, assetName } from "./assetName.js";


// Whether directory is parent itself or lies inside it, links followed.
async function isInside(directory, parent) {
    const relative = path.relative(await fs.promises.realpath(parent), await fs.promises.realpath(directory));
    return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

// The archive of a directory is written to outDir; a file is returned as it is.
async function addToArchive(itemPath, archiveType, compressionLevel, outDir = path.dirname(itemPath)) {

    const stat = await fs.promises.stat(itemPath);
    if (!stat.isDirectory()) {
        return itemPath;
    }

    const archiveName = assetName(itemPath, true, archiveType);
    const archivePath = path.join(outDir, archiveName);
    if (outDir !== path.dirname(itemPath) && await isInside(outDir, itemPath)) {
        throw new Error("The temporary directory (RUNNER_TEMP) is inside the directory to archive: the archive would take itself in");
    }

    const Archive = ARCHIVERS.get(archiveType); // assetName has refused any other type
    const output = fs.createWriteStream(archivePath);
    const archive = new Archive({
        zlib: { level: compressionLevel }, // zip
        gzip: archiveType === "tar.gz",
        gzipOptions: { level: compressionLevel }, // tar.gz: the tar archiver does not read zlib
    });

    const archiveClosed = new Promise((resolve, reject) => {
        output.on("close", resolve);
        output.on("error", reject);
        archive.on("error", (err) => {
            reject(new Error(`Archive error: ${err.message}`));
        });
    });

    archive.pipe(output);
    archive.directory(itemPath, false);

    try {
        // Together: an error of the output must not be left waiting for finalize, which would then never end.
        await Promise.all([archive.finalize(), archiveClosed]);
    } catch (error) {
        // An open stream keeps the partial file locked on Windows: close it before the directory is removed.
        archive.abort();
        await new Promise(resolve => {
            if (output.closed) resolve();
            else output.once("close", resolve).destroy();
        });
        throw error;
    }
    core.info(`Archive created: ${archivePath}`);

    return archivePath;
}

export { addToArchive };