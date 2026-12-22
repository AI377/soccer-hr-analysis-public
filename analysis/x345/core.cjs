
// ==== CORE START（計算部分。画面に依存しない）====
const EDGE = 5, V_STOP = 0.5, MIN_TRAIN = 3, MIN_ROWS_FLOOR = 4, MIN_ROWS_NORMAL = 8
const ALL_FEATS = [
  { k: 'x3', l: 'x3 体の揺れ（PlayerLoad風）', needAcc: true },
  { k: 'x4', l: 'x4 加速度しきい値の上向き通過（イベント数）', needAcc: true },
  { k: 'x5', l: 'x5 停止（秒）', needAcc: false },
]
const sum = (a) => a.reduce((x, y) => x + y, 0)
const mean = (a) => sum(a) / a.length
const num = (v) => { const n = typeof v === 'number' ? v : parseFloat(String(v)); return isFinite(n) ? n : NaN }

// 時刻 → 秒。Excelのシリアル値（日）、UNIX秒・ミリ秒、日付文字列に対応
function parseTime(v) {
  if (v == null || v === '') return null
  const n = typeof v === 'number' ? v : Number(v)
  if (!isNaN(n)) {
    if (n > 20000 && n < 100000) return n * 86400
    return n > 1e11 ? n / 1000 : n
  }
  const d = Date.parse(String(v).replace(/\//g, '-'))
  return isNaN(d) ? null : d / 1000
}

// 生データを1秒ごとにまとめる（行ごとに add、最後に finish）
class Collector {
  constructor(m) {
    if (!['kmh', 'ms'].includes(m.unit)) throw Error('速度単位を kmh または ms で指定してください')
    if (m.ax >= 0 && m.ay >= 0 && m.az >= 0 && !['g', 'ms2'].includes(m.accUnit)) throw Error('加速度単位を g または ms2 で指定してください')
    this.m = m; this.t0 = null; this.b = []; this.p = null; this.lastT = null; this.accSamples = []
  }
  add(r) {
    const m = this.m
    const t = parseTime(r[m.time])
    if (t == null) return
    if (this.lastT !== null && t <= this.lastT) throw Error('時刻は重複せず昇順である必要があります')
    const contiguous = this.lastT !== null && t - this.lastT <= 0.5
    this.lastT = t
    if (this.t0 == null) this.t0 = t
    const s = Math.floor(t - this.t0)
    if (s < 0 || s > 172800) return
    const b = this.b[s] || (this.b[s] = { sp: 0, ns: 0, hr: 0, nh: 0, pl: 0, mx: 0 })
    const sp = num(r[m.speed]); if (!isNaN(sp)) { b.sp += sp; b.ns++ }
    const hr = num(r[m.hr]); if (hr >= 30 && hr <= 230) { b.hr += hr; b.nh++ }
    if (m.ax >= 0 && m.ay >= 0 && m.az >= 0) {
      const a = [num(r[m.ax]), num(r[m.ay]), num(r[m.az])].map(v => m.accUnit === 'ms2' ? v / 9.80665 : v)
      if (a.every(isFinite)) {
        const mag = Math.hypot(...a)
        this.accSamples.push({t: t - this.t0, mag})
        b.mx = Math.max(b.mx, mag)
        if (this.p && contiguous) b.pl += Math.hypot(a[0] - this.p[0], a[1] - this.p[1], a[2] - this.p[2])
        this.p = a
      } else { this.p = null; this.accSamples.push({t: t - this.t0, mag: NaN}) }
    }
  }
  finish(name) {
    const N = this.b.length, mk = () => new Float64Array(N)
    const speed = mk().fill(NaN), hr = mk().fill(NaN), pl = mk(), mx = mk()
    this.b.forEach((b, i) => { if (!b) return; if (b.ns) speed[i] = b.sp / b.ns; if (b.nh) hr[i] = b.hr / b.nh; pl[i] = b.pl; mx[i] = b.mx })
    const unit = this.m.unit
    if (unit === 'kmh') for (let i = 0; i < N; i++) speed[i] /= 3.6
    return { name, N, unit, accUnit: 'g', accSamples: this.accSamples, hasAcc: this.m.ax >= 0 && this.m.ay >= 0 && this.m.az >= 0, speed, hr, pl, mx }
  }
}

// 区切り（窓）ごとに x3, x4, x5 と心拍の変化を出す
function windows(s, min, thr, minFill) {
  if (!(thr > 1)) throw Error('衝撃しきい値は重力を含む合成加速度のg値として1より大きく指定してください')
  // 上向き通過を1イベントとし、0.2秒以内はまとめる。0.5秒超の欠測をまたがない。
  const events = []
  let previous = null, lastEvent = -Infinity
  for (const a of s.accSamples || []) {
    if (previous && a.t - previous.t <= 0.5 && Number.isFinite(previous.mag) && Number.isFinite(a.mag) && previous.mag < thr && a.mag >= thr) {
      if (a.t - lastEvent >= 0.2 - 1e-6) { events.push(a.t); lastEvent = a.t }
    }
    previous = a
  }
  const W = min * 60, rows = []
  for (let st = 0; st < s.N; st += W) {
    const e = Math.min(st + W, s.N)
    if (e - st < 2 * EDGE) continue
    if (minFill > 0 && e - st < minFill * W) continue // 端数の短い窓を除く
    const r = { win: `${st / 60}–${st / 60 + min}分`, file: s.name, sec: e - st, hr0: NaN, hr1: NaN, dhr: NaN, hrSpan: NaN, x3: 0, x4: 0, x5: 0 }
    for (let i = st; i < e; i++) {
      r.x3 += s.pl[i]
      if (s.speed[i] < V_STOP) r.x5 += 1
    }
    r.x4 = events.filter(t => t >= st && t < e).length
    const startHR = Array.from(s.hr.slice(st, st + EDGE)), endHR = Array.from(s.hr.slice(e - EDGE, e))
    // 区間端の各5秒すべてに実測心拍が必要。欠測を内側の測定値で置き換えない。
    if (startHR.every(Number.isFinite) && endHR.every(Number.isFinite)) {
      r.hr0 = mean(startHR); r.hr1 = mean(endHR); r.dhr = r.hr1 - r.hr0
      r.hrSpan = e - st - EDGE
    }
    rows.push(r)
  }
  return rows
}

const rng = (seed) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const kOf = (rows, key) => { let a = 0, b = 0; for (const r of rows) { a += r[key] * r.dhr; b += r[key] ** 2 } return b > 0 ? a / b : 0 }
// 区切りを選び直して k を求め直す（ブートストラップ）→ 範囲と「k>0 の割合」
function boot(rows, key, B = 1000) {
  const rnd = rng(1), n = rows.length, ks = []
  for (let b = 0; b < B; b++) { let a = 0, c = 0; for (let i = 0; i < n; i++) { const r = rows[(rnd() * n) | 0]; a += r[key] * r.dhr; c += r[key] ** 2 } ks.push(c > 0 ? a / c : 0) }
  ks.sort((x, y) => x - y)
  return { lo: ks[(B * 0.025) | 0], hi: ks[(B * 0.975) | 0], pos: ks.filter((k) => k > 0).length / B }
}
function corr(x, y) {
  const mx = mean(x), my = mean(y); let a = 0, b = 0, c = 0
  for (let i = 0; i < x.length; i++) { a += (x[i] - mx) * (y[i] - my); b += (x[i] - mx) ** 2; c += (y[i] - my) ** 2 }
  return b > 0 && c > 0 ? a / Math.sqrt(b * c) : 0
}
function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]])
  for (let i = 0; i < n; i++) {
    let p = i
    for (let j = i + 1; j < n; j++) if (Math.abs(M[j][i]) > Math.abs(M[p][i])) p = j
    ;[M[i], M[p]] = [M[p], M[i]]
    for (let j = i + 1; j < n; j++) { const q = M[j][i] / (M[i][i] || 1e-12); for (let k = i; k <= n; k++) M[j][k] -= q * M[i][k] }
  }
  const x = Array(n).fill(0)
  for (let i = n - 1; i >= 0; i--) { let s = M[i][n]; for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j]; x[i] = s / (M[i][i] || 1e-12) }
  return x
}
// 段階2: z = k·x を材料にリッジ回帰（始めの心拍 c の項つき）
function trainStack(rows, keys, lam) {
  const k = keys.map((q) => kOf(rows, q)), n = rows.length, p = keys.length + 1
  const Z = rows.map((r) => [...keys.map((q, j) => k[j] * r[q]), r.hr0])
  const mu = Array.from({ length: p }, (_, j) => mean(Z.map((z) => z[j])))
  const sd = Array.from({ length: p }, (_, j) => Math.sqrt(mean(Z.map((z) => (z[j] - mu[j]) ** 2))) || 1)
  const yb = mean(rows.map((r) => r.dhr))
  const S = Z.map((z) => z.map((v, j) => (v - mu[j]) / sd[j]))
  const A = Array.from({ length: p }, (_, i) => Array.from({ length: p }, (_, j) => sum(S.map((s) => s[i] * s[j])) / n + (i === j ? lam : 0)))
  const bv = Array.from({ length: p }, (_, i) => sum(S.map((s, t) => s[i] * (rows[t].dhr - yb))) / n)
  const coef = solve(A, bv).map((v, j) => v / sd[j])
  const b0 = yb - sum(coef.map((c, j) => c * mu[j]))
  const w = coef.slice(0, -1), c = coef[p - 1]
  return { keys, k, w, c, b0, predict: (r) => b0 + sum(keys.map((q, j) => w[j] * k[j] * r[q])) + c * r.hr0 }
}
// 検証: 複数試合なら1試合抜き、1試合だけなら時間ブロック（最大5分割）
function evaluate(rows, keys, cands, lam) {
  const ids = [...new Set(rows.map((r) => r.file))], multi = ids.length >= 2
  const K = Math.min(5, rows.length)
  const F = multi ? rows.map((r) => ids.indexOf(r.file)) : rows.map((_, i) => Math.floor((i * K) / rows.length))
  const nf = Math.max(...F) + 1, eS = [], eB = []
  const eC = Object.fromEntries(cands.map((c) => [c, []]))
  for (let f = 0; f < nf; f++) {
    const tr = rows.filter((_, i) => F[i] !== f), te = rows.filter((_, i) => F[i] === f)
    if (tr.length < MIN_TRAIN || !te.length) continue
    const m = trainStack(tr, keys, lam)
    for (const r of te) { eS.push(Math.abs(r.dhr - m.predict(r))); eB.push(Math.abs(r.dhr)) }
    for (const c of cands) { const k = kOf(tr, c); for (const r of te) eC[c].push(Math.abs(r.dhr - k * r[c])) }
  }
  const mae = (a) => (a.length ? mean(a) : NaN)
  return { mode: multi ? '1試合抜き' : K < 5 ? `時間ブロック${K}分割（1試合のみ・区間が少ない）` : '時間ブロック5分割（1試合のみ）', n: eS.length, stack: mae(eS), base: mae(eB), single: Object.fromEntries(cands.map((c) => [c, mae(eC[c])])) }
}

