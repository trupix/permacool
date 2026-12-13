import assert from 'node:assert/strict';
import test from 'node:test';
import { initialLookup } from '../server/initial-lookup.ts';

test('a successful or unknown device lookup does not retry', async () => {
  for (const value of [null, {id:'example'}]) {
    assert.equal(await initialLookup(async phase => {
      assert.equal(phase,'device_lookup');
      return value;
    }), value);
  }
});

test('recover a short disconnect before any write, even without a Prisma code', async () => {
  await Promise.all([new Error("Can't reach database server"), {errorCode:'P1001'}, {code:'P1017'}, {code:'P2024'}].map(async failure => {
    const calls = [];
    const result = await initialLookup(async phase => {
      calls.push(phase);
      if (calls.length === 1) throw failure;
      return 'found';
    });
    assert.equal(result,'found');
    assert.deepEqual(calls,['device_lookup','device_lookup_retry']);
  }));
});

test('one retry maximum; authentication, schema and unrecognized errors fail immediately', async () => {
  for (const [failure, limit] of [[{code:'P1002'},2],[{code:'P1000'},1],[{code:'P2021'},1],[new Error('unknown'),1]]) {
    let attempts = 0;
    await assert.rejects(initialLookup(async () => { attempts++; throw failure; }), e => e === failure);
    assert.equal(attempts, limit);
  }
});
