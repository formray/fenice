# AGENTS.md

How an outside agent uses a running FENICE API. To change FENICE's own code, read [CLAUDE.md](CLAUDE.md) instead.

## Discovery

The live specification is always more complete than this file.

| Endpoint | Returns |
| --- | --- |
| `GET /openapi` | OpenAPI 3.1 JSON: every REST endpoint with its schemas |
| `GET /docs/llm` | The same API as Markdown, for LLMs |
| `GET /docs` | Interactive documentation |
| `GET /api/v1/mcp` | MCP manifest: tools, resources, how to connect |

None of them needs authentication. The MCP and WebSocket endpoints below are not in the OpenAPI document.

## Authentication

Send `Authorization: Bearer <accessToken>`.

1. `POST /api/v1/auth/signup` with `email`, `username`, `fullName`, `password` (8 characters or more), or `POST /api/v1/auth/login` with `email`, `password`. Login requires a verified email.
2. Read `tokens.accessToken` and `tokens.refreshToken` from the response.
3. When the access token expires (HTTP 401), `POST /api/v1/auth/refresh` with `refreshToken`. The new pair is at the top level of the response, not under `tokens`. Store both: the previous refresh token stops working.
4. `POST /api/v1/auth/logout` invalidates the refresh token.

Roles, from highest to lowest: `superAdmin`, `admin`, `employee`, `agent`, `client`, `vendor`, `user`. An endpoint that asks for a role also accepts every higher one. New accounts are `user`; an operator assigns the others.

## REST endpoints

All paths start with `/api/v1`.

| Method and path | Access |
| --- | --- |
| `GET /health`, `GET /health/detailed` | Public |
| `POST /auth/signup`, `/auth/login`, `/auth/refresh` | Public |
| `GET /auth/verify-email`, `POST /auth/request-password-reset`, `POST /auth/reset-password` | Public |
| `POST /auth/logout` | Token |
| `GET /users`, `GET /users/me`, `GET /users/{id}` | Token |
| `DELETE /users/{id}` | `admin` |
| `POST /upload/init`, `PUT /upload/{uploadId}/chunk/{index}`, `POST /upload/{uploadId}/complete`, `DELETE /upload/{uploadId}` | Token |
| `GET /builder/jobs/{id}` | Token |
| `GET /builder/jobs`, `POST /builder/generate`, `POST /builder/jobs/{id}/approve`, `POST /builder/jobs/{id}/reject` | `admin` |
| `GET /agents` (active MCP sessions) | `admin` |

- **Lists** use cursors: pass `limit` (100 at most) and `cursor`, and read `pagination.hasNext` and `pagination.nextCursor`.
- **Uploads** are chunked. `init` returns `uploadId`, `chunkSize` and `totalChunks`; send each chunk as `application/octet-stream`, with `index` starting at 0, then call `complete`.

## AI Builder

The Builder turns a prompt into a pull request on the FENICE repository. It is off unless the server sets `BUILDER_ENABLED=true`. When it is off, starting, approving or rejecting a job fails with `BUILDER_DISABLED`, over REST (503) and MCP alike; stored jobs stay readable.

1. Start a job with `POST /builder/generate` or the MCP tool `create_endpoint` or `modify_endpoint`. You get a `jobId`.
2. Poll the job until its status is `plan_ready`.
3. **A person reviews the plan** and approves or rejects it. Don't approve a plan on their behalf. There is no MCP tool for approval.
4. Poll until `completed` (`result.prUrl` is the pull request), `completed_draft` (the checks failed: a pull request is open but needs manual fixes) or `failed`. The Builder never merges.

With `options.dryRun: true` the job generates code and diffs but opens no pull request. Real and dry-run jobs both spend the operator's LLM credit. Unknown options are rejected.

## MCP

JSON-RPC 2.0 over `POST /api/v1/mcp/rpc`, with a token of role `agent` or higher.

1. Call `initialize` with `protocolVersion: "2025-03-26"` and `clientInfo: { name, version }`. Optionally declare `agentRole`: `generator`, `reviewer`, `tester`, `monitor` or `generic`.
2. Send the returned `sessionId` as the `Mcp-Session-Id` header on every later call. Idle sessions expire; on error `-32003`, call `initialize` again.
3. Use `tools/list`, `tools/call`, `resources/list`, `resources/read` and `ping`.

| Role | Tools |
| --- | --- |
| `agent` | `list_endpoints`, `get_schema`, `check_health`, `list_agents`, `query_logs`, `builder_get_job`, `builder_list_jobs` |
| `admin` | `create_endpoint`, `modify_endpoint`, `run_tests` |

Protocol errors arrive in `error` with HTTP 200, and a failed tool in `result.isError`, so check both. Examples: [docs/MCP_QUICKSTART.md](docs/MCP_QUICKSTART.md).

## WebSocket

Both endpoints take the access token as the `token` query parameter.

- `/api/v1/ws`: rooms and chat messages.
- `/api/v1/world-ws`: live model of the API for the 3D client. Send `world.subscribe` to receive it.

## Errors and limits

```json
{ "error": { "code": "NOT_FOUND", "message": "User not found", "requestId": "…" } }
```

Branch on `code`, not on `message`, and quote `requestId` when you report a problem. Requests that fail schema validation have a different body: status 400 with `{ "success": false, "error": { "name": "ZodError", "message": "…" } }`.

Requests are rate limited, more strictly on authentication, uploads and Builder actions. Read `X-RateLimit-Remaining`, and after a 429 wait for the seconds given in `Retry-After`.