function analyze(series, opt) {
  const { win, thr, lam, minRows, minFill } = opt
  const hasAccAll = series.length > 0 && series.every((s) => s.hasAcc)
  const feats = ALL_FEATS.filter((f) => !f.needAcc || hasAccAll)
  const rows = series.flatMap((s) => windows(s, win, thr, minFill)).filter((r) => isFinite(r.dhr))
  const need = Math.max(MIN_ROWS_FLOOR, minRows)
  if (rows.length < need) return { err: `心拍が取れた区間が ${rows.length} 件しかありません（${need}件以上必要）。区切り幅を短くするか、最低区間数を下げてください（下限${MIN_ROWS_FLOOR}件）。` }
  const cands = feats.map((f) => f.k).filter((k) => new Set(rows.map((r) => r[k])).size > 1)
  if (!cands.length) return { err: 'x3〜x5 がすべて一定で、分析できません。列の選び方としきい値を確認してください。' }
  const small = rows.length < MIN_ROWS_NORMAL
  const model = trainStack(rows, cands, lam), ev = evaluate(rows, cands, cands, lam)
  rows.forEach((r) => { r.pred = r.hr0 + model.predict(r); r.resid = r.dhr - model.predict(r) })
  const y = rows.map((r) => r.dhr), yb = mean(y), sst = sum(y.map((v) => (v - yb) ** 2))
  const stage1 = cands.map((c) => {
    const k = kOf(rows, c), bt = boot(rows, c)
    const sse = sum(rows.map((r) => (r.dhr - k * r[c]) ** 2))
    const gain = ev.base - ev.single[c]
    const excl0 = bt.lo > 0 || bt.hi < 0
    const overlap = Math.max(0, ...cands.filter((o) => o !== c).map((o) => Math.abs(corr(rows.map((r) => r[c]), rows.map((r) => r[o])))))
    return { key: c, label: feats.find((f) => f.k === c).l, k, lo: bt.lo, hi: bt.hi, pos: bt.pos, r2: sst > 0 ? 1 - sse / sst : NaN, mae: ev.single[c], gain, overlap,
      verdict: gain > 0 && excl0 ? '◎ 有望' : gain > 0 || excl0 ? '○ 可能性あり' : '△ 弱い' }
  }).sort((a, b) => (isNaN(b.gain) ? -1e9 : b.gain) - (isNaN(a.gain) ? -1e9 : a.gain))
  const contrib = Object.fromEntries(cands.map((k, j) => [k, model.w[j] * model.k[j] * mean(rows.map((r) => r[k]))]))
  const inMae = mean(rows.map((r) => Math.abs(r.resid)))
  const farHr = rows.filter((r) => r.hrSpan < 0.5 * r.sec).length
  return { win, rows, cands, feats, model, ev, stage1, contrib, inMae, small, farHr, skipped: feats.filter((f) => !cands.includes(f.k)).map((f) => f.k), noAcc: !hasAccAll }
}
// ==== CORE END ====


function splitCsv(line) {
  if (line.indexOf('"') < 0) return line.split(',')
  const out = []; let cur = '', q = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++ } else q = false } else cur += ch }
    else if (ch === '"') q = true
    else if (ch === ',') { out.push(cur); cur = '' } else cur += ch
  }
  out.push(cur); return out
}
module.exports={Collector,windows,analyze,trainStack,evaluate,splitCsv};
