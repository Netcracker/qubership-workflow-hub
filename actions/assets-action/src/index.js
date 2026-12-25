import process from "node:process";
// actions/assets-action/src/index.js
import * as core from "@actions/core";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { addToArchive } from "./archiveUtils.js";
import AssetUploader from "./assetsUploader.js";
import { GH_TIMEOUT_ERROR, parseDryRun, parseGhTimeout, parseNumber, parseRepository, resolveToken, DRY_RUN_ERROR } from "./inputs.js";
import { assetName } from "./assetName.js";
import { duplicatesMessage, findDuplicateAssetNames } from "./duplicates.js";
import { collectMatchedItems } from "./matcher.js";
import { retryAsync } from "./retry.js";
import Report from "./report.js";



async function getInput() {
  const number = name => parseNumber(name, core.getInput(name), core.warning);
  return {
    releaseTag: core.getInput("tag", { required: true }),
    archiveType: core.getInput("archive-type").trim() || "zip",
    itemPath: core.getInput("item-path").trim(),
    retries: number("retries"),
    delay: number("retry-delay-ms"),
    factor: number("factor"),
    dryRun: parseDryRun(core.getInput("dry-run")),
    compressionLevel: number("compression-level"),
    ghTimeout: parseGhTimeout(core.getInput("gh-timeout"))
  };
}

// What a real run would upload: nothing is archived and gh is not called.
async function reportDryRun(items, directories, input, owner, repo) {
  const entries = items.map(itemPath => {
    if (!fs.existsSync(itemPath)) {
      return { fileName: null, itemPath, success: "NotFound", error: `File or folder not found: ${itemPath}` };
    }
    const archived = directories.has(itemPath);
    try {
      const fileName = assetName(itemPath, archived, input.archiveType);
      core.info(`🔎 Dry run: would ${archived ? "archive and upload" : "upload"} ${itemPath} as ${fileName}`);
      return { fileName, itemPath, success: "DryRun", archived, error: "" };
    } catch (error) {
      core.error(`Error packaging ${itemPath}: ${error.message}`);
      return { fileName: null, itemPath, success: "Failed", error: `Error packaging ${itemPath}: ${error.message}` };
    }
  });

  await new Report().writeSummary(entries, owner, repo, input.releaseTag, { dryRun: true });

  if (entries.some(entry => entry.success !== "DryRun")) {
    core.setFailed("One or more release assets could not be prepared.");
    return;
  }
  core.info("✅ Dry run completed: nothing was uploaded.");
}

// Two items of one name: with --clobber one would silently replace the other, so nothing is archived or uploaded.
async function reportDuplicates(duplicates, items, input, owner, repo) {
  const conflicts = new Map(duplicates.flatMap(([name, paths]) => paths.map(itemPath => [itemPath, name])));
  const entries = items.map(itemPath => conflicts.has(itemPath)
    ? { fileName: conflicts.get(itemPath), itemPath, success: "Duplicate", error: `More than one item is named ${conflicts.get(itemPath)}` }
    : { fileName: null, itemPath, success: "Skipped", error: "Nothing is uploaded while two items share a name" });

  // The names are the reason of the failure: a summary that cannot be written must not hide them.
  try {
    await new Report().writeSummary(entries, owner, repo, input.releaseTag, { dryRun: input.dryRun });
  } catch (error) {
    core.warning(`Could not write the job summary: ${error.message}`);
  }
  core.setFailed(duplicatesMessage(duplicates));
}

// The archives of a run are built here, never in the workspace.
async function makeArchiveDirectory() {
  try {
    return await fs.promises.mkdtemp(path.join(process.env.RUNNER_TEMP || os.tmpdir(), "assets-action-"));
  } catch (error) {
    // The message of Node.js holds the path: it goes to the log, the reason without it to the job summary.
    core.info(error.message);
    throw new Error(`Could not create the temporary directory for the archive (${error.code ?? "unknown error"})`);
  }
}

// Only the directory of this run. A failure is a warning: it does not change what was uploaded.
async function removeArchiveDirectory(directory) {
  try {
    await fs.promises.rm(directory, { recursive: true, force: true });
  } catch (error) {
    core.warning(`Could not remove the temporary directory ${directory}: ${error.message}`);
  }
}

