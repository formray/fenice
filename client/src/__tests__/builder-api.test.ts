import { afterEach, describe, expect, it, vi } from 'vitest';
import { submitBuilderPrompt } from '../services/builder-api';

describe('submitBuilderPrompt', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends only options the server accepts (no integrationMode)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ jobId: 'job-1' }));
    vi.stubGlobal('fetch', fetchMock);

    await submitBuilderPrompt('token', 'Add a products endpoint', false, 'refactor');

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(init.body as string)).toEqual({
      prompt: 'Add a products endpoint',
      options: { dryRun: false, taskType: 'refactor' },
    });
  });
});
