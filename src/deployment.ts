import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

/** Software version, from package.json. The dashboard shows this, not the match-table revision. */
export const VERSION = (JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')) as { version: string }).version;

/** What tools/deploy.py writes to deployed.json. A missing or unreadable file is no record, not an error. */
const record = z.object({
  branch: z.string().min(1).max(500),
  commit: z.string().regex(/^[a-f0-9]{40}$/),
  pr: z.number().int().positive().optional(),
  at: z.iso.datetime(),
  local: z.boolean().optional(),
  release: z.string().max(200).optional(),
  dirty: z.boolean().optional(),
}).strict();

export async function deploymentRecord(filename: string) {
  try { return record.parse(JSON.parse(await readFile(filename, 'utf8'))); }
  catch { return null; }
}
