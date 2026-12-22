'use strict'

const v2 = require('./hp-v2.cjs')
const shortDecay = 2 ** (-5 / 15)
const normalizeLoad = load => 1 - Math.exp(-load / 75)
const clamp = value => Math.min(1, Math.max(0, value))

function initialState() {
  return {...v2.initialState(), longLoad: 0, shortLoad: 0}
}

function update(state, block, reference) {
  const {longLoad, shortLoad} = state
  if (![longLoad, shortLoad].every(value => Number.isFinite(value) && value >= 0)) {
    throw new Error('Invalid HP v3 load history')
  }
  const current = 0.6 * clamp(block.speed / reference.speed) +
    0.4 * clamp(block.shake / reference.shake)
  const score = clamp(0.65 * normalizeLoad(longLoad) +
    0.10 * normalizeLoad(shortLoad) + 0.25 * current)
  const result = v2.update(state, block, {
    speed: reference.speed,
    shake: reference.shake,
    motionScore: score,
    missingRecoveryCost: 5 * current
  })
  const currentCost = result.status === 'missing-motion' ? 0 : 5 * current
  return {
    ...result,
    state: {
      ...result.state,
      longLoad: longLoad + currentCost,
      shortLoad: shortLoad * shortDecay + currentCost
    }
  }
}

module.exports = {initialState, update}
