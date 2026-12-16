# @meetadev/api-client

Typed client for the [meetadev](https://meetadev.com) public API: read public blogs, courses and projects, and keep your copy in sync. Node 18+ (it uses the built-in `fetch`).

```ts
import { MeetadevClient, MeetadevApiError } from '@meetadev/api-client'

const meetadev = new MeetadevClient({ apiKey: process.env.MEETADEV_API_KEY! })

const { data, nextCursor } = await meetadev.blogs({ author: 'yourhandle', limit: 10 })
const post = await meetadev.blog(data[0].slug)   // post.contentHtml, post.url, post.canonicalUrl

// Keep in sync: store `nextCursor`, act on every change.
const { changes, nextCursor: store } = await meetadev.syncChanges({ cursor: savedCursor })
for (const c of changes) {
  if (c.change === 'removed') await deleteLocalCopy(c.type, c.id)
  else await refetch(c.type, c.id)
}

try {
  await meetadev.lesson(courseId, lessonId)
} catch (err) {
  if (err instanceof MeetadevApiError && err.code === 'lesson_locked') { /* send learners to the course url */ }
}
```

- Get a key in **Settings › Developers** on meetadev. Keep it on your server.
- Limits: 60 requests a minute and 10,000 a day per key. A 429 has `err.retryAfter`.
- Rules for using the content (credit, link back, `rel="canonical"`, delete removed items): https://meetadev.com/legal/api-terms
- Full reference: https://api.meetadev.com/api/v1/open/docs

## Security

- **Your key stays with you.** The client sends it only to an `https:` base URL (plain `http:` only to localhost), never follows redirects, and never puts it in a URL.
- **Every request times out** (30 s by default; set `timeoutMs`).
- **Render safely.** Text fields are plain text: escape them. HTML comes only in `contentHtml` and `descriptionHtml`, already sanitised by meetadev. URL fields are absolute `https:` links (project links may be `http:`) or `null`.
- **Don't share responses across keys.** The API marks them `Cache-Control: private`.
- No runtime dependencies. Report a vulnerability privately to abuse@meetadev.com.

## Maintainers

- `openapi.json` is a snapshot of the live public API document (`GET https://api.meetadev.com/api/v1/open/docs-json`).
- `src/types.gen.ts` is generated from it by `scripts/generate-types.mjs`. Never edit it by hand.

**When the API changes**, the daily **Sync API spec** workflow opens a pull request with the new document and types. To do it by hand:

```bash
pnpm sync-spec                      # or OPENAPI_URL=http://localhost:3001/api/v1/open/docs-json pnpm sync-spec
pnpm test                           # drift tests fail if a route or query parameter changed
```

If the tests fail, update `ROUTES` in `src/client.ts`.

**Release:** bump `version` in `package.json`, then run `npm publish`. It refuses to publish stale types and builds first.

**Accepted advisory:** `GHSA-c6wh-w8c3-cv3g` (glob ≤14.0.5) is ignored in `pnpm.auditConfig`. It comes only through Jest's dev-only reporter, which needs glob 7, so it is never shipped, and it requires attacker-controlled glob paths, which this repo doesn't have. Re-check when Jest moves to glob ≥14.0.6.

## License

MIT
