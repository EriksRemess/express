import { writeFile } from 'node:fs/promises';
import db from 'mime-db';
import mime from 'mime-types';

// Use mime-types' preferred mapping when multiple types claim an extension.
const types = Object.fromEntries(
  Object.keys(mime.types).sort().map(ext => [ext, mime.types[ext]])
);
const charsets = Object.create(null);
for (const [type, entry] of Object.entries(db)) {
  if (entry.charset) charsets[type] = entry.charset.toLowerCase();
}

const output = new URL('../lib/utils/mime-data.json', import.meta.url);
await writeFile(output, JSON.stringify({ types, charsets }, null, 2) + '\n');
