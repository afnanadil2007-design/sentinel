import {test} from 'node:test';
import assert from 'node:assert/strict';
import {verifyNumbers,contradictions,similarity,patternViolations} from '../src/verification.js';
test('exact numeric tokens reject substring and formerly exempt zero/one/year claims',()=>{
  assert.deepEqual(verifyNumbers('2 incidents and 1 failed job in 2026',['12 incidents; 503 HTTP']),['2','1','2026']);
  assert.deepEqual(verifyNumbers('1,120 ms and 6 days',['1120 ms; 6 days']),[]);
  assert.deepEqual(verifyNumbers('0 incidents',[]),['0']);
});
test('false incident negation is detected independently of number claims',()=>{
  assert.equal(contradictions('No open incidents',1).length,1);assert.equal(contradictions('No open incidents',0).length,0);
});
test('generic banned-pattern and shingle checks are pure and deterministic',()=>{
  assert.equal(patternViolations('Guaranteed uptime',[/guaranteed/i]).length,1);
  assert.equal(similarity('a b c d e f g','a b c d e f g'),1);assert.equal(similarity('a b c d e','v w x y z'),0);
});
