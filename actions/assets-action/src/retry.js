import log from "@qubership/action-logger";

   async function retryAsync(fn, options = {}) {
    let { retries = 3, delay = 1000, factor = 1 } = options;

    let constDelay = delay;
    // retries is the total number of attempts; there is always at least one.
    let attempts = Math.max(retries, 1);
    while (attempts > 0) {
        try {
            return await fn();
        } catch (error) {
            attempts--;
            if (attempts === 0) {
                throw error;
            }
            log.warn(`⚠️ Retrying due to error: ${error.message}. Retries left: ${attempts}. Delay: ${constDelay}ms`);
            constDelay *= factor; // Increase delay for next retry
            await new Promise(resolve => globalThis.setTimeout(resolve, constDelay));
        }
    }
    throw new Error("❗️ Unknown error. All retries failed.");
}

export { retryAsync };