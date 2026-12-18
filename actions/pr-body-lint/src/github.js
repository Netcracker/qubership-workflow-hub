import process from 'node:process';

class GitHubError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
  }
}

class GitHubClient {
  constructor({ token, repo, apiUrl }) {
    this.token = token || '';
    this.repo = repo || '';
    this.apiUrl = (apiUrl || process.env.GITHUB_API_URL || 'https://api.github.com').replace(
      /\/+$/,
      ''
    );
  }

  get enabled() {
    return Boolean(this.token && this.repo);
  }

  async request(method, path, payload) {
    const headers = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'pr-body-lint',
      'X-GitHub-Api-Version': '2022-11-28',
      Authorization: `Bearer ${this.token}`,
    };
    if (payload !== undefined) headers['Content-Type'] = 'application/json';

    const response = await globalThis.fetch(`${this.apiUrl}${path}`, {
      method,
      headers,
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });

    if (!response.ok) {
      const text = await response.text();
      throw new GitHubError(`${method} ${path}: ${response.status} ${text}`, response.status);
    }
    if (response.status === 204) return null;

    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }

  getPullRequest(number) {
    return this.request('GET', `/repos/${this.repo}/pulls/${number}`);
  }

  async listIssueComments(number) {
    const comments = [];
    for (let page = 1; page <= 10; page += 1) {
      const batch = await this.request(
        'GET',
        `/repos/${this.repo}/issues/${number}/comments?per_page=100&page=${page}`
      );
      if (!Array.isArray(batch)) break;
      comments.push(...batch);
      if (batch.length < 100) break;
    }
    return comments;
  }

  createComment(number, body) {
    return this.request('POST', `/repos/${this.repo}/issues/${number}/comments`, { body });
  }

  updateComment(commentId, body) {
    return this.request('PATCH', `/repos/${this.repo}/issues/comments/${commentId}`, { body });
  }

  deleteComment(commentId) {
    return this.request('DELETE', `/repos/${this.repo}/issues/comments/${commentId}`);
  }

  /** Update the bot's previous report instead of adding a new comment on every edit. */
  async upsertComment(number, body, marker) {
    const comments = await this.listIssueComments(number);
    const existing = comments.find(
      (comment) => typeof comment.body === 'string' && comment.body.includes(marker)
    );
    if (existing) return this.updateComment(existing.id, body);
    return this.createComment(number, body);
  }

  addLabels(number, labels) {
    if (!labels.length) return null;
    return this.request('POST', `/repos/${this.repo}/issues/${number}/labels`, { labels });
  }

  async removeLabel(number, label) {
    try {
      await this.request(
        'DELETE',
        `/repos/${this.repo}/issues/${number}/labels/${encodeURIComponent(label)}`
      );
    } catch (err) {
      if (err.status !== 404) throw err;
    }
  }
}

/** Human-readable reason for an API failure; fork read-only tokens are called out. */
function describeGitHubError(err) {
  if (err && err.status === 401) {
    return 'the token was rejected by GitHub (401). Check github-token.';
  }
  if (err && err.status === 403) {
    return 'read-only token: for a pull request from a fork GITHUB_TOKEN cannot write comments or labels. Violations are available in the check annotations.';
  }
  if (err && err.status === 404) {
    return 'pull request or repository not found (404).';
  }
  return err && err.message ? err.message : String(err);
}

export { GitHubClient, GitHubError, describeGitHubError };
