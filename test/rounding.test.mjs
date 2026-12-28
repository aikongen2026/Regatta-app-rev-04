import test from 'node:test';
import assert from 'node:assert/strict';
import { extraTurn } from '../public/js/rounding.js';

const mark = [59.2, 10.7], north = [59.21, 10.7], south = [59.19, 10.7], west = [59.2, 10.68], east = [59.2, 10.72];

test('runding: varsler bare når siden går mot svingen', () => {
  assert.equal(extraTurn(north, mark, west, 'port'), true);      // høyresving med babord
  assert.equal(extraTurn(north, mark, west, 'starboard'), false);
  assert.equal(extraTurn(north, mark, east, 'starboard'), true); // venstresving med styrbord
  assert.equal(extraTurn(north, mark, east, 'port'), false);
  for (const side of ['port', 'starboard']) {
    assert.equal(extraTurn(south, mark, south, side), false);    // kryss-lens: begge sider er greie
    assert.equal(extraTurn(north, mark, south, side), false);    // rett fram
  }
});
