import log from "@qubership/action-logger";

const REF_PATTERN = /^refs\/(heads|tags)\/(.+)$/;

class RefNormalizer {
  extract(ref, replaceSymbol = "-") {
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