async function run() {
  try {
    const input = await getInput();
    if (input.dryRun === null) {
      throw new Error(`❗️ ${DRY_RUN_ERROR}`);
    }
    if (input.ghTimeout === null) {
      throw new Error(`❗️ ${GH_TIMEOUT_ERROR}`);
    }
    // A dry run does not call gh and needs no token.
    const token = input.dryRun ? undefined : resolveToken(process.env);
    if (!input.dryRun && !token) {
      throw new Error("❗️ No token: set GITHUB_TOKEN (or GH_TOKEN) in the env of the step");
    }
    const repository = parseRepository(process.env.GITHUB_REPOSITORY);
    if (!repository) {
      throw new Error("❗️ Failed to get owner/repo from github.context.repository");
    }
    const { owner, repo } = repository;

    // Split itemPath into an array of paths (comma-separated)
    const itemsPath = input.itemPath.split(",").map((p) => p.trim()).filter(Boolean);

    if (itemsPath.length === 0) {
      throw new Error("❗️ No file or folder paths provided for processing");
    }

    const { items: matchedFiles, directories } = await collectMatchedItems(itemsPath);

    core.info(`🔹 Found ${matchedFiles.length} files/directories matching the patterns: ${matchedFiles.join(", ")}`);
    if (matchedFiles.length === 0) {
      core.setFailed(`❗️ No files or directories matched the provided patterns: ${itemsPath.join(", ")}`);
      return;
    }

    const duplicates = findDuplicateAssetNames(matchedFiles, directories, input.archiveType);
    if (duplicates.length > 0) {
      await reportDuplicates(duplicates, matchedFiles, input, owner, repo);
      return;
    }

    if (input.dryRun) {
      await reportDryRun(matchedFiles, directories, input, owner, repo);
      return;
    }

    const assetsUploader = new AssetUploader(token, input.releaseTag, owner, repo, { timeoutMs: input.ghTimeout * 1000 });

    core.info(`🔹 Using archive type: ${input.archiveType}`);
    core.info(`🔹 Items to process: ${matchedFiles.join(", ")}`);

    // Collect information for the final report
    const reportEntries = [];

    // Made for the first directory to archive, removed after the last upload attempt.
    let archiveDirectory;
    // The job summary names the asset: the random path of the run says nothing to its reader.
    const withoutTemporaryPath = text => archiveDirectory
      ? text.replaceAll(archiveDirectory + path.sep, "").replaceAll(archiveDirectory, "<temporary directory>")
      : text;

    try {
      for (const itemPath of matchedFiles) {

        core.info(`🔸 Processing item: ${itemPath}`);

        if (!fs.existsSync(itemPath)) {
          core.info(`⚠️ File or folder not found: ${itemPath}. \n Skipping... \n`);

          reportEntries.push({
            fileName: null,
            itemPath,
            success: "NotFound",
            error: `File or folder not found: ${itemPath}`
          });

          continue;
        }

        // Default to the item path if not archiving
        let archivePath = itemPath;

        if (fs.statSync(itemPath).isDirectory()) {
          try {
            archiveDirectory ??= await makeArchiveDirectory();
            archivePath = await addToArchive(itemPath, input.archiveType, input.compressionLevel, archiveDirectory);

          } catch (archiveErr) {
            const reason = `Error packaging ${itemPath}: ${withoutTemporaryPath(archiveErr.message)}`;
            core.error(`Error packaging ${itemPath}: ${archiveErr.message}`);

            reportEntries.push({
              fileName: null,
              itemPath,
              success: "Error",
              error: reason
            });

            continue;
          }
        }

        // Attempt to upload the archive or file
        try {
          await retryAsync(() => Promise.resolve(assetsUploader.upload(archivePath)),
            {
              retries: input.retries,
              delay: input.delay,
              factor: input.factor
            });

          reportEntries.push({
            fileName: path.basename(archivePath),
            itemPath,
            success: "Success",
            error: ''
          });

        } catch (uploadErr) {
          core.info(`Failed to upload asset: ${archivePath}. ${uploadErr.message}`);

          reportEntries.push({
            fileName: path.basename(archivePath),
            itemPath,
            success: "Failed",
            error: `Failed to upload asset: ${path.basename(archivePath)}. ${withoutTemporaryPath(uploadErr.message)}`
          });

        }
      }
    } finally {
      if (archiveDirectory) await removeArchiveDirectory(archiveDirectory);
    }

    // Generate the final report (table) and write the Summary
    const report = new Report();
    await report.writeSummary(reportEntries, owner, repo, input.releaseTag);

    reportEntries.forEach(element => {
      core.info(`Report Entry: ${JSON.stringify(element)}`);
    });

    if (reportEntries.some(entry => entry.success !== "Success")) {
      core.setFailed("One or more release assets could not be prepared or uploaded.");
      return;
    }
    core.info("✅ Action completed successfully!");
  } catch (err) {
    core.setFailed(`❌ Error: ${err.message}`);
  }
}

export default run();
