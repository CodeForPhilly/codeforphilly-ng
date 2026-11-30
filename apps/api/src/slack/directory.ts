/**
 * The one Slack API call the site makes: `users.lookupByEmail`, with the
 * site's own read-only token (scopes `users:read`, `users:read.email`) —
 * specs/api/slack-link.md → Automatic link.
 *
 * Behind an interface so tests use a fake and never touch the network.
 * The email is sent to Slack only; it is never logged here or by callers.
 */

/** The fields of a Slack user the automatic link looks at. */
export interface SlackDirectoryUser {
  readonly id: string;
  /** The handle; Slack keeps the SAML NameID the site asserted at first sign-in. */
  readonly name: string;
  readonly team_id?: string;
  readonly deleted?: boolean;
  readonly is_bot?: boolean;
  readonly is_restricted?: boolean;
  readonly is_ultra_restricted?: boolean;
}

/** Slack said 429: stop calling for `retryAfterSeconds`. */
export class SlackRateLimitedError extends Error {
  readonly retryAfterSeconds: number;
  constructor(retryAfterSeconds: number) {
    super('Slack rate limited');
    this.name = 'SlackRateLimitedError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** Any other failure: a network error, a non-OK status, or `ok: false` with an error other than not-found. */
export class SlackApiError extends Error {
  /** Slack's `error` string or the HTTP status; never the request's arguments. */
  readonly slackError: string;
  constructor(slackError: string) {
    super(`Slack API error: ${slackError}`);
    this.name = 'SlackApiError';
    this.slackError = slackError;
  }
}

export interface SlackDirectory {
  /** The user with this email, or null when Slack has none. Throws the errors above. */
  lookupUserByEmail(email: string): Promise<SlackDirectoryUser | null>;
}

/** The real client, over `fetch`. */
export class FetchSlackDirectory implements SlackDirectory {
  readonly #token: string;
  readonly #fetch: typeof fetch;

  constructor(token: string, fetchImpl: typeof fetch = fetch) {
    this.#token = token;
    this.#fetch = fetchImpl;
  }

  async lookupUserByEmail(email: string): Promise<SlackDirectoryUser | null> {
    let res: Response;
    try {
      res = await this.#fetch('https://slack.com/api/users.lookupByEmail', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.#token}`,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ email }).toString(),
        signal: AbortSignal.timeout(5000),
      });
    } catch (err) {
      throw new SlackApiError(err instanceof Error && err.name === 'TimeoutError' ? 'timeout' : 'network');
    }
    if (res.status === 429) {
      const retry = Number(res.headers.get('retry-after'));
      throw new SlackRateLimitedError(Number.isFinite(retry) && retry > 0 ? retry : 60);
    }
    if (!res.ok) throw new SlackApiError(`http_${res.status}`);
    let body: { ok?: boolean; error?: string; user?: SlackDirectoryUser };
    try {
      body = (await res.json()) as typeof body;
    } catch {
      throw new SlackApiError('invalid_json');
    }
    if (body.ok && body.user) return body.user;
    if (body.error === 'users_not_found') return null;
    if (body.error === 'ratelimited') throw new SlackRateLimitedError(60);
    throw new SlackApiError(typeof body.error === 'string' ? body.error : 'unknown');
  }
}
