# claude-budget

Call `Client::from_env().await?` once and clone the client for each worker.
Without credentials it returns `None` and does not open a database.
`client.ask(system, user, max_tokens).await?` sends both strings verbatim.
Ask for JSON in the system prompt. The client checks that the answer is
complete JSON; the caller checks its shape.

Set `DATABASE_URL` to the same PostgreSQL database and schema on every replica.
The client creates `claude_budget` at startup. For workload identity, set:

- `ANTHROPIC_FEDERATION_RULE_ID`
- `ANTHROPIC_ORGANIZATION_ID`
- `ANTHROPIC_IDENTITY_TOKEN_FILE` (a rotating OIDC assertion)
- `ANTHROPIC_SERVICE_ACCOUNT_ID` and `ANTHROPIC_WORKSPACE_ID` if required by the rule

Clones share a short-lived access token and refresh it from the file before
expiry. Alternatively, `ANTHROPIC_API_KEY` takes precedence. `ANTHROPIC_BASE_URL`
defaults to `https://api.anthropic.com`; use only trusted HTTPS endpoints
or loopback HTTP for tests. Sign-in has a 5-second deadline, Messages 15 seconds.

`CLAUDE_MONTHLY_BUDGET_CENTS` defaults to 500. Use the same setting on every
replica. Before HTTP, the client reserves 100,000 input tokens plus the output
limit against the current UTC month. Text is limited to 96,000 UTF-8 bytes
combined, leaving room for message framing below the long-prompt tier.
`claude-haiku-5-5` costs $0.10 per million input tokens and $0.50 per million
output tokens. The monthly total in nanodollars includes outstanding reservations.
Reported usage replaces the reservation even for refusals. Unbilled rejections
release it; interrupted requests, unknown charges and crashes keep it.

Set `TEST_DATABASE_URL` to a disposable PostgreSQL database with permission
to create schemas and run `cargo test -p claude-budget`. All HTTP is mocked.
Use `Client::for_test(pool, base_url).await?` for integration tests.
