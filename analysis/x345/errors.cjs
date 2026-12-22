const {read,ids}=require('./select-model.cjs')
const {extract,test}=require('./motion-only.cjs')
const {history,train,estimate}=require('./history.cjs')
const fs=require('fs'),path=require('path'),assert=require('assert/strict')
const mean=a=>a.reduce((s,x)=>s+x,0)/a.length
const med=a=>a.slice().sort((a,b)=>a-b)[Math.floor(a.length/2)]
const valid=a=>a.every(Number.isFinite)
function jump(h){return h.some((x,i)=>i>0&&Math.abs(x-h[i-1])>=15)}
// 診断専用。学習・推定関数には渡さない。
function diagnose(s,i,r){
  const h=s.hr.slice(i,i+300),v=s.speed.slice(i,i+295)
  return {'区間内の心拍欠測あり':!valid(h),'心拍欠測が2割以上':h.filter(x=>!isFinite(x)).length>=60,
    '1秒で15bpm以上の心拍変化':jump(h),'終点側30秒の心拍欠測':!valid(h.slice(-30)),
    '終点側30秒で急変':jump(h.slice(-30)),'開始側30秒で急変':jump(h.slice(0,30)),
    '開始前60秒に心拍欠測':!valid(s.hr.slice(Math.max(i-60,0),i)),
    '開始5秒で急変':jump(h.slice(0,5)),'終点が開始より20以上高い':r.y-r.x.hr0>=20,
    '終点が開始より20以上低い':r.y-r.x.hr0<=-20,'開始心拍100未満':r.x.hr0<100,
    '開始心拍160以上':r.x.hr0>=160,'終盤30秒の半分以上が停止':mean(v.slice(-30).map(x=>+(x<.5)))>=.5,
    '前半と後半で平均速度差1m/s以上':Math.abs(mean(v.slice(0,145))-mean(v.slice(145)))>=1,
    '記録開始から60分以降':i>=3600,'過去の回復速度が欠測':r.hist.last15.recover==null}
}
function make(s,i,scale){
  const r=extract(s,i,scale)
  if(!r)return null
  r.hist={last15:history(s,i,scale).last15}
  return r
}
function data(scale=1,extra=()=>{},diagnostic=false){
  const d=[]
  for(const id of ids){
    const s=read(id)
    for(let i=0;i+300<=s.N;i+=30){
      const r=make(s,i,scale)
      if(!r)continue
      extra(s,i,r,scale)
      if(diagnostic&&r.fixed)r.flags=diagnose(s,i,r)
      d.push(r)
    }
  }
  return d
}
function run(){
  test()
  const d=data(1,undefined,true),a=[]
  for(const id of ids){
    const m=train(d.filter(r=>r.id!==id),'last15')
    for(const r of d.filter(r=>r.fixed&&r.id===id)){
      const err=estimate(m,r)-r.y
      a.push({id,err,abs:Math.abs(err),flags:r.flags})
    }
  }
  assert.equal(a.length,64);assert.equal(mean(a.map(r=>r.abs)).toFixed(3),'12.648')
  const out=['# 5分モデルの誤差診断','','m/s仮定・過去15分履歴・1記録抜き。大誤差は絶対誤差20 bpm以上と仮定。急変は隣り合う有効な1秒平均が15 bpm以上異なる場合。分類は重複する。正の偏りは過大推定。','',
    '| 条件 | 件数 | 大誤差数 | MAE | 条件外MAE | 偏り | 総絶対誤差の割合% |','|---|---:|---:|---:|---:|---:|---:|']
  function row(label,fn){
    const x=a.filter(fn),y=a.filter(r=>!fn(r))
    const m=z=>mean(z.map(r=>r.abs))
    if(x.length)out.push('|'+[label,x.length,x.filter(r=>r.abs>=20).length,m(x).toFixed(2),y.length?m(y).toFixed(2):'—',mean(x.map(r=>r.err)).toFixed(2),(100*m(x)*x.length/(m(a)*a.length)).toFixed(1)].join('|')+'|')
  }
  row('全体',()=>true);row('大誤差',r=>r.abs>=20);row('絶対誤差30以上',r=>r.abs>=30)
  for(const k of Object.keys(a[0].flags))row(k,r=>r.flags[k])
  for(const [j,id] of ids.entries())row('記録'+(j+1),r=>r.id===id)
  fs.writeFileSync(path.join(__dirname,'errors.md'),out.join('\n'))
}
module.exports={data,make,valid,mean,med,jump,diagnose}
if(require.main===module)try{run()}catch(e){console.error(e.name);process.exitCode=1}
