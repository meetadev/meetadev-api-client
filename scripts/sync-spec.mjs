// Replaces openapi.json with the live public API document.
// OPENAPI_URL overrides the source (e.g. a staging or local API).
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const url = process.env.OPENAPI_URL ?? 'https://api.meetadev.com/api/v1/open/docs-json';
const res = await fetch(url);
if (!res.ok) {
  console.error(`Could not fetch ${url}: HTTP ${res.status}`);
  process.exit(1);
}
const doc = await res.json();
if (!doc || typeof doc !== 'object' || !doc.paths || !doc.components) {
  console.error(`${url} did not return an OpenAPI document.`);
  process.exit(1);
}
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
writeFileSync(join(root, 'openapi.json'), `${JSON.stringify(doc, null, 2)}\n`);
console.log(`openapi.json updated from ${url} (${Object.keys(doc.paths).length} paths).`);
