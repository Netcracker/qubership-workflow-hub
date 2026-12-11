// Limits of the repository_dispatch API that can be checked without ambiguity.
const MAX_EVENT_TYPE_LENGTH = 100;
const MAX_PAYLOAD_PROPERTIES = 10;

// The messages below never quote the values, because client-payload must stay out of the logs.
export function validateEventType(eventType) {
  // core.getInput checks "required" before it trims the value, so a value made only of whitespace
  // passes that check and arrives here as an empty string.
  // Count characters (code points), not UTF-16 units, so that an emoji is one character.
  const length = Array.from(eventType).length;
  if (length === 0) {
    throw new Error("event-type must not be empty");
  }
  if (length > MAX_EVENT_TYPE_LENGTH) {
    throw new Error(`event-type is ${length} characters long, GitHub allows at most ${MAX_EVENT_TYPE_LENGTH}`);
  }
}

export function validatePayloadIsObject(payload) {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("client-payload must be a JSON object");
  }
}

// Checked on the payload that is sent, so the properties added by payload-vars and the injected "context" count.
export function validatePayloadProperties(payload, { addedByVars = false, injected = false } = {}) {
  const properties = Object.keys(payload).length;
  if (properties > MAX_PAYLOAD_PROPERTIES) {
    const parts = [];
    if (addedByVars) parts.push("the properties added by payload-vars");
    if (injected) parts.push("the injected context");
    const counted = parts.length > 0 ? ` including ${parts.join(" and ")}` : "";
    throw new Error(
      `client-payload has ${properties} top-level properties${counted}, GitHub allows at most ${MAX_PAYLOAD_PROPERTIES}`
    );
  }
}
