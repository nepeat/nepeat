# claude-budget

Call `Client::from_env().await?` once and clone the client for each worker.
Without credentials it returns `None` and does not open a database.
`client.ask(system, user, max_tokens).await?` sends both strings verbatim.
Ask for JSON in the system prompt. The client checks that the answer is
complete JSON; the caller checks its shape.

Set `DATABASE_URL` to the same PostgreSQL database and schema on every replica.
The client creates `claude_budget` and `claude_requests` at startup and needs
permission to add columns to `claude_requests`. For workload identity, set:

- `ANTHROPIC_FEDERATION_RULE_ID`
- `ANTHROPIC_ORGANIZATION_ID`
- `ANTHROPIC_IDENTITY_TOKEN_FILE` (a rotating OIDC assertion)
- `ANTHROPIC_SERVICE_ACCOUNT_ID` and `ANTHROPIC_WORKSPACE_ID` if required by the rule

Clones share a short-lived access token and refresh it from the file before
expiry. Alternatively, `ANTHROPIC_API_KEY` takes precedence. `ANTHROPIC_BASE_URL`
defaults to `https://api.anthropic.com`; use only trusted HTTPS endpoints
or loopback HTTP for tests. Sign-in has a 5-second deadline, Haiku Messages
30 seconds. An access token that is refused is
dropped, and the next call signs in again.

An answer that was paid for and is of no use (a refusal, cut short, no JSON) is
the error `Unusable`. When Haiku gives no answer, `client.is_away()` is true for a
minute, and for up to an hour when more follow. `ask` does not look at it: ask
first when you can do without an answer.

`CLAUDE_MONTHLY_BUDGET_CENTS` defaults to 500. Use the same setting on every
replica. Before HTTP, `ask` reserves 100,000 input tokens plus the output
limit against the current UTC month. Text is limited to 96,000 UTF-8 bytes
combined, leaving room for message framing below the long-prompt tier.
`claude-haiku-5-5` costs $0.10 per million input tokens and $0.50 per million
output tokens. The monthly total in nanodollars includes outstanding reservations.
Reported usage replaces the reservation even for refusals. Requests that were
turned away release it, also with 529 (overloaded); interrupted requests, other
server errors, unknown charges and crashes keep it. In Los Angeles the new month
begins at 16:00 or 17:00 on the last day of the old one.

`client.vision(request_id, system, user, images).await?` asks `claude-sonnet-5-6`
with one to three base64 JPEGs followed by the user text. Validate the JPEGs
before calling. Sonnet uses low effort with adaptive thinking, and has 150 seconds
for Messages. The whole exchange, including reservation and sign-in, has 170
seconds, then up to 10 seconds to settle. It does not affect Haiku's backoff.
Use a new UUID for each explicit attempt. The same ID cannot be sent again, even
after a refusal, a restart or a change of month, unless Claude turned it away
without a charge, as when it is overloaded. There are no automatic retries.

Both models spend from the same monthly limit. At [Sonnet's rates](https://platform.claude.com/docs/en/about-claude/pricing)
of $2 per million input tokens and $10 per million output tokens, `vision`
reserves **18.792 cents for one image** or **20.792 cents for three**. That
allows 48,000 text tokens (44,000 UTF-8 bytes plus room for framing), 5,000 per
image (above the [4,784 visual-token limit](https://platform.claude.com/docs/en/build-with-claude/vision#image-sizing)),
and 8,192 output tokens including thinking. Reported usage replaces this
reservation the same way as for Haiku.

Set `TEST_DATABASE_URL` to a disposable PostgreSQL database with permission
to create schemas and run `cargo test -p claude-budget`. All HTTP is mocked.
Use `Client::for_test(pool, base_url).await?` for integration tests.
