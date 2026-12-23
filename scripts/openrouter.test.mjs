import assert from 'node:assert/strict';
import test from 'node:test';
import { freeDecisionModels, decisionBody, parseDecision } from '../src/openrouter.js';

const model = (id, pricing = { prompt: '0', completion: '0' }) => ({
  id, name: id, pricing, architecture: { input_modalities: ['text'], output_modalities: ['decisions'] }
});

test('catalog includes only free text decision models including request fees', () => {
  const rows = [model('free'), model('paid', { prompt: '.001', completion: '0' }),
    model('fee', { prompt: '0', completion: '0', request: '.1' }), model('unknown', {}),
    { ...model('chat'), architecture: { input_modalities: ['text'], output_modalities: ['text'] } }];
  assert.deepEqual(freeDecisionModels(rows), [{ id: 'free', name: 'free' }]);
});

test('decisions receive full resume and job text with an ordered rubric', () => {
  const body = decisionBody('perplexity/example:free', 'My resume', 'Job text');
  assert.deepEqual(body.state, { resume: 'My resume', job_description: 'Job text' });
  assert.equal(body.questions.match.type, 'score');
  assert.equal(body.questions.match.criteria.length, 5);
  assert.deepEqual(body.provider.max_price, { prompt: 0, completion: 0, request: 0 });
});

test('expected rubric scores normalize to percentages and preserve zero', () => {
  for (const [score, expected] of [[0, 0], [1.84, 46], [3, 75], [4, 100]]) {
    assert.equal(parseDecision({ answers: { match: { type: 'score', score } } }), expected);
  }
  for (const answer of [{ type: 'score', score: 101 }, { type: 'score', score: '3' },
    { type: 'score', score: NaN }, { type: 'noul', noul: .8 }, {}, { type: 'refusal' }]) {
    assert.throws(() => parseDecision({ answers: { match: answer } }));
  }
});
