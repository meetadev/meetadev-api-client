import type {
  OpenBlogDto,
  OpenBlogListDto,
  OpenChangesPageDto,
  OpenCourseDto,
  OpenCourseLessonDto,
  OpenCourseListDto,
  OpenKeyViewDto,
  OpenProjectDto,
  OpenProjectListDto,
  OpenSeriesDto,
  OpenUserDto,
} from './types.gen';

export const DEFAULT_BASE_URL = 'https://api.meetadev.com/api/v1';

/** Every route the client calls, with the query parameters it may send (checked against openapi.json in tests). */
export const ROUTES = {
  key: { path: '/open/key', query: [] },
  blogs: {
    path: '/open/blogs',
    query: ['author', 'tag', 'series', 'limit', 'cursor', 'updatedSince'],
  },
  blog: { path: '/open/blogs/{slug}', query: [] },
  series: { path: '/open/series/{slug}', query: [] },
  courses: {
    path: '/open/courses',
    query: [
      'creator',
      'topic',
      'level',
      'free',
      'limit',
      'cursor',
      'updatedSince',
    ],
  },
  course: { path: '/open/courses/{id}', query: [] },
  lesson: { path: '/open/courses/{id}/lessons/{lessonId}', query: [] },
  projects: {
    path: '/open/projects',
    query: [
      'owner',
      'technology',
      'openSource',
      'limit',
      'cursor',
      'updatedSince',
    ],
  },
  project: { path: '/open/projects/{id}', query: [] },
  user: { path: '/open/users/{username}', query: [] },
  userBlogs: {
    path: '/open/users/{username}/blogs',
    query: ['limit', 'cursor', 'updatedSince'],
  },
  userCourses: {
    path: '/open/users/{username}/courses',
    query: ['limit', 'cursor', 'updatedSince'],
  },
  userProjects: {
    path: '/open/users/{username}/projects',
    query: ['limit', 'cursor', 'updatedSince'],
  },
  changes: {
    path: '/open/changes',
    query: ['since', 'cursor', 'types', 'limit'],
  },
} as const;

type RouteName = keyof typeof ROUTES;
type QueryOf<R extends RouteName> = (typeof ROUTES)[R]['query'][number];

/** Paging shared by every list. */
export interface PageParams {
  /** 1–100 (default 20). */
  limit?: number;
  /** `nextCursor` from the previous page. */
  cursor?: string;
  /** ISO 8601: only items updated at or after this time. */
  updatedSince?: string;
}

export interface BlogsParams extends PageParams {
  author?: string;
  tag?: string;
  series?: string;
}

export interface CoursesParams extends PageParams {
  creator?: string;
  topic?: string;
  level?: 'beginner' | 'intermediate' | 'advanced';
  free?: boolean;
}

export interface ProjectsParams extends PageParams {
  owner?: string;
  technology?: string;
  openSource?: boolean;
}

export type ChangeType = 'blog' | 'course' | 'project';

export interface ChangesParams {
  /** ISO 8601 start, for a first sync. */
  since?: string;
  /** The `nextCursor` you stored after your last sync. */
  cursor?: string;
  types?: ChangeType[];
  limit?: number;
}

/** An error from the API: `status` is the HTTP status, `code` the API's machine code (`invalid_api_key`, `lesson_locked`, …). */
export class MeetadevApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** Seconds to wait, from `Retry-After` (429s). */
  readonly retryAfter: number | null;

  constructor(
    status: number,
    code: string,
    message: string,
    retryAfter: number | null,
  ) {
    super(message);
    this.name = 'MeetadevApiError';
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export interface ClientOptions {
  /** Your key (`mad_live_…`). Keep it on your server. */
  apiKey: string;
  /** Defaults to the production API. */
  baseUrl?: string;
  /** A fetch implementation (defaults to the global `fetch`, Node 18+). */
  fetch?: typeof fetch;
  /** Abort a request after this many milliseconds (default 30 000). */
  timeoutMs?: number;
}

export const DEFAULT_TIMEOUT_MS = 30_000;

/** Hosts where plain http is acceptable: your own machine, for tests. */
const LOCAL_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The base URL the key will be sent to: https only (http only to localhost),
 * so a typo or a hostile config can't send the key in clear text.
 */
export function checkedBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`baseUrl is not a URL: ${raw}`);
  }
  const local = LOCAL_HOSTS.has(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('baseUrl must use https (http is allowed only for localhost).');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('baseUrl must not carry credentials, a query or a fragment.');
  }
  return url.href.replace(/\/+$/, '');
}

/** A path parameter: non-empty, and never `.` / `..` (which would change the route). */
export function checkedPathParam(name: string, value: string): string {
  if (!value || value === '.' || value === '..') {
    throw new Error(`Invalid ${name}: ${JSON.stringify(value)}`);
  }
  return encodeURIComponent(value);
}

type QueryValue = string | number | boolean | readonly string[] | undefined;

/**
 * The one trust boundary: every 2xx body is a JSON object of the API's
 * documented shape. The object-ness is checked here; the field types come from
 * the API's own OpenAPI document (`npm run generate`), and the package tests
 * fail when the client and that document disagree.
 */
function isDocumentedBody<T extends object>(value: unknown): value is T {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseLoose(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    return value;
  } catch {
    return null;
  }
}

