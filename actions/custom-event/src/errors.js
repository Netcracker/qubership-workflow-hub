// A GitHub API error message can quote the rejected value, which may come from client-payload,
// so the text of an API response is never reported: only a fixed message chosen by the HTTP status.
const API_ERRORS = {
  401: "GitHub rejected the token, check github-token",
  403: "GitHub denied access or limited the request rate, check the token permissions on the target repository",
  404: "the target repository was not found or is not accessible with this token, check owner, repo and the token",
  422: "GitHub rejected the request, check event-type and client-payload",
};

// Octokit reports a failure without any HTTP response (no connection, a reset, a timeout) as a RequestError
// with status 500 and no "response". A real HTTP 500 always has a response.
export function isNoResponse(error) {
  const status = error?.status;
  return status === undefined || status === null || (status === 500 && error.response === undefined);
}

export function describeError(error) {
  const status = error?.status;
  if (status === 500 && isNoResponse(error)) {
    // Fixed text, like the other API errors: the message of the failure is never reported.
    return "no response from GitHub, check the network and try again";
  }
  if (status) {
    return `${API_ERRORS[status] ?? "GitHub API request failed"} (HTTP ${status})`;
  }
  return error.message;
}
