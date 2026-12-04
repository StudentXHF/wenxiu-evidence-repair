import path from 'node:path';
import {fileURLToPath} from 'node:url';
export const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
export const RUNS=path.join(ROOT,'runs');
export function within(root, relative) {
  const target=path.resolve(root,relative);
  if(target!==root && !target.startsWith(root+path.sep)) throw new Error('Path outside allowed directory');
  return target;
}
