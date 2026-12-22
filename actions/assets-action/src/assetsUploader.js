import { execFileSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import * as core from "@actions/core";
import { redact, tail } from "./errors.js";

const MAX_BUFFER = 10 * 1024 * 1024;

class AssetUploader {
    // timeoutMs is for each attempt. executable and baseEnv can be replaced in the tests.
    constructor(token, releaseTag, owner, repo, { timeoutMs = 600000, executable = "gh", baseEnv = process.env } = {}) {
        this.token = token;
        this.releaseTag = releaseTag;
        this.owner = owner;
        this.repo = repo;
        this.timeoutMs = timeoutMs;
        this.executable = executable;
        this.baseEnv = baseEnv;
    }

    toString() {
        return `AssetUploader: { owner: ${this.owner}, repo: ${this.repo}, releaseTag: ${this.releaseTag} }`;
    }

    // No shell: the tag, the repository and the path are separate arguments, nothing in them can be run.
    // The token goes only to the environment of the child. Every text from gh is cleaned before it is logged or thrown.
    async upload(assetPath) {
        if (!this.owner || !this.repo || !this.releaseTag) {
            throw new Error(`❗️ Incorrect initialization of AssetUploader: { owner: ${this.owner}, repo: ${this.repo}, releaseTag: ${this.releaseTag} }`);
        }

        const fileName = path.basename(assetPath);
        const absPath = path.resolve(assetPath);
        const repoArg = `${this.owner}/${this.repo}`;
        const args = ["release", "upload", this.releaseTag, absPath, "--repo", repoArg, "--clobber"];
        const env = { ...this.baseEnv, GH_TOKEN: this.token };
        // Both tokens of the environment and the one in use: whichever of them shows up in the output is removed.
        const clean = text => redact(text, { GH_TOKEN: this.baseEnv.GH_TOKEN, GITHUB_TOKEN: this.baseEnv.GITHUB_TOKEN }, [this.token]);

        core.info(`Try Uploading asset: ${fileName} to release: ${this.releaseTag} in repo: ${repoArg}`);
        let result;
        try {
            result = execFileSync(this.executable, args, {
                env,
                timeout: this.timeoutMs,
                killSignal: "SIGKILL",
                maxBuffer: MAX_BUFFER,
                encoding: "utf8",
                stdio: ["ignore", "pipe", "pipe"],
            });
        } catch (error) {
            if (error?.code === "ETIMEDOUT") {
                throw new Error(`The upload of ${fileName} did not end in ${this.timeoutMs / 1000} s and was stopped`);
            }
            if (error?.code === "ENOBUFS") {
                throw new Error(`The output of gh for ${fileName} is over ${MAX_BUFFER / 1024 / 1024} MB and the upload was stopped`);
            }
            const message = error?.stderr || error?.stdout || error?.message || String(error);
            throw new Error(`gh release upload failed for ${fileName}: ${tail(clean(message))}`);
        }
        if (result && String(result).trim()) core.info(tail(clean(result)));
        core.info(`✔️ Asset uploaded successfully: ${fileName} \n`);
    }
}

export default AssetUploader;
