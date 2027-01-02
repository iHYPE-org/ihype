import { isDeepStrictEqual } from 'node:util';

// Compare JSON rows from two already-isolated snapshots. Never prints rows,
// identifiers or values and does not connect to a database or restore data.
export function compareSnapshotRows(older, newer) {
  const index = (rows) => {
    if (!Array.isArray(rows)) throw new TypeError('Snapshot must be an array');
    const map = new Map();
    for (const row of rows) {
      if (!row || Array.isArray(row) || typeof row !== 'object' ||
          typeof row.id !== 'string' || !row.id) {
        throw new TypeError('Each row requires a non-empty string id');
      }
      if (map.has(row.id)) throw new Error('Snapshot contains duplicate identifiers');
      map.set(row.id, row);
    }
    return map;
  };
  const before = index(older);
  const after = index(newer);
  const result = { added: 0, updated: 0, removed: 0, unchanged: 0 };
  for (const [id, row] of before) {
    if (!after.has(id)) result.removed += 1;
    else if (isDeepStrictEqual(row, after.get(id))) result.unchanged += 1;
    else result.updated += 1;
  }
  for (const id of after.keys()) if (!before.has(id)) result.added += 1;
  return result;
}
