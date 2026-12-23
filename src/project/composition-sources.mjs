import { lstatSync } from 'node:fs';
import { resolve, sep } from 'node:path';

/**
 * Ensure every native composition referenced by a timeline is an included,
 * regular file below the project root. Composition sources are treated as
 * data; this validator never loads or executes them.
 */
export function validateCompositionSources(projectRoot, timeline, includedPaths) {
  const root = resolve(projectRoot);
  const included =
    includedPaths === undefined ? undefined : includedPaths instanceof Set ? includedPaths : new Set(includedPaths);
  for (const track of timeline.tracks ?? []) {
    if (track.kind !== 'overlay') continue;
    for (const clip of track.clips ?? []) {
      if (clip.composition === undefined) continue;
      const path = clip.composition;
      const detail = { path, trackId: track.id, clipId: clip.id };
      const fullPath = typeof path === 'string' ? resolve(root, ...path.split('/')) : undefined;
      if (fullPath && !fullPath.startsWith(`${root}${sep}`))
        throw compositionError('COMPOSITION_SOURCE_ESCAPE', 'escapes the project directory', detail);
      if (!isProjectRelativePath(path))
        throw compositionError('COMPOSITION_SOURCE_INVALID_PATH', 'must be a valid project-relative path', detail);

      let current = root;
      for (const part of path.split('/')) {
        current = resolve(current, part);
        let info;
        try {
          info = lstatSync(current);
        } catch (error) {
          if (error.code === 'ENOENT') throw compositionError('COMPOSITION_SOURCE_MISSING', 'does not exist', detail);
          throw error;
        }
        if (info.isSymbolicLink())
          throw compositionError('COMPOSITION_SOURCE_SYMLINK', 'traverses a symbolic link', detail);
        if (current !== fullPath && !info.isDirectory())
          throw compositionError('COMPOSITION_SOURCE_INVALID_ENTRY', 'contains a non-directory path entry', detail);
        if (current === fullPath && !info.isFile())
          throw compositionError('COMPOSITION_SOURCE_INVALID_ENTRY', 'must resolve to a regular file', detail);
      }

      if (included && !included.has(path))
        throw compositionError('COMPOSITION_SOURCE_NOT_INCLUDED', 'is not included in the portable project', detail);
    }
  }
}

function isProjectRelativePath(path) {
  return (
    typeof path === 'string' &&
    path.length > 0 &&
    path === path.trim() &&
    !path.includes('\\') &&
    !path.includes('\0') &&
    !path.startsWith('/') &&
    !/^[a-z]:/i.test(path) &&
    path.split('/').every((part) => part && part !== '.' && part !== '..' && !part.includes(':'))
  );
}

function compositionError(code, message, { path, trackId, clipId }) {
  const error = new TypeError(
    `${code}: composition source ${JSON.stringify(path)} ${message} (track ${trackId}, clip ${clipId}).`,
  );
  error.code = code;
  error.path = path;
  error.trackId = trackId;
  error.clipId = clipId;
  return error;
}
