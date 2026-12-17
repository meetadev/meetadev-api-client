import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  DEFAULT_BASE_URL,
  DEFAULT_TIMEOUT_MS,
  MeetadevApiError,
  MeetadevClient,
  ROUTES,
  checkedBaseUrl,
  checkedPathParam,
} from './client';

const KEY = `mad_live_${'A'.repeat(43)}`;
const root = join(__dirname, '..');

interface DocParameter {
  name: string;
  in: string;
}
interface DocOperation {
  parameters?: DocParameter[];
}
interface ApiDocument {
  paths: Record<string, { get?: DocOperation }>;
}

function isApiDocument(value: unknown): value is ApiDocument {
  return (
    typeof value === 'object' &&
    value !== null &&
    'paths' in value &&
    typeof value.paths === 'object' &&
    value.paths !== null
  );
}

const parsedDoc: unknown = JSON.parse(
  readFileSync(join(root, 'openapi.json'), 'utf8'),
);
if (!isApiDocument(parsedDoc)) throw new Error('openapi.json has no paths');
const doc: ApiDocument = parsedDoc;

function fakeFetch(
  responses: Array<{
    status: number;
    body: string;
    headers?: Record<string, string>;
  }>,
) {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const impl: typeof fetch = (input, init) => {
    const next = responses.shift() ?? { status: 200, body: '{}' };
    const headers = init?.headers;
    calls.push({
      url:
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
      headers:
        headers && !Array.isArray(headers) && !(headers instanceof Headers)
          ? { ...headers }
          : {},
    });
    return Promise.resolve(
      new Response(next.body, { status: next.status, headers: next.headers }),
    );
  };
  return { impl, calls };
}

describe('client ↔ API document (drift)', () => {
  const docPaths = Object.keys(doc.paths).map((p) =>
    p.replace(/^\/api\/v1/, ''),
  );

  it('covers every documented route, and only those', () => {
    expect(
      Object.values(ROUTES)
        .map((r) => r.path)
        .sort(),
    ).toEqual([...docPaths].sort());
  });

  it.each(Object.entries(ROUTES))(
    '%s sends exactly the documented query parameters',
    (_name, route) => {
      const op = doc.paths[`/api/v1${route.path}`]?.get;
      const documented = (op?.parameters ?? [])
        .filter((p) => p.in === 'query')
        .map((p) => p.name)
        .sort();
      expect([...route.query].sort()).toEqual(documented);
    },
  );

  it('src/types.gen.ts is up to date with openapi.json', () => {
    expect(() =>
      execFileSync('node', [
        join(root, 'scripts', 'generate-types.mjs'),
        '--check',
      ]),
    ).not.toThrow();
  });
});

