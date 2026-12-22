import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

// Real app, real BuilderService, real Mongoose model. Only the outside world is mocked:
// Anthropic (code-generator), git, GitHub, the disk writer and the validator.

const TEST_SECRET = 'test-secret-key-for-builder-guard-testing';

vi.mock('../../src/config/env.js', () => ({
  loadEnv: () => ({ JWT_SECRET: 'test-secret-key-for-builder-guard-testing' }),
}));

const anthropic = vi.hoisted(() => ({
  generatePlan: vi.fn(),
  generateCode: vi.fn(),
  repairCode: vi.fn(),
}));
vi.mock('../../src/services/builder/code-generator.js', () => anthropic);

const git = vi.hoisted(() => ({
  amendCommitWithFiles: vi.fn(),
  detectGitHubRemote: vi.fn(),
  detectGitHubToken: vi.fn(),
  createWorktree: vi.fn(),
  createDraftWorktree: vi.fn(),
  commitInWorktree: vi.fn(),
  pushFromWorktree: vi.fn(),
  removeWorktree: vi.fn(),
}));
vi.mock('../../src/services/builder/git-ops.js', () => git);

const github = vi.hoisted(() => ({ createPullRequest: vi.fn() }));
vi.mock('../../src/services/builder/github-pr.js', () => github);

const writer = vi.hoisted(() => ({ writeGeneratedFiles: vi.fn() }));
vi.mock('../../src/services/builder/file-writer.js', () => writer);

vi.mock('../../src/services/builder/validator.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  validateProject: vi.fn().mockResolvedValue({ passed: true, errors: [] }),
}));

const { app } = await import('../../src/index.js');
const { resetMcpServer } = await import('../../src/routes/mcp.routes.js');
const { BuilderJobModel } = await import('../../src/models/builder-job.model.js');

const PROMPT = 'Add a products endpoint with CRUD operations';
const PLAN = {
  files: [
    {
      path: 'src/schemas/product.schema.ts',
      type: 'schema' as const,
      action: 'create' as const,
      description: 'Product schema',
    },
  ],
  summary: 'Add products',
};
const JOB_ID = '65f000000000000000000001';

const createSpy = vi.spyOn(BuilderJobModel, 'create');
const findByIdSpy = vi.spyOn(BuilderJobModel, 'findById');
const updateSpy = vi.spyOn(BuilderJobModel, 'findByIdAndUpdate');

/** A job as Mongoose loads it from the database, including fields the schema has dropped. */
function storedJob(fields: Record<string, unknown> = {}): unknown {
  return BuilderJobModel.hydrate({
    _id: new mongoose.Types.ObjectId(JOB_ID),
    prompt: PROMPT,
    userId: 'u-1',
    status: 'plan_ready',
    options: { dryRun: false, includeModel: true, includeTests: true },
    createdAt: new Date('2026-03-01T00:00:00.000Z'),
    updatedAt: new Date('2026-03-01T00:00:00.000Z'),
    ...fields,
  });
}

