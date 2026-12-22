// node analysis/x345/adaptive.cjs
const fs=require('fs'),path=require('path'),assert=require('assert/strict')
const {ids,read}=require('./select-model.cjs')
const {mean,make,diagnose,valid}=require('./errors.cjs')
const {train,estimate}=require('./history.cjs')
const {classify,dynamics,regression,apply,test}=require('./gps-recovery.cjs')
const med=a=>{const b=a.slice().sort((x,y)=>x-y);return (b[Math.floor(b.length/2)]+b[Math.floor((b.length-1)/2)])/2}
const configs=[[0,0],[.5,.5],[-.5,.5],[.5,-.5],[-.5,-.5]]
const tau=(a,b,I,C)=>55*Math.exp(a*I+b*C)
// 停止開始で直前30秒の強度と記録開始以来の累積を固定。
function loads(v){
  const S=[0],pre=[],cum=[]
  let t=0
  for(let i=0;i<v.length;i++){
    if(v[i]>=.5||!i||!(v[i-1]<.5))t=i
    const x=Number.isFinite(v[i])?Math.max(0,v[i]):0
    const change=Number.isFinite(v[i-1])?Math.abs(x-v[i-1]):0
    S.push(S[i]+x+change)
    const I=(S[t]-S[Math.max(0,t-30)])/Math.max(1,Math.min(30,t))
    pre.push(I/(I+2));cum.push(S[t]/(S[t]+5000))
  }
  return {pre,cum}
}
function desc(v,i){
  const a=v.slice(i-60,i)
  if(!valid(a))return null
  return [mean(a),mean(a.slice(-15)),mean(a.map(x=>+(x<.5))),mean(a.map((x,j)=>j?Math.abs(x-a[j-1]):0))]
}
function prepare(s,scale){
  const v=s.speed.map(x=>x/scale),mask=classify(s,scale).gps,{pre,cum}=loads(v),d=[],past=[]
  for(let i=0;i+300<=s.N;i+=30){
    if(i>=65){
      const y=s.hr.slice(i-5,i),x=desc(v,i-5)
      if(valid(y)&&x)past.push({i,x,y:mean(y)})
    }
    const r=make(s,i,scale)
    if(!r)continue
    const e=i+295,u=v.slice(i,e),p=s.pl.slice(i,e),g=mask.slice(i,e)
    r.rest=mean(g.slice(-30))>=.5
    r.recent=mean(g.slice(-90))
    r.I=pre[e-1];r.C=cum[e-1]
    for(const [k,[a,b]] of configs.entries()){
      const T=g.map((_,j)=>tau(a,b,pre[i+j],cum[i+j]))
      r['dyn'+k]=dynamics(u,p,r.x.hr0,g,T)
      r['decay'+k]=g.reduce((sum,x,j)=>sum*Math.exp(-1/45)+x/T[j],0)
    }
    const x=desc(v,e)
    const near=past.map(z=>({y:z.y,dist:Math.abs(x[0]-z.x[0])+Math.abs(x[1]-z.x[1])+2*Math.abs(x[2]-z.x[2])+Math.abs(x[3]-z.x[3])+(i-z.i)/3600})).sort((a,b)=>a.dist-b.dist).slice(0,5)
    r.sim=near.length>=3?med(near.map(z=>z.y)):null
    r.compact={hr0:r.x.hr0,elapsed:i,late:mean(u.slice(-60)),priorSpeed:mean(u.slice(-150,-60)),stopped:mean(u.slice(-60).map(x=>+(x<.5))),load:mean(p.slice(-60).map(x=>Number.isFinite(x)?x:0))}
    if(r.fixed)r.diag=diagnose({...s,speed:v},i,r)
    d.push(r)
  }
  return d
}
function select(tr){
  return [1,2,3,4].map(k=>{
    const err=[]
    for(const id of new Set(tr.map(r=>r.id))){
      const m=regression(tr.filter(r=>r.id!==id),'dyn'+k)
      for(const r of tr)if(r.id===id&&r.fixed&&r.recent)err.push(Math.abs(apply(m,r['dyn'+k])-r.y))
    }
    return {k,mae:err.length?mean(err):Infinity}
  }).sort((a,b)=>a.mae-b.mae)[0].k
}
function add(r,k){
  return {...r,hist:{...r.hist,adapt:{...r.hist.last15,exposure:r['decay'+k],pre:r.I,cumulative:r.C,prior:r.sim}}}
}
function build(tr){
  const k=select(tr)
  const m={k,coefficients:configs[k],original:train(tr,'last15'),constant:regression(tr,'dyn0'),dynamic:regression(tr,'dyn'+k)}
  for(const state of [true,false]){
    const group=tr.filter(r=>r.rest===state)
    const data=group.length>=12&&new Set(group.map(r=>r.id)).size>=2?group:tr
    m[state]=train(data,'last15')
    m['new'+state]=train(data.map(r=>add(r,k)),'adapt')
  }
  m.compact=train(tr.map(r=>({...add(r,k),x:r.compact})),'adapt')
  return m
}
function predict(m,r){
  const base=estimate(m.original,r),tree=estimate(m[r.rest],r)
  const fixed=apply(m.constant,r.dyn0),dynamic=apply(m.dynamic,r['dyn'+m.k])
  const adapt=estimate(m['new'+r.rest],add(r,m.k))
  const play=r.sim===null?tree:.75*tree+.25*r.sim
  const c={...add(r,m.k),x:r.compact}
  const direct=model=>({...model,pair:model.pair.a})
  return {base,tree,fixed,dynamic,adapt,compact:estimate(m.compact,c),direct:estimate(direct(m.compact),c),
    endpoint:estimate(direct(m['new'+r.rest]),add(r,m.k)),personal:r.rest?tree:play,
    hybrid:r.rest?.75*tree+.25*dynamic:play,split:r.rest?dynamic:play}
}
const labels={base:'過去15分の共通モデル',tree:'前回の状態別決定木',fixed:'固定時定数の毎秒更新',dynamic:'可変時定数の毎秒更新',adapt:'可変回復量・負荷・過去類似場面を加えた状態別決定木',personal:'プレー時だけ過去類似場面を25%混合',hybrid:'プレー時は類似場面、休憩時は可変更新を各25%混合',split:'プレー時は類似場面25%、休憩時は可変更新のみ'}
Object.assign(labels,{compact:'負荷と履歴に運動要約・経過時間を加えた共通木',direct:'同じ共通木で終点のみ直接推定',endpoint:'可変回復の状態別決定木で終点のみ直接推定'})
function verify(){
  test()
  assert(tau(.5,.5,.9,.8)>tau(.5,.5,.2,.1))
  const s={N:600,name:'test',speed:Array(600).fill(2),pl:Array(600).fill(1),gps:Array.from({length:600},()=>[35,135]),hr:Array(600).fill(120)}
  s.speed.fill(0,540)
  const check=()=>{const {diag,y,...rest}=prepare(s,1).at(-1);return rest}
  const r=check()
  assert(r.rest&&r.dyn0.init!==r.dyn1.init)
  s.hr.fill(NaN,305,595);s.hr.fill(170,595);s.speed.fill(9,595);s.gps.fill(null,595)
  assert.deepEqual(r,check())
}
function main(){
  verify()
  if (ids.length < 3) throw Error('Set SOCCER_HR_DATA_DIR to a folder with at least three CSV records.')
  const sets=[[],[]]
  for(const id of ids){
    const s=read(id,true)
    for(const [j,scale] of [1,3.6].entries())sets[j].push(...prepare(s,scale))
  }
  const lines=['# 可変回復モデルとプレー中の大誤差の検証','',
    '入力記録を1記録ずつ除外して検証。訓練だけ30秒ずらしで拡張。開始5秒平均、開始前の履歴、最後5秒を除く運動から推定する。GPSの休憩候補は20秒中15秒以上停止・現在停止・位置の広がり10m以内。終盤30秒中15秒以上が候補なら休憩扱い。実際のプレー状況は未確認。','',
    '毎秒の負荷指標は速度＋1秒の速度変化の絶対値。停止直前30秒の平均をU、記録開始から停止までの合計をSとし、I=U/(U+2)、C=S/(S+5000)。速度欠測時は速度を0として計算。運動時の時定数は35秒、休憩時はτ=55 exp(aI+bC)秒。a,bは±0.5の組み合わせから訓練記録内の記録抜き検証で直近90秒に休憩を含む区間のMAEが小さいものを選ぶ。定数は仮定。τが大きいと目標心拍への接近は遅くなる。','',
    '過去類似場面は同日・区間開始以前の運動60秒の平均速度、末尾15秒の速度、停止割合、速度変化と経過時間で近い5例の心拍中央値。3例未満なら混合しない。可変回復量は休憩時の1/τを45秒の指数減衰で累積した値。診断用の区間内心拍は学習入力に含めない。']
  for(const [j,d] of sets.entries()){
    const a=[],params=[]
    for(const id of ids){
      const m=build(d.filter(r=>r.id!==id));params.push(m.coefficients.join('/'))
      for(const r of d.filter(r=>r.fixed&&r.id===id)){
        const p=predict(m,r)
        a.push({r,err:Object.fromEntries(Object.entries(p).map(([k,v])=>[k,Math.abs(v-r.y)])),over:p.base>r.y,delta:p.base-r.x.hr0})
      }
    }
    const play=a.filter(x=>!x.r.rest),rest=a.filter(x=>x.r.rest),big=play.filter(x=>x.err.base>=20),normal=play.filter(x=>x.err.base<20)
    const mae=(z,k)=>mean(z.map(x=>x.err[k]))
    const m=build(d)
    fs.writeFileSync(path.join(__dirname,'adaptive-'+(j?'kmh':'ms')+'.json'),JSON.stringify(m))
    lines.push('','## '+(j?'km/h':'m/s')+' 仮定','','検証時のa/b　'+params.join('、')+'。全記録再学習時 '+m.coefficients.join('/'),'',
      '|方法|MAE|記録均等MAE|RMSE|10以内|20以上|プレーMAE|休憩MAE|旧プレー大誤差MAE|','|---|---:|---:|---:|---:|---:|---:|---:|---:|')
    for(const [k,label] of Object.entries(labels)){
      const e=a.map(x=>x.err[k]);assert(e.every(Number.isFinite))
      const q=[mean(e),mean(ids.map(id=>mae(a.filter(x=>x.r.id===id),k))),Math.sqrt(mean(e.map(v=>v*v))),e.filter(v=>v<=10).length,e.filter(v=>v>=20).length,mae(play,k),mae(rest,k),mae(big,k)]
      lines.push('|'+label+'|'+q.map((v,i)=>i===3||i===4?v:v.toFixed(3)).join('|')+'|')
    }
    lines.push('','診断対象は共通モデルの誤差20以上かつプレー扱い。過大推定 '+big.filter(x=>x.over).length+'件。条件は重複する。','',
      '|条件|大誤差 '+big.length+'件中|他の '+normal.length+'件中|','|---|---:|---:|')
    for(const key of Object.keys(big[0]?.r.diag ?? {}))lines.push('|'+key+'|'+[big,normal].map(z=>z.filter(x=>x.r.diag[key]).length).join('|')+'|')
    for(const sign of [-1,1]){
      const z=big.filter(x=>sign*(x.r.y-x.r.x.hr0)>=20)
      lines.push('',(sign<0?'大幅下降':'大幅上昇')+' '+z.length+'件中、方向が逆または横ばい '+z.filter(x=>sign*x.delta<=0).length+'件、同方向だが変化幅を過小評価 '+z.filter(x=>sign*x.delta>0&&sign*x.delta<sign*(x.r.y-x.r.x.hr0)).length+'件。')
    }
    lines.push('','大誤差群の記録数 '+new Set(big.map(x=>x.r.id)).size+'。共通モデルの全絶対誤差に占める割合 '+(100*big.reduce((s,x)=>s+x.err.base,0)/(a.length*mae(a,'base'))).toFixed(1)+'%。')
  }
  fs.writeFileSync(path.join(__dirname,'adaptive-results.md'),lines.join('\n')+'\n')
}
module.exports={prepare,predict,verify,select,add}
if(require.main===module)try{main()}catch(e){console.error(e.message);process.exitCode=1}
