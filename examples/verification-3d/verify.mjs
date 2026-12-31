import { verify } from './world.mjs';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const actual = verify();
assert.deepEqual(actual, JSON.parse(readFileSync(new URL('./trace.json', import.meta.url), 'utf8')));
console.log(JSON.stringify(actual, null, 2));
