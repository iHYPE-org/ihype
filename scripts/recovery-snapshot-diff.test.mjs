import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareSnapshotRows } from './recovery-snapshot-diff.mjs';

test('counts additions, updates, removals and unchanged rows without exposing values', () => {
  const oldRows = [{id:'private-a',name:'before'}, {id:'private-b'}, {id:'private-c', values:{a:1,b:2}}];
  const newRows = [{id:'private-a',name:'after'}, {id:'private-c', values:{b:2,a:1}}, {id:'private-d'}];
  const result = compareSnapshotRows(oldRows, newRows);
  assert.deepEqual(result, {added:1,updated:1,removed:1,unchanged:1});
  assert.equal(JSON.stringify(result).includes('private-'), false);
});
test('rejects missing or duplicate identities without exposing identity', () => {
  assert.throws(() => compareSnapshotRows([{id:'secret'},{id:'secret'}], []), /duplicate identifiers/);
  assert.throws(() => compareSnapshotRows([{name:'x'}], []), /non-empty string id/);
  assert.throws(() => compareSnapshotRows(null, []), /array/);
});
test('recognizes nested edits, nulls and array ordering', () => {
  assert.deepEqual(compareSnapshotRows(
    [{id:'1',n:null,a:[1,2]}], [{id:'1',n:null,a:[2,1]}],
  ), {added:0,updated:1,removed:0,unchanged:0});
});
