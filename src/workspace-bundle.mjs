import {constants} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

// The caller publishes the workspace only after this function finishes successfully.
export async function stageBundleWorkspace({sourceDir, destinationDir, editablePaths, files}) {
  if (!Array.isArray(editablePaths) || !Array.isArray(files) || files.length < 1 || files.length > 2) {
    throw new Error('Invalid candidate workspace bundle');
  }
  const approved = new Set(editablePaths);
  if (approved.size !== editablePaths.length || [...approved].some((name) => (
    typeof name !== 'string' || !/^[a-z][a-z0-9-]*\.js$/.test(name)
  ))) {
    throw new Error('Invalid candidate workspace editable paths');
  }
  const replacements = new Map();
  for (const file of files) {
    if (!file || !approved.has(file.path) || replacements.has(file.path) || typeof file.content !== 'string') {
      throw new Error('Invalid candidate workspace replacement');
    }
    replacements.set(file.path, file.content);
  }

  const source = path.resolve(sourceDir);
  const destination = path.resolve(destinationDir);
  const parent = path.dirname(source);
  if (path.relative(parent, path.dirname(destination)) || !(await fs.lstat(parent)).isDirectory()) {
    throw new Error('Candidate workspace must be a sibling of the source workspace');
  }
  const runDir = await fs.realpath(parent);
  const sourcePath = path.join(runDir, path.basename(source));
  const destinationPath = path.join(runDir, path.basename(destination));
  if (!(await fs.lstat(sourcePath)).isDirectory()) {
    throw new Error('Candidate workspace source must be a regular directory');
  }
  const entries = await fs.readdir(sourcePath, {withFileTypes: true});
  if (entries.some((entry) => !entry.isFile())) {
    throw new Error('Candidate workspace source must contain only regular files');
  }
  const sourceNames = new Set(entries.map(({name}) => name));
  if ([...approved].some((name) => !sourceNames.has(name))) {
    throw new Error('Candidate workspace editable file is missing from the source');
  }

  // Exclusive creation reserves this name even when another caller stages concurrently.
  await fs.mkdir(destinationPath);
  const owned = await fs.lstat(destinationPath, {bigint: true});
  try {
    for (const name of sourceNames) {
      const outputPath = path.join(destinationPath, name);
      if (replacements.has(name)) {
        await fs.writeFile(outputPath, replacements.get(name), {flag: 'wx'});
      } else {
        await fs.copyFile(path.join(sourcePath, name), outputPath, constants.COPYFILE_EXCL);
      }
    }
  } catch (error) {
    try {
      const current = await fs.lstat(destinationPath, {bigint: true});
      if (current.isDirectory() && current.dev === owned.dev && current.ino === owned.ino
        && !path.relative(runDir, path.dirname(await fs.realpath(destinationPath)))) {
        await fs.rm(destinationPath, {recursive: true, force: true});
      }
    } catch (cleanupError) {
      if (cleanupError.code !== 'ENOENT') {
        throw new AggregateError([error, cleanupError], 'Could not stage or clean up the candidate workspace');
      }
    }
    throw error;
  }
}
