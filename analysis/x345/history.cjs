// node analysis/x345/history.cjs
const {ids,read}=require('./select-model.cjs')
const {extract,infer,buildPair,resetTrees,test}=require('./motion-only.cjs')
const fs=require('fs'),path=require('path'),assert=require('assert/strict')
const spans={base:0,all:Infinity,last5:300,last10:600,last15:900,exp:Infinity}
const labels={base:'履歴なし',all:'記録開始から',last5:'直近5分',last10:'直近10分',last15:'直近15分',exp:'指数減衰（半減期5分）'}
const avg=a=>a.reduce((s,x)=>s+x,0)/a.length
const valid=a=>a.length&&a.every(Number.isFinite)
function history(s,end,scale){
  const events=[]
  let prev=null
  for(let t=0;t+5<=end;t+=5){
    const h=s.hr.slice(t,t+5),now=valid(h)?avg(h):null
    if(now!==null&&prev!==null)events.push({start:t-5,end:t+5,rate:100*(now-prev)/prev})
    prev=now
  }
  for(let i=5;i+10<=end;i++){
    if(!(s.speed[i]/scale<.5&&s.speed[i-1]/scale>=.5))continue
    const v=s.speed.slice(i,i+10),before=s.hr.slice(i-5,i),after=s.hr.slice(i+5,i+10)
    if(valid(before)&&valid(after)&&v.every(x=>x/scale<.5))
      events.push({start:i-5,end:i+10,drop:(avg(before)-avg(after))/10})
  }
  const result={base:{}}
  for(const [tag,len] of Object.entries(spans)){
    if(!len)continue
    let up=0,down=0,n=0,rec=0,w=0
    for(const e of events){
      if(e.start<end-len)continue
      const weight=tag==='exp'?2**((e.end-end)/300):1
      if(e.rate!==undefined){
        up+=weight*Math.max(e.rate,0);down+=weight*Math.max(-e.rate,0);n++
      }else{rec+=weight*e.drop;w+=weight}
    }
    result[tag]={up:n?up:null,down:n?down:null,recover:w?rec/w:null}
  }
  return result
}
function train(d,tag){
  const fill={}
  for(const k of Object.keys(d[0].hist[tag])){
    const v=d.map(r=>r.hist[tag][k]).filter(Number.isFinite).sort((a,b)=>a-b)
    fill[k]=v.length?(v[Math.floor(v.length/2)]+v[Math.floor((v.length-1)/2)])/2:0
  }
  const m={tag,fill}
  resetTrees()
  m.pair=buildPair(d.map(r=>({...r,x:inputs(m,r)})))
  return m
}
function inputs(m,r){
  const x={...r.x}
  for(const k of Object.keys(m.fill))x[k]=r.hist[m.tag][k]??m.fill[k]
  return x
}
function estimate(m,r){return infer(m.pair,inputs(m,r))}
function evaluate(data,tags){
  const memo=new Map()
  function fold(trainIds,id,tag){
    const key=trainIds.join(',')+tag
    if(!memo.has(key)){
      const m=train(data.filter(r=>trainIds.includes(r.id)),tag)
      const errs={}
      for(const r of data)if(r.fixed&&!trainIds.includes(r.id))
        (errs[r.id]??=[]).push(Math.abs(estimate(m,r)-r.y))
      memo.set(key,errs)
    }
    return memo.get(key)[id]
  }
  const stats={}
  function summarize(a){
    const e=a.flat()
    assert.equal(e.length,64);assert(e.every(Number.isFinite))
    return [avg(e),avg(a.map(avg)),Math.sqrt(avg(e.map(x=>x*x))),100*avg(e.map(x=>+(x<=10)))]
  }
  const except=(a,id)=>a.filter(i=>i!==id)
  for(const tag of tags)stats[tag]=summarize(ids.map(id=>fold(except(ids,id),id,tag)))
  const chosen=[]
  stats.nested=summarize(ids.map(id=>{
    const tr=except(ids,id)
    const scores=tags.filter(tag=>tag!=='base').map(tag=>({tag,score:avg(tr.flatMap(k=>fold(except(tr,k),k,tag)))}))
    const best=scores.sort((a,b)=>a.score-b.score)[0].tag
    chosen.push(best)
    return fold(tr,id,best)
  }))
  return {stats,chosen}
}
function verify(){
  test()
  const s={hr:Array(330).fill(100),speed:Array(330).fill(1),pl:Array(330).fill(0)}
  s.hr.fill(110,5,10);s.speed.fill(0,10,20)
  const h=history(s,30,1)
  assert.equal(h.all.up,10);assert.equal(h.all.recover,1)
  assert(Math.abs(h.all.down-100/11)<1e-8)
  assert.equal(history(s,0,1).all.up,null)
  s.hr.fill(210,30);assert.deepEqual(history(s,30,1),h)
  s.hr.fill(NaN,5,10);assert.equal(history(s,30,1).all.up,0)
  assert.equal(history(s,330,1).last5.up,0)
}
function run(){
  verify()
  const sets=[[],[]],tags=Object.keys(spans)
  for(const id of ids){
    const s=read(id)
    for(let i=0;i+300<=s.N;i+=30)for(const [j,scale] of [1,3.6].entries()){
      const r=extract(s,i,scale)
      if(r)sets[j].push({...r,hist:history(s,i,scale)})
    }
  }
  const out=['# 過去の心拍履歴と5分区間の終点心拍','',
    '冒頭5秒平均と終点測定前までの295秒の運動に、区間開始より前の同一ファイルの心拍履歴だけを追加。最後5秒平均は正解のみに使用。入力には終点直前の心拍を含めない。','',
    '連続する欠測なしの5秒平均間の変化率（差÷前値×100）を、上昇分と下降分の絶対値に分けて累積。回復速度は移動から0.5 m/s未満へ移り10秒続いた場面で、停止直前5秒と停止後5～10秒の平均心拍の差を10秒で割った平均値（bpm/秒、低下が正）。各範囲内で完結する測定のみ。指数減衰は観測終了時からの経過時間で重み付け。短い履歴は利用可能分を使用し、観測がなければ訓練内中央値、訓練側にもなければ0を使う。','',
    '決定木で終点と変化量を別々に推定して平均。訓練区間のみ30秒ずつずらして拡張。5記録・2選手の共通64区間を1記録抜きで評価。範囲選択込みでは残り4記録内でも1記録ずつ除外して区間MAE最小の履歴範囲を選択。誤差単位はbpm。利用数は補完前の区間数。']
  for(const [j,d] of sets.entries()){
    const {stats,chosen}=evaluate(d,tags)
    assert.equal(stats.base[0].toFixed(3),j?'13.690':'12.989')
    const models={}
    out.push('','## 速度 '+(j?'km/h':'m/s')+' 仮定','','| 履歴 | 区間MAE | 記録均等MAE | RMSE | 誤差10以内 % | 上下率利用数 | 回復利用数 |','|---|---:|---:|---:|---:|---:|---:|')
    for(const [tag,q] of Object.entries(stats)){
      const count=k=>d.filter(r=>r.fixed&&Number.isFinite(r.hist[tag]?.[k])).length
      out.push('| '+(labels[tag]||'範囲選択込み')+' | '+q.map(x=>x.toFixed(3)).join(' | ')+' | '+(spans[tag]?count('up')+' | '+count('recover'):'— | —')+' |')
      if(spans[tag])models[tag]=train(d,tag)
    }
    out.push('','検証ごとの選択順　'+chosen.map(k=>labels[k]).join('、'))
    fs.writeFileSync(path.join(__dirname,'history-'+(j?'kmh':'ms')+'.json'),JSON.stringify(models))
  }
  fs.writeFileSync(path.join(__dirname,'history-results.md'),out.join('\n')+'\n')
}
module.exports={history,estimate,verify,train,evaluate,spans,labels}
if(require.main===module)try{run()}catch(e){console.error(e.name,e.stack.split('\n').find(l=>l.includes('history.cjs:')));process.exitCode=1}
