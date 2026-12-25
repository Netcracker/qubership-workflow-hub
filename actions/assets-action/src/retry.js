import log from "@qubership/action-logger";

   async function retryAsync(fn, options = {}) {
    let { retries = 3, delay = 1000, factor = 1 } = options;

    let constDelay = delay;
    // retries is the total number of attempts; there is always at least one.
    let attempts = Math.max(retries, 1);
    for (;;) {
        try {
            return await fn();
        } catch (error) {
            attempts--;
            // Not "=== 0": a number of attempts that is not whole, or NaN, must end here too.
            if (!(attempts > 0)) {
                throw error;
            }
            log.warn(`⚠️ Retrying due to error: ${error.message}. Retries left: ${attempts}. Delay: ${constDelay}ms`);
            await new Promise(resolve => globalThis.setTimeout(resolve, constDelay));
            constDelay *= factor; // for the next pause
        }
    }
}

export { retryAsync };