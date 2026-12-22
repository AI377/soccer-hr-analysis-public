// Experimental load score. Each call represents one completed five-minute block.
'use strict'
const clamp = (value, max = 1) => Math.min(max, Math.max(0, value))
const finite = Number.isFinite

function initialState() {
  return { hp: 100, seconds: 0, consecutiveExcess: 0, incomplete: false }
}

function update(state, block, reference) {
  if (!finite(state.hp) || state.hp < 0 || state.hp > 100 ||
      !Number.isInteger(state.seconds) || state.seconds !== block.start ||
      !Number.isInteger(state.consecutiveExcess) || state.consecutiveExcess < 0) {
    throw new Error('Invalid state or nonconsecutive block')
  }
  for (const key of ['speed', 'shake']) {
    if (!finite(reference[key]) || reference[key] <= 0) throw new Error('Invalid load reference')
  }
  const seconds = state.seconds + 300
  if (![block.speed, block.shake, block.stopShare].every(finite) ||
      block.speed < 0 || block.shake < 0 || block.stopShare < 0 || block.stopShare > 1) {
    return {state: {...state, seconds, incomplete:true, consecutiveExcess:0},
      status:'missing-motion', delta:0, cost:0, extra:0, recovery:0}
  }
  // Reference values are derived only from training sessions.
  const intensity = 0.6 * clamp(block.speed / reference.speed) +
                    0.4 * clamp(block.shake / reference.shake)
  const cost = 5 * intensity
  const paired = [block.startHR, block.endHR].every(v => finite(v) && v >= 30 && v <= 230)
  const comparable = paired && finite(block.expected)
  const forecastAvailable = paired && finite(block.forecast) && finite(block.beforeHR)
  const excess = comparable ? Math.max(0, block.endHR - block.expected) : 0
  const consecutiveExcess = excess > 15 ? state.consecutiveExcess + 1 : 0
  const extra = consecutiveExcess >= 2 ? 2 * clamp((excess - 15) / 30) : 0
  const drop = paired ? block.startHR - block.endHR : 0
  const predictedDrop = forecastAvailable ? block.beforeHR - block.forecast : null
  // A shortfall reduces recovery credit only. It cannot create a second penalty.
  const shortfall = forecastAvailable ? Math.max(0, predictedDrop - (block.beforeHR - block.endHR)) : null
  const discount = 1 - 0.5 * clamp(((shortfall ?? 0) - 20) / 30)
  const recovery = paired && block.stopShare >= 0.6
    ? 8 * block.stopShare * clamp(drop / 25) * discount : 0
  const hp = clamp(state.hp - cost - extra + recovery, 100)
  const status = !paired ? 'motion-only' : !comparable || !forecastAvailable ? 'partial' : 'complete'
  return {state:{hp,seconds,consecutiveExcess,incomplete:state.incomplete || status!=='complete'},
    status, delta:hp-state.hp, cost, extra, recovery, predictedDrop, shortfall}
}
module.exports = {initialState,update}

