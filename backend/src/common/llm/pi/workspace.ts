import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export const writeWorkspaceFile = async (
  workspacePath: string,
  content: string | Buffer,
) => {
  const path = resolve(process.cwd(), `.${workspacePath}`);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
};
