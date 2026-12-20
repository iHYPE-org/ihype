#!/usr/bin/env node
// Inventory route handlers and report what the acceptance walk actually proved.
// An inventory is not a test: never label an endpoint healthy because it exists.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

const root = join(process.cwd(), 'src', 'app', 'api');
const routes = [];
async function visit(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await visit(path);
    else if (entry.name === 'route.ts' || entry.name === 'route.js') {
      const source = await readFile(path, 'utf8');
      const methods = [...source.matchAll(/export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b|export\s+(?:const|let)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)]
        .map((m) => m[1] || m[2]);
      const segment = relative(root, dir).split(sep).join('/');
      routes.push({ path: '/api' + (segment ? '/' + segment : ''), methods: [...new Set(methods)].sort() });
    }
  }
}
await visit(root);
routes.sort((a, b) => a.path.localeCompare(b.path));
if (!routes.length) throw new Error('API route inventory is empty; refusing to report success.');

let report;
try { report = JSON.parse(await readFile('nightly-walk-report.json', 'utf8')); }
catch { report = null; }
const rows = Array.isArray(report?.rows) ? report.rows : [];
const wanted = [
  ['Stripe ticket sale', '16 + 31'], ['Stripe webhook replay', 'Replay'],
  ['Stripe refund reconciliation', 'R1'], ['Stripe advertising charge', '20b'],
  ['Email loopback sink (not live delivery)', '39'], ['Media upload (test environment)', '7'],
];
function key(item) {
  const cut = item.search(/[.:]/);
  return (cut === -1 ? item : item.slice(0, cut)).trim();
}
const lines = [
  '## API and connection inventory',
  '',
  `Found ${routes.length} API route files. This inventory is not proof that each endpoint works.`,
  'The acceptance walk exercises selected routes in a test environment; unlisted routes remain unverified.',
  '',
  '| Integration evidence | Result |',
  '| --- | --- |',
];
for (const [name, id] of wanted) {
  const matches = rows.filter((row) => typeof row.item === 'string' && key(row.item) === id);
  const status = matches.length ? matches.map((row) => row.status).join(', ') : 'NOT REPORTED';
  lines.push(`| ${name} | ${status.replace(/[^A-Z, _-]/g, '') || 'UNKNOWN'} |`);
}
lines.push('', 'Map basemap reachability is checked separately by the nightly workflow. Live email, storage, Mux, and other vendor connections are not proven by this inventory.', '', 'Full route inventory:');
for (const route of routes) lines.push(`- ${route.path} — ${route.methods.join(', ') || 'methods not statically identified'}`);
lines.push('');
await writeFile('nightly-api-inventory.md', lines.join('\n'));
console.log(`Wrote nightly-api-inventory.md (${routes.length} route files).`);
