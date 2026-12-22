// node analysis/x345/motion-only.cjs   入力は開始5秒の平均と295秒の運動のみ
const {read,ids,fit,predict}=require('./select-model.cjs')
const {motion,weighted}=require('./time-model.cjs')
const fs=require('fs'),path=require('path'),assert=require('assert/strict')
const avg=a=>a.reduce((s,x)=>s+x,0)/a.length
const median=a=>{const b=a.slice().sort((x,y)=>x-y);return (b[Math.floor(b.length/2)]+b[Math.floor((b.length-1)/2)])/2}
function features(hr0,v,p){
  assert(v.length===295&&p.length===295)
  const row={hr0}
  const channels=motion(v,p)
  channels.forEach((x,i)=>row['m'+i]=weighted(x,0))
  let rest=0,run=0,turns=0
  for(let i=0;i<v.length;i++){
    if(v[i]<.5){rest++;run=0}else{run++;rest=0}
    if(i&&i>=175&&(v[i]<.5)!==(v[i-1]<.5))turns++
  }
  Object.assign(row,{rest:Math.log1p(rest),run:Math.log1p(run),turns})
  for(const n of [15,45,120,295]){
    const z=v.slice(-n),a=p.slice(-n)
    row['v'+n]=Math.log1p(avg(z))
    row['p'+n]=Math.log1p(avg(a))
    row['idle'+n]=avg(z.map(x=>+(x<.5)))
    row['active'+n]=avg(z.map(x=>+(x>=2)))
    row['load'+n]=avg(z.map(x=>Math.min(6,x)**2))
    row['diff'+n]=avg(z.map((x,i)=>i?Math.abs(x-z[i-1]):0))
  }
  row.change=row.v45-row.v295
  row.recovery=row.rest*row.v120
  row.startLoad=hr0*row.v45
  return row
}
function extract(s,i,scale){
  const start=s.hr.slice(i,i+5),last=s.hr.slice(i+295,i+300)
  const v=s.speed.slice(i,i+295).map(x=>x/scale)
  if(![start,last,v].every(a=>a.every(Number.isFinite)))return null
  const x=features(avg(start),v,s.pl.slice(i,i+295))
  return {id:s.name,x,y:avg(last),fixed:i%300===0}
}
const base=['hr0','m0','m1','m2','m3']
const small=['hr0','v45','v120','p45','p120','rest','run','turns','idle45','active120','change','recovery']
function regress(data,keys,direct){
  const m=fit(data.map(r=>({...r.x,dhr:r.y-(direct?0:r.x.hr0)})),keys)
  return {kind:'ridge',m,direct}
}
const cache=new Map()
function forest(data,keys,target='end'){
  const key=target+':'+[...new Set(data.map(r=>r.id))].join(',')
  if(cache.has(key))return cache.get(key)
  let seed=123
  const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296)
  function grow(a,depth){
    let best=null
    if(a.length>=12&&depth<8){
      for(let k=0;k<14;k++){
        const key=keys[Math.floor(random()*keys.length)]
        const threshold=a[Math.floor(random()*a.length)].x[key]
        const left=[],right=[]
        let l=0,r=0
        for(const z of a)if(z.x[key]<threshold){left.push(z);l+=z.y}else{right.push(z);r+=z.y}
        if(Math.min(left.length,right.length)<5)continue
        const gain=l*l/left.length+r*r/right.length
        if(!best||gain>best.gain)best={key,threshold,left,right,gain}
      }
    }
    if(!best)return median(a.map(z=>z.y))
    return [best.key,best.threshold,grow(best.left,depth+1),grow(best.right,depth+1)]
  }
  const model={kind:'trees',trees:Array.from({length:48},()=>grow(data,0))}
  cache.set(key,model)
  return model
}
function estimate(model,x){
  if(model.kind==='trees')return median(model.trees.map(node=>{
    while(Array.isArray(node))node=node[x[node[0]]<node[1]?2:3]
    return node
  }))
  return predict(model.m,x)-(model.direct?x.hr0:0)
}
const candidates={
  '開始心拍のみ':d=>regress(d.filter(r=>r.fixed),['hr0'],false),
  '従来の30秒減衰':d=>regress(d.filter(r=>r.fixed),base,false),
  '終点を直接推定':d=>regress(d.filter(r=>r.fixed),base,true),
  '運動と休憩の切替':d=>regress(d.filter(r=>r.fixed),small,true),
  '切替＋訓練区間拡張':d=>regress(d,small,true),
  '決定木の中央値':d=>forest(d,Object.keys(d[0].x)),
  '減衰の変化量と切替の終点を平均':d=>({kind:'pair',a:regress(d.filter(r=>r.fixed),base,false),b:regress(d,small,true)})
}
const tree=(d,target)=>forest(d,Object.keys(d[0].x),target)
const delta=d=>({kind:'delta',model:tree(d.map(r=>({...r,y:r.y-r.x.hr0})),'change')})
candidates['決定木で変化量']=delta
candidates['決定木で終点と変化量を平均']=d=>({kind:'pair',a:tree(d),b:delta(d)})
candidates['決定木と回帰の平均']=d=>({kind:'pair',a:tree(d),b:candidates['減衰の変化量と切替の終点を平均'](d)})
function infer(m,x){
  if(m.kind==='pair')return (infer(m.a,x)+infer(m.b,x))/2
  if(m.kind==='delta')return x.hr0+estimate(m.model,x)
  return estimate(m,x)
}
function evaluate(data,group,build){
  const errors=[],fileErrors=[]
  for(const g of group){
    const m=build(data.filter(r=>!g.includes(r.id)))
    for(const id of g){
      const e=data.filter(r=>r.fixed&&r.id===id).map(r=>Math.abs(infer(m,r.x)-r.y))
      fileErrors.push(avg(e));errors.push(...e)
    }
  }
  assert.equal(errors.length,64);assert(errors.every(Number.isFinite))
  return [avg(errors),avg(fileErrors),Math.sqrt(avg(errors.map(x=>x*x))),100*avg(errors.map(x=>+(x<=10)))]
}
function test(){
  const s={hr:Array(300).fill(110),speed:Array(300).fill(2),pl:Array(300).fill(1)}
  const initial=extract(s,0,1)
  s.hr.fill(NaN,5,295);s.hr.fill(170,295);s.speed.fill(999,295);s.pl.fill(999,295)
  const changed=extract(s,0,1)
  assert.deepEqual(initial.x,changed.x);assert.notEqual(initial.y,changed.y)
}
function main(){
  test()
  const sets=[[],[]]
  for(const id of ids){
    const s=read(id)
    for(let i=0;i+300<=s.N;i+=30)for(const [j,scale] of [1,3.6].entries()){
      const r=extract(s,i,scale);if(r)sets[j].push(r)
    }
  }
  const lines=['# 5分の終点心拍推定（直前心拍なし）','','評価は元の64区間。入力は冒頭5秒の平均心拍と0～295秒未満の動きだけ。最後5秒は正解のみに使用。開始時点で5分先を予報する用途とは異なる。','',
    '1ファイルを丸ごと評価用に除外。拡張版と決定木は学習記録だけで開始を30秒刻みにずらす。選手別検証では同じ選手の全記録をまとめて除外した。候補比較は探索的。誤差はbpm。']
  for(const [j,data] of sets.entries()){
    lines.push('', '## '+(j?'km/h':'m/s')+' 仮定','', '|候補|区間MAE|記録均等MAE|RMSE|誤差10以内 %|選手別検証MAE|','|---|---:|---:|---:|---:|---:|')
    const models={}
    cache.clear()
    for(const [name,build] of Object.entries(candidates)){
      const q=evaluate(data,ids.map(id=>[id]),build)
      if(!j&&name==='従来の30秒減衰')assert.equal(q[0].toFixed(3),'15.700')
      const alt=evaluate(data,[ids.slice(0,1),ids.slice(1)],build)
      lines.push('|'+name+'|'+[...q,alt[0]].map(x=>x.toFixed(3)).join('|')+'|')
      models[name]=build(data)
    }
    fs.writeFileSync(path.join(__dirname,'motion-only-'+(j?'kmh':'ms')+'.json'),JSON.stringify(models))
  }
  fs.writeFileSync(path.join(__dirname,'motion-only.md'),lines.join('\n')+'\n')
}
module.exports={infer,features,test,extract,buildPair:candidates['決定木で終点と変化量を平均'],resetTrees:()=>cache.clear()}
if(require.main===module)try{main()}catch(e){console.error('検証失敗',e.name);process.exitCode=1}
