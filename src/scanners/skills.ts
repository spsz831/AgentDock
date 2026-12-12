import fs from 'node:fs/promises';
import path from 'node:path';

/** Find immediate skill directories, retaining the path of directory links. */
export async function collectSkills(dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const skills: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    try {
      if ((await fs.stat(full)).isDirectory() && (await fs.stat(path.join(full, 'SKILL.md'))).isFile()) {
        skills.push(full);
      }
    } catch {
      // Missing, inaccessible or dangling entries are not skills.
    }
  }
  return skills.sort();
}
