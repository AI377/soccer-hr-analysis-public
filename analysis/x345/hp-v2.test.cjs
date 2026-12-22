// node analysis/x345/hp-v2.test.cjs
// Synthetic input only. Experimental score, not a medical or substitution rule.
const assert = require('node:assert/strict')
const {initialState, update} = require('./hp-v2.cjs')

// Reference = training records' 90th percentile of 5-minute mean speed
// and mean per-second sum of 3-axis acceleration changes.
const reference = {speed:2, shake:2}
const block = {
  start:0,           // elapsed seconds, increment by 300
  speed:2,           // mean speed in m/s
  shake:2,           // same units as reference.shake
  distance:2,        // mean GPS displacement per second (m/s), null if missing
  stopShare:0,       // fraction below 0.5 m/s
  startHR:140,       // first five seconds, bpm
  endHR:152,         // last five seconds
  expected:130,      // motion-based estimate of endHR
  beforeHR:null,     // five seconds immediately preceding the block
  forecast:null      // 300-second forecast made at the start
}
const first = update(initialState(), block, reference)
const second = update(first.state, {...block,start:300}, reference)
assert.equal(first.extra, 0)
assert(second.extra > 0)
assert(second.state.maxHP < first.state.maxHP)
assert.throws(() => update(first.state, block, reference))
const gap = update(second.state, {...block,start:600,speed:null}, reference)
assert.equal(gap.delta, 0)
const missing = update(second.state, {...block,start:600,startHR:null}, reference)
assert.equal(missing.extra + missing.recovery, 0)
const quiet = {...block,start:600,speed:0.1,shake:0.1,distance:0.1,startHR:null,stopShare:0.9}
const low = update(second.state, quiet, reference)
assert(low.delta > 0 && low.estimated)
assert.equal(update(second.state, {...quiet,distance:null}, reference).recovery, 0)
assert(low.state.hp <= low.state.maxHP)
console.log('HP checks passed')

