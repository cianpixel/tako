import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { transpile } from './helpers/transpile.mjs';

const source = readFileSync(new URL('../src/utils/agentEventReplay.ts', import.meta.url), 'utf8');
const compiled = transpile(source, { format: 'esm' }).outputText;
const { isRecentAgentReplay, isCurrentReplayedTransition } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);

test('only recent events replayed after an established connection qualify', () => {
  assert.equal(isRecentAgentReplay(true, 5, 9_000, 10_000), true);
  for (const args of [[true, 0, 9_000, 10_000], [true, 5, NaN, 10_000], [true, 5, 10_001, 10_000], [true, 5, 1_000, 20_000], [false, 5, 9_000, 10_000]]) {
    assert.equal(isRecentAgentReplay(...args), false);
  }
});

test('replay alerts require the same current state, revision and turn', () => {
  const event = { id:'t', status:'running', activity_state:'permission', activity_revision:3, activity_turn_id:'one' };
  assert.equal(isCurrentReplayedTransition(event, event), true);
  for (const current of [undefined, {...event, status:'exited'}, {...event, activity_state:'working'}, {...event, activity_revision:4}, {...event, activity_turn_id:'two'}]) {
    assert.equal(isCurrentReplayedTransition(event, current), false);
  }
  assert.equal(isCurrentReplayedTransition({...event, activity_revision:undefined}, event), false);
});
