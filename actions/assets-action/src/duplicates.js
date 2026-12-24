import { assetName } from "./assetName.js";

// The asset names that more than one item would get, as [name, paths]. With --clobber the second upload of a name
// replaces the first one, so such items must not be uploaded. Names are compared exactly, as gh compares them when
// it looks for the asset to replace. An item with no name (a directory with an unsupported type) is not grouped.
export function findDuplicateAssetNames(items, directories, archiveType) {
    const byName = new Map();
    for (const itemPath of items) {
        let name;
        try {
            name = assetName(itemPath, directories.has(itemPath), archiveType);
        } catch {
            continue; // the item fails on its own, when it is processed
        }
        if (!byName.has(name)) byName.set(name, []);
        byName.get(name).push(itemPath);
    }
    return [...byName].filter(([, paths]) => paths.length > 1);
}

export function duplicatesMessage(duplicates) {
    const groups = duplicates.map(([name, paths]) => `${name}:\n${paths.map(itemPath => `  - ${itemPath}`).join("\n")}`);
    return `Duplicate release asset names detected:\n\n${groups.join("\n\n")}\n\nNo assets were archived or uploaded.`;
}
