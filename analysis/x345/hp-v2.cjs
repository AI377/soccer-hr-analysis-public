'use strict'
// Experimental 5-minute load score. Reset state at the start of each recording.
const baseline = require('./hp.cjs')
const bounded = x => Math.max(0, Math.min(1, x))
const validHR = x => Number.isFinite(x) && x >= 30 && x <= 230

function initialState() {
  return {...baseline.initialState(), maxHP:100, cumulativeCost:0, excess:0, estimatedBlocks:0}
}

function update(state, block, reference) {
  if (![state.maxHP, state.cumulativeCost, state.excess].every(Number.isFinite) ||
      state.maxHP < state.hp || state.maxHP > 100 || state.cumulativeCost < 0 ||
      state.excess < 0 || !Number.isInteger(state.estimatedBlocks) || state.estimatedBlocks < 0) {
    throw new Error('Invalid HP state')
  }
  const previous = baseline.update(state, block, reference)
  const decayed = state.excess * Math.SQRT1_2 // 10 minute half-life
  if (previous.status === 'missing-motion') {
    return {...previous, estimated:false, capLoss:0, state:{...previous.state, excess:decayed}}
  }
  const {cost,status} = previous
  const paired = validHR(block.startHR) && validHR(block.endHR)
  const comparable = paired && validHR(block.expected)
  const difference = comparable ? Math.max(0, block.endHR - block.expected - 12) : 0
  const excess = decayed + Math.min(30, difference)
  const extra = difference > 0 ? 2 * bounded((excess - 15) / 45) : 0
  const cumulativeCost = state.cumulativeCost + cost
  const maxHP = 100 - 30 * (1 - Math.exp(-cumulativeCost / 75))

  // Motion-only credit is provisional. Gate on independent position displacement.
  const recoveryCost = reference.missingRecoveryCost ?? cost
  if (!Number.isFinite(recoveryCost) || recoveryCost < 0 || recoveryCost > 5) {
    throw new Error('Invalid recovery cost')
  }
  const estimated = !paired && Number.isFinite(block.distance) &&
    block.distance >= 0 && block.distance < 0.5 && block.stopShare >= 0.6 && recoveryCost < 1
  const credit = estimated ? 2 * block.stopShare * (1 - recoveryCost) : 0
  const recovery = paired ? previous.recovery : credit
  const raw = state.hp - cost - extra + recovery
  const hp = Math.min(maxHP, Math.max(0, raw))
  const capLoss = Math.max(0, raw - maxHP)
  return {
    ...previous, extra, recovery, estimated, capLoss, delta:hp-state.hp,
    state:{...previous.state, hp, maxHP, cumulativeCost, excess,
      estimatedBlocks:state.estimatedBlocks + Number(estimated), incomplete:state.incomplete || status !== 'complete'}
  }
}

module.exports = {initialState,update}