describe('MeetadevClient', () => {
  it('refuses anything but a meetadev key', () => {
    expect(() => new MeetadevClient({ apiKey: 'sk_live_x' })).toThrow(
      'mad_live_',
    );
  });

  it('sends the key header to the production API by default and encodes paths and queries', async () => {
    const { impl, calls } = fakeFetch([
      { status: 200, body: '{"data":[],"nextCursor":null}' },
      { status: 200, body: '{}' },
    ]);
    const client = new MeetadevClient({ apiKey: KEY, fetch: impl });
    await client.blogs({ author: 'ada', limit: 5, tag: undefined });
    await client.blog('a b/c');
    expect(calls[0].url).toBe(
      `${DEFAULT_BASE_URL}/open/blogs?author=ada&limit=5`,
    );
    expect(calls[0].headers).toEqual({
      'X-Api-Key': KEY,
      Accept: 'application/json',
    });
    expect(calls[1].url).toBe(`${DEFAULT_BASE_URL}/open/blogs/a%20b%2Fc`);
  });

  it('joins types and stringifies booleans; honours a custom base URL', async () => {
    const { impl, calls } = fakeFetch([
      { status: 200, body: '{}' },
      { status: 200, body: '{}' },
    ]);
    const client = new MeetadevClient({
      apiKey: KEY,
      fetch: impl,
      baseUrl: 'http://localhost:3999/api/v1/',
    });
    await client.changes({ types: ['blog', 'project'] });
    await client.courses({ free: true });
    expect(calls[0].url).toBe(
      'http://localhost:3999/api/v1/open/changes?types=blog%2Cproject',
    );
    expect(calls[1].url).toBe(
      'http://localhost:3999/api/v1/open/courses?free=true',
    );
  });

  it('turns the API error shape into MeetadevApiError with code and Retry-After', async () => {
    const { impl } = fakeFetch([
      {
        status: 429,
        body: '{"error":{"code":"daily_quota_exceeded","message":"Used up."}}',
        headers: { 'retry-after': '120' },
      },
    ]);
    const client = new MeetadevClient({ apiKey: KEY, fetch: impl });
    await expect(client.key()).rejects.toMatchObject({
      status: 429,
      code: 'daily_quota_exceeded',
      message: 'Used up.',
      retryAfter: 120,
    });
  });

  it('a non-JSON error still becomes a MeetadevApiError', async () => {
    const { impl } = fakeFetch([
      { status: 502, body: '<html>bad gateway</html>' },
    ]);
    const client = new MeetadevClient({ apiKey: KEY, fetch: impl });
    const err: unknown = await client.key().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MeetadevApiError);
    expect(err).toMatchObject({
      status: 502,
      code: 'http_502',
      retryAfter: null,
    });
  });

  it('a 2xx body that is not a JSON object is refused (invalid_response)', async () => {
    const { impl } = fakeFetch([
      { status: 200, body: '[1,2]' },
      { status: 200, body: 'not json' },
    ]);
    const client = new MeetadevClient({ apiKey: KEY, fetch: impl });
    await expect(client.key()).rejects.toMatchObject({
      code: 'invalid_response',
      status: 200,
    });
    await expect(client.key()).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });

  it('syncChanges walks every page and returns the cursor to store', async () => {
    const { impl, calls } = fakeFetch([
      {
        status: 200,
        body: JSON.stringify({
          data: [{ type: 'blog', id: '1', change: 'upserted', at: 'x' }],
          nextCursor: 'c1',
          hasMore: true,
        }),
      },
      {
        status: 200,
        body: JSON.stringify({
          data: [{ type: 'blog', id: '2', change: 'removed', at: 'y' }],
          nextCursor: 'c2',
          hasMore: false,
        }),
      },
    ]);
    const client = new MeetadevClient({ apiKey: KEY, fetch: impl });
    const out = await client.syncChanges({ cursor: 'c0', types: ['blog'] });
    expect(out.changes.map((c) => c.id)).toEqual(['1', '2']);
    expect(out.nextCursor).toBe('c2');
    expect(calls.map((c) => new URL(c.url).searchParams.get('cursor'))).toEqual(
      ['c0', 'c1'],
    );
  });
});

describe('security hardening (audit 2026-12-16)', () => {
  it.each(['http://meetadev.com/api/v1', 'ftp://x.example', 'javascript:alert(1)', 'not a url', 'https://user:pw@meetadev.com/api/v1', 'https://meetadev.com/api/v1?x=1'])(
    'refuses base URL %s',
    (url) => {
      expect(() => new MeetadevClient({ apiKey: KEY, baseUrl: url })).toThrow();
    },
  );

  it.each(['https://meetadev.com/api/v1/', 'http://localhost:3001/api/v1', 'http://127.0.0.1:3001/api/v1'])('accepts %s', (url) => {
    expect(() => checkedBaseUrl(url)).not.toThrow();
  });

  it.each(['', '.', '..'])('refuses the path parameter %j (it would change the route)', (value) => {
    expect(() => checkedPathParam('username', value)).toThrow();
  });

  it('userBlogs("..") never reaches /open/blogs', async () => {
    const { impl, calls } = fakeFetch([]);
    const client = new MeetadevClient({ apiKey: KEY, fetch: impl });
    await expect(client.userBlogs('..')).rejects.toThrow('Invalid username');
    expect(calls).toHaveLength(0);
  });

  it('never follows redirects and always sets a timeout', async () => {
    const seen: RequestInit[] = [];
    const impl: typeof fetch = (_input, init) => {
      if (init) seen.push(init);
      return Promise.resolve(new Response('{}', { status: 200 }));
    };
    await new MeetadevClient({ apiKey: KEY, fetch: impl }).key();
    expect(seen[0].redirect).toBe('error');
    expect(seen[0].signal).toBeInstanceOf(AbortSignal);
    expect(DEFAULT_TIMEOUT_MS).toBe(30_000);
  });

  it('the default fetch is bound to globalThis (edge runtimes reject an unbound call)', async () => {
    const original = globalThis.fetch;
    let receiver: unknown = null;
    globalThis.fetch = function (this: unknown) {
      receiver = this;
      return Promise.resolve(new Response('{}', { status: 200 }));
    };
    try {
      await new MeetadevClient({ apiKey: KEY }).key();
      expect(receiver).toBe(globalThis);
    } finally {
      globalThis.fetch = original;
    }
  });
});


describe('default server', () => {
  // 0.1.0 shipped with api.meetadev.com, a host that does not exist; production serves the API under meetadev.com.
  it('is the production API on meetadev.com', () => {
    expect(DEFAULT_BASE_URL).toBe('https://meetadev.com/api/v1');
  });
});
