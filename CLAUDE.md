# FENICE

Backend platform for AI-native REST APIs (auth, users, uploads, WebSocket, an MCP server, an AI Builder that turns prompts into pull requests), plus a 3D client in `client/` that draws the API as a navigable cosmos. Server and client are two separate npm packages.

The AI Builder reads this file at runtime. `trimConventions` in `src/services/builder/context-reader.ts` copies four sections into its prompts, matched by exact heading: `## Tech Stack`, `## Key Commands`, `## Code Style & Conventions`, `## Common Gotchas`. Don't rename them, and keep in them only what helps someone writing server code. The tests use a fake file, so they won't notice a broken heading.

## Tech Stack

- Server: Node 22+, TypeScript strict, ESM, Hono with `@hono/zod-openapi`, Zod 4, Mongoose 9 on MongoDB 7, Pino, OpenTelemetry, Vitest with fast-check.
- Client: React 19, React Three Fiber, Zustand, Vite.

## Key Commands

- Lint, types and tests together: `npm run validate`. One test file: `npx vitest run tests/unit/<path>.test.ts`.
- CI runs `npm run test:coverage`, which also enforces the thresholds in `vitest.config.ts`; `validate` doesn't check them.
- Client, from `client/`: `npm run lint`, `npm run typecheck`, `npm run test`, `npm run build`. CI runs all four, and the root commands don't cover the client.
- After changing `src/schemas/world-delta.schema.ts`: `npm run export-schema`, which regenerates `docs/3d-world/schemas/world-delta-v1.json`.

## Code Style & Conventions

- Zod schemas in `src/schemas/` are the single source of truth: derive types with `z.infer` and OpenAPI docs from them, never write either by hand.
- A resource is schema, model, service, route. Copy the `user.*` files: they are the reference pattern, for the Builder too.
- Server imports of local files end in `.js`. The client uses Vite and omits the extension.
- Files are kebab-case with a role suffix: `auth.routes.ts`, `user.model.ts`, `console.adapter.ts`. Schemas are PascalCase and end in `Schema`.
- Mount new routers in `src/index.ts`. Authentication is applied there too, by path: a new protected path needs its own `app.use(..., authMiddleware)` line, otherwise it is public. Role checks use `requireRole` in the route file.
- Throw the errors in `src/utils/errors.ts` from services; the global handler formats them, so routes need no try/catch.
- Reach external services (email, storage, messaging) through the interfaces in `src/adapters/`, so vendors stay replaceable.
- Write tests with the code, in `tests/unit/`, `tests/integration/` or `tests/properties/`. Commits follow Conventional Commits.

## Common Gotchas

- Don't call `loadEnv()` when a module loads: it exits the process if variables are missing and breaks tests. Initialise lazily, as in `src/middleware/auth.ts`.
- `exactOptionalPropertyTypes` is on: write `foo?: string | undefined`. `noUncheckedIndexedAccess` is on too, so indexed access may be `undefined`.
- Zod 4: validation problems are in `err.issues`, not `err.errors`. Use `z.email()`, `z.url()` and `z.iso.datetime()`, not the `z.string().…` forms.
- fast-check's `emailAddress()` produces addresses that Zod rejects: filter them, as in `tests/properties/schemas.property.test.ts`.

## Running locally

- `./setup.sh` once, then `./dev.sh`: MongoDB in Docker (27017), API on 3000, client on 5173. API only: `npm run dev`, with MongoDB already running and a `.env`.
- `./stop.sh` kills every `vite` and `tsx watch` process on the machine, other projects' included. If other sessions are running, stop only your own processes and use `docker compose stop mongodb`.
- `./reset.sh` deletes the MongoDB volume: run it only if Giuseppe asks.

## Constraints

- **Builder safety stays in place.** A person approves the plan before any code is generated, and `src/services/builder/scope-policy.ts` limits which paths and patterns it may write. Don't loosen either to make a job pass.
- **A Builder job acts for real.** It spends Anthropic credit and pushes a branch and opens a PR on `origin`; without `GITHUB_TOKEN` it uses the token of the logged-in `gh`. With `integrationMode: 'direct'` it commits to the checked-out branch, skipping hooks. Don't start one as a test without asking; `dryRun` commits and publishes nothing but still spends credit.
- **Set `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` in every shared environment.** The server creates that admin at every start if missing.
- **Client types are copied by hand** from the server schemas (`client/src/types/`): change both together.

## Deploy

Nothing in the repo deploys. GitHub Actions only checks pushes and PRs to `main`. PRs target `main`: the `development` branch named in `CONTRIBUTING.md` and in the workflow doesn't exist.

## Read when needed

- `src/config/env.ts`: every variable with its default.
- `docs/ARCHITECTURE.md`: design choices, middleware order, auth flow.
- `docs/MCP_QUICKSTART.md`: MCP sessions, tools and roles.
- `ROADMAP.md`: milestones and what comes next. `docs/plans/` and most of `docs/3d-world/` are history: the code wins.
- `AGENTS.md` describes the API for outside agents and is partly out of date: check it against `/openapi`.