// A fresh user per test keeps the per-user builder rate limit out of the way
let userCounter = 0;
let token = '';

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  return app.request(`/api/v1${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function mcpTool(
  name: string,
  args: Record<string, unknown>
): Promise<{ isError: boolean; content: { text?: string; data?: Record<string, unknown> }[] }> {
  const rpc = async (body: unknown, sessionId?: string): Promise<Record<string, unknown>> => {
    const res = await app.request('/api/v1/mcp/rpc', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
      },
      body: JSON.stringify(body),
    });
    return ((await res.json()) as { result: Record<string, unknown> }).result;
  };
  const init = await rpc({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26', clientInfo: { name: 'test', version: '1' } },
  });
  return (await rpc(
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } },
    init['sessionId'] as string
  )) as never;
}

/** The pipeline runs detached from the request: give it time to show up before asserting. */
async function expectNothingStarted(): Promise<void> {
  await new Promise((r) => setTimeout(r, 50));
  expect(createSpy).not.toHaveBeenCalled();
  expect(updateSpy).not.toHaveBeenCalled();
  for (const group of [anthropic, git, github, writer]) {
    for (const [name, fn] of Object.entries(group)) {
      expect(fn, name).not.toHaveBeenCalled();
    }
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  resetMcpServer();
  userCounter += 1;
  token = jwt.sign(
    { userId: `admin-${userCounter}`, email: 'a@example.com', role: 'admin' },
    TEST_SECRET
  );
  vi.stubEnv('ANTHROPIC_API_KEY', 'not-a-real-key');
  vi.stubEnv('GITHUB_OWNER', 'example');
  vi.stubEnv('GITHUB_REPO', 'example');

  createSpy.mockResolvedValue(storedJob({ status: 'queued' }) as never);
  findByIdSpy.mockResolvedValue(storedJob() as never);
  updateSpy.mockResolvedValue(null as never);

  anthropic.generatePlan.mockResolvedValue({ plan: structuredClone(PLAN) });
  anthropic.generateCode.mockResolvedValue({
    files: [{ path: 'src/schemas/product.schema.ts', content: 'export {};\n', action: 'created' }],
    violations: [],
    tokenUsage: { inputTokens: 1, outputTokens: 1 },
  });
  git.createWorktree.mockResolvedValue({ worktreePath: '/fake/worktree', branch: 'builder/x' });
  git.detectGitHubToken.mockResolvedValue('not-a-real-token');
  github.createPullRequest.mockResolvedValue({ prUrl: 'https://example.com/pr/1', prNumber: 1 });
  writer.writeGeneratedFiles.mockResolvedValue(['src/schemas/product.schema.ts']);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('Builder switched off', () => {
  // Anything other than exactly "true" is off
  describe.each(['false', '', '1'])('BUILDER_ENABLED=%j', (value) => {
    beforeEach(() => {
      vi.stubEnv('BUILDER_ENABLED', value);
    });

    it.each([
      ['generate', '/builder/generate', { prompt: PROMPT }],
      ['approve', `/builder/jobs/${JOB_ID}/approve`, { plan: PLAN }],
      ['reject', `/builder/jobs/${JOB_ID}/reject`, undefined],
    ])('REST %s answers 503 and starts nothing', async (_name, path, body) => {
      const res = await call('POST', path, body);

      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        'BUILDER_DISABLED'
      );
      expect(findByIdSpy).not.toHaveBeenCalled();
      await expectNothingStarted();
    });

    it.each([
      ['create_endpoint', { prompt: PROMPT }],
      ['modify_endpoint', { prompt: PROMPT, path: '/api/v1/users', method: 'GET' }],
    ])('MCP %s returns a clear error and starts nothing', async (name, args) => {
      const result = await mcpTool(name, args);

      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain('BUILDER_DISABLED');
      await expectNothingStarted();
    });
  });

  it('is off when the variable is not set', async () => {
    vi.stubEnv('BUILDER_ENABLED', undefined);
    const result = await mcpTool('create_endpoint', { prompt: PROMPT });
    expect(result.content[0]?.text).toContain('BUILDER_DISABLED');
    await expectNothingStarted();
  });

  it('still lets stored jobs be read', async () => {
    vi.stubEnv('BUILDER_ENABLED', 'false');
    expect((await call('GET', `/builder/jobs/${JOB_ID}`)).status).toBe(200);
    expect((await mcpTool('builder_get_job', { jobId: JOB_ID })).isError).toBe(false);
  });
});

// Controls: without these, "nothing was called" could just mean the mocks are not wired
describe('Builder switched on', () => {
  beforeEach(() => {
    vi.stubEnv('BUILDER_ENABLED', 'true');
  });

  it('MCP create_endpoint creates the job and starts planning', async () => {
    const result = await mcpTool('create_endpoint', { prompt: PROMPT });

    expect(result.isError).toBe(false);
    expect(result.content[0]?.data?.['jobId']).toBe(JOB_ID);
    await vi.waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(
        JOB_ID,
        expect.objectContaining({ status: 'plan_ready' })
      );
    });
    expect(anthropic.generatePlan).toHaveBeenCalledOnce();
    expect(anthropic.generateCode).not.toHaveBeenCalled();
  });

  it('approving a job publishes it only through a pull request', async () => {
    const res = await call('POST', `/builder/jobs/${JOB_ID}/approve`, { plan: PLAN });

    expect(res.status).toBe(200);
    await vi.waitFor(() => {
      expect(git.removeWorktree).toHaveBeenCalled();
    });
    expect(writer.writeGeneratedFiles).toHaveBeenCalledOnce();
    expect(writer.writeGeneratedFiles).toHaveBeenCalledWith('/fake/worktree', expect.anything());
    expect(git.pushFromWorktree).toHaveBeenCalledWith('/fake/worktree', 'builder/x');
    expect(github.createPullRequest).toHaveBeenCalledOnce();
    expect(updateSpy).toHaveBeenLastCalledWith(
      JOB_ID,
      expect.objectContaining({
        status: 'completed',
        result: expect.objectContaining({ prNumber: 1, branch: 'builder/x' }) as unknown,
      })
    );
  });
});

describe('Direct mode is gone', () => {
  beforeEach(() => {
    vi.stubEnv('BUILDER_ENABLED', 'true');
  });

  it('REST rejects integrationMode "direct" with 400', async () => {
    const res = await call('POST', '/builder/generate', {
      prompt: PROMPT,
      options: { integrationMode: 'direct' },
    });

    expect(res.status).toBe(400);
    expect(await res.text()).toContain('integrationMode');
    await expectNothingStarted();
  });

  it.each([
    ['create_endpoint', { prompt: PROMPT }],
    ['modify_endpoint', { prompt: PROMPT, path: '/api/v1/users' }],
  ])('MCP %s rejects integrationMode "direct"', async (name, args) => {
    const result = await mcpTool(name, { ...args, options: { integrationMode: 'direct' } });

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('integrationMode');
    await expectNothingStarted();
  });

  it('has no rollback endpoint', async () => {
    expect((await call('POST', `/builder/jobs/${JOB_ID}/rollback`)).status).toBe(404);
  });
});

describe('Jobs stored in direct mode', () => {
  const directOptions = { dryRun: false, integrationMode: 'direct' };

  beforeEach(() => {
    vi.stubEnv('BUILDER_ENABLED', 'true');
  });

  it.each(['plan_ready', 'committing', 'completed', 'rolled_back'])(
    'a %s job is readable via REST and MCP',
    async (status) => {
      const result = { files: [], commitHash: 'abc123', validationPassed: true };
      findByIdSpy.mockImplementation(
        () => Promise.resolve(storedJob({ status, options: directOptions, result })) as never
      );

      const res = await call('GET', `/builder/jobs/${JOB_ID}`);
      expect(res.status).toBe(200);
      const viaRest = (await res.json()) as Record<string, unknown>;
      const viaMcp = (await mcpTool('builder_get_job', { jobId: JOB_ID })).content[0]?.data;

      for (const job of [viaRest, viaMcp]) {
        expect(job).toMatchObject({ id: JOB_ID, status, result: { commitHash: 'abc123' } });
        expect(job?.['options']).not.toHaveProperty('integrationMode');
      }
    }
  );

  it('cannot be approved, and nothing starts', async () => {
    findByIdSpy.mockResolvedValue(storedJob({ options: directOptions }) as never);

    const res = await call('POST', `/builder/jobs/${JOB_ID}/approve`, { plan: PLAN });

    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      'DIRECT_MODE_REMOVED'
    );
    await expectNothingStarted();
  });

  it('can still be rejected', async () => {
    findByIdSpy.mockResolvedValue(storedJob({ options: directOptions }) as never);

    expect((await call('POST', `/builder/jobs/${JOB_ID}/reject`)).status).toBe(200);
    expect(updateSpy).toHaveBeenCalledWith(JOB_ID, { status: 'rejected' });
  });

  it('jobs stored with the old "pr" default can still be approved', async () => {
    findByIdSpy.mockResolvedValue(
      storedJob({ options: { dryRun: true, integrationMode: 'pr' } }) as never
    );

    const res = await call('POST', `/builder/jobs/${JOB_ID}/approve`, { plan: PLAN });

    expect(res.status).toBe(200);
    await vi.waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(
        JOB_ID,
        expect.objectContaining({ status: 'completed' })
      );
    });
    expect(git.createWorktree).not.toHaveBeenCalled();
  });
});