function errorBody(body: unknown): { code: string; message: string } | null {
  if (typeof body !== 'object' || body === null || !('error' in body))
    return null;
  const error = body.error;
  if (typeof error !== 'object' || error === null) return null;
  const code =
    'code' in error && typeof error.code === 'string' ? error.code : null;
  const message =
    'message' in error && typeof error.message === 'string'
      ? error.message
      : null;
  return code && message ? { code, message } : null;
}

/**
 * The meetadev public API (read-only). Every method returns the API's JSON as
 * typed objects and throws `MeetadevApiError` on any non-2xx answer.
 * Usage rules: https://meetadev.com/legal/api-terms
 */
export class MeetadevClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: ClientOptions) {
    if (!/^mad_live_[A-Za-z0-9_-]{43}$/.test(options.apiKey)) {
      throw new Error('apiKey must be a meetadev key (mad_live_…).');
    }
    this.apiKey = options.apiKey;
    this.baseUrl = checkedBaseUrl(options.baseUrl ?? DEFAULT_BASE_URL);
    // Bound: edge runtimes throw "Illegal invocation" for an unbound global fetch.
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  key(): Promise<OpenKeyViewDto> {
    return this.get('key', {}, {});
  }

  blogs(params: BlogsParams = {}): Promise<OpenBlogListDto> {
    return this.get('blogs', {}, params);
  }

  blog(slug: string): Promise<OpenBlogDto> {
    return this.get('blog', { slug }, {});
  }

  series(slug: string): Promise<OpenSeriesDto> {
    return this.get('series', { slug }, {});
  }

  courses(params: CoursesParams = {}): Promise<OpenCourseListDto> {
    return this.get('courses', {}, params);
  }

  course(id: string): Promise<OpenCourseDto> {
    return this.get('course', { id }, {});
  }

  /** An open lesson's body. A paid lesson throws `MeetadevApiError` with code `lesson_locked`. */
  lesson(courseId: string, lessonId: string): Promise<OpenCourseLessonDto> {
    return this.get('lesson', { id: courseId, lessonId }, {});
  }

  projects(params: ProjectsParams = {}): Promise<OpenProjectListDto> {
    return this.get('projects', {}, params);
  }

  project(id: string): Promise<OpenProjectDto> {
    return this.get('project', { id }, {});
  }

  user(username: string): Promise<OpenUserDto> {
    return this.get('user', { username }, {});
  }

  userBlogs(
    username: string,
    params: PageParams = {},
  ): Promise<OpenBlogListDto> {
    return this.get('userBlogs', { username }, params);
  }

  userCourses(
    username: string,
    params: PageParams = {},
  ): Promise<OpenCourseListDto> {
    return this.get('userCourses', { username }, params);
  }

  userProjects(
    username: string,
    params: PageParams = {},
  ): Promise<OpenProjectListDto> {
    return this.get('userProjects', { username }, params);
  }

  /** One page of the change feed. Store `nextCursor` and pass it next time. */
  changes(params: ChangesParams = {}): Promise<OpenChangesPageDto> {
    return this.get('changes', {}, params);
  }

  /**
   * Walks the change feed from `cursor` (or `since`) to the end and returns
   * every change plus the cursor to store for the next sync.
   */
  async syncChanges(params: Omit<ChangesParams, 'limit'>): Promise<{
    changes: OpenChangesPageDto['data'];
    nextCursor: string | null;
  }> {
    const changes: OpenChangesPageDto['data'] = [];
    let cursor = params.cursor;
    let page = await this.changes({ ...params, cursor, limit: 100 });
    changes.push(...page.data);
    while (page.hasMore && page.nextCursor) {
      cursor = page.nextCursor;
      page = await this.changes({ types: params.types, cursor, limit: 100 });
      changes.push(...page.data);
    }
    return { changes, nextCursor: page.nextCursor ?? cursor ?? null };
  }

  private async get<R extends RouteName, T extends object>(
    route: R,
    pathParams: Record<string, string>,
    query: Partial<Record<QueryOf<R>, QueryValue>>,
  ): Promise<T> {
    const path = ROUTES[route].path.replace(
      /\{(\w+)\}/g,
      (_m, name: string) => checkedPathParam(name, pathParams[name] ?? ''),
    );
    const search = new URLSearchParams();
    for (const [name, value] of Object.entries<QueryValue>(query)) {
      if (value === undefined) continue;
      search.set(name, Array.isArray(value) ? value.join(',') : String(value));
    }
    const qs = search.toString();
    const res = await this.fetchImpl(
      `${this.baseUrl}${path}${qs ? `?${qs}` : ''}`,
      {
        headers: { 'X-Api-Key': this.apiKey, Accept: 'application/json' },
        // Never follow a redirect: the key header would go along to wherever it points.
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );
    const text = await res.text();
    if (!res.ok) {
      const error = errorBody(parseLoose(text));
      const retry = Number(res.headers.get('retry-after'));
      throw new MeetadevApiError(
        res.status,
        error?.code ?? `http_${res.status}`,
        error?.message ?? `The API answered ${res.status}.`,
        Number.isFinite(retry) && retry > 0 ? retry : null,
      );
    }
    const body = parseLoose(text);
    if (!isDocumentedBody<T>(body)) {
      throw new MeetadevApiError(
        res.status,
        'invalid_response',
        'The API answered with something other than a JSON object.',
        null,
      );
    }
    return body;
  }
}
