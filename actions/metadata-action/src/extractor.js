import log from "@qubership/action-logger";

import { DEFAULT_REPLACE_SYMBOL } from "./defaults.js";

const REF_PATTERN = /^refs\/(heads|tags)\/(.+)$/;

class RefNormalizer {
  extract(ref, replaceSymbol = DEFAULT_REPLACE_SYMBOL) {
    if (!ref) {
      throw new Error("No ref provided to RefNormalizer.extract()");
    }

    const match = ref.match(REF_PATTERN);

    let rawName;
    let isBranch = false;
    let isTag = false;

    if (match) {
      const [, refType, name] = match;
      rawName = name;
      isBranch = refType === "heads";
      isTag = refType === "tags";
    } else {
      rawName = ref;
      log.warn(`Can't detect type ref: ${ref}`);
    }

    const normalizedName = rawName.replace(/\//g, () => replaceSymbol);
    const type = isBranch ? "branch" : isTag ? "tag" : "unknown";

    return { rawName, normalizedName, isTag, isBranch, type };
  }
}

export default RefNormalizer;
