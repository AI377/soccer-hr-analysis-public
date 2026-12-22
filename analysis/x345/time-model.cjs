// node analysis/x345/time-model.cjs
const fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict')
const {fit,predict,read,ids}=require('./select-model.cjs')
const mean=a=>a.reduce((s,x)=>s+x,0)/a.length
const files=d=>[...new Set(d.map(r=>r.file))]
const delays=[5,10,20,30], names=['x1','x2','x3','x5']
const keys=tag=>['hr0',...names.map(x=>x+'_'+tag)]
const fmt=n=>n.toFixed(3)
// 速度はm/s。連続した加速・減速を切り出し、各秒に同じΔvを割り当てる。
function motion(v,pl){
  const n=v.length, a=new Float64Array(n),b=new Float64Array(n)
  const sm=v.map((_,i)=>mean(v.slice(Math.max(0,i-2),i+1)))
  const sign=sm.map((x,i)=>{const d=i?x-sm[i-1]:0;return d>=.5?1:d<=-.5?-1:0})
  for(let i=1;i<n;){
    const k=sign[i];let j=i+1
    while(j<n&&sign[j]===k)j++
    if(k)(k>0?a:b).fill(Math.abs(sm[j-1]-sm[i-1]),i,j)
    i=j
  }
  return [a,b,pl,v.map(x=>Number(x<.5))]
}
function weighted(x,lag){
  let total=0
  for(let i=0;i<x.length-lag;i++) total+=x[i]*Math.exp(-(x.length-1-i-lag)/30)
  return total
}
function rows(s,min,scale){
  const W=min*60,out=[]
  for(let i=0;i+W<=s.N;i+=W){
    const end=i+W-5,first=s.hr.slice(i,i+5),last=s.hr.slice(end,end+5)
    const v=s.speed.slice(i,end).map(x=>x/scale)
    if(!first.every(Number.isFinite)||!last.every(Number.isFinite)||!v.every(Number.isFinite))continue
    const hr0=mean(first),hr1=mean(last),r={file:s.name,offset:i,hr0,hr1,dhr:hr1-hr0}
    motion(v,s.pl.slice(i,end)).forEach((x,j)=>{
      r[names[j]+'_sum']=x.reduce((a,b)=>a+b,0)
      for(const lag of [0,...delays])r[names[j]+'_'+lag]=weighted(x,lag)
    })
    out.push(r)
  }
  return out
}
function score(d,choose){
  const folds=files(d).map(id=>{
    const tr=d.filter(r=>r.file!==id),te=d.filter(r=>r.file===id)
    const k=choose(tr),m=fit(tr,k)
    const errors=te.map(r=>Math.abs(r.hr1-predict(m,r)))
    return {mae:mean(errors),errors,k}
  })
  const all=folds.flatMap(f=>f.errors)
  return {folds,macro:mean(folds.map(f=>f.mae)),pooled:mean(all),rmse:Math.sqrt(mean(all.map(x=>x*x)))}
}
function chooseLag(d,features=keys){
  return delays.map(lag=>({lag,err:score(d,()=>features(lag)).macro})).sort((a,b)=>a.err-b.err)[0].lag
}
function run(){
  const sets=[]
  for(const scale of [1,3.6])for(const min of [5,10])sets.push({scale,min,d:[]})
  for(const id of ids){
    const s=read(id)
    for(const t of sets)t.d.push(...rows(s,t.min,t.scale))
  }
  const models=[],report=['# 終点心拍の推定と記録別の交差検証','',
    '単位は未確定。速度の仮定ごとに比較する。x3はCSVの元の加速度単位を使い、全記録を一律に換算しても標準化後の予測は同じ。係数の適用には学習時と同じ単位が必要。','',
    '終点は末尾5秒平均。入力は冒頭5秒の心拍平均と、末尾5秒に入る直前までの運動のみ。全長がそろい、両端各5秒の心拍、入力各秒の速度がある区間を使用。x3の欠測は既存処理で変化量に加算されない。','',
    '速度の直近3秒平均の差が±0.5 m/s²以上の加速・減速を方向別にまとめる。各回の速度変化の絶対値を継続各秒に配分し、合計がΣ(時間×速度変化量)になるようにした。区間をまたぐ動作は区切る。x3は3軸加速度差の大きさの累積、x5は0.5 m/s未満の秒数。','',
    '順番ありでは、末尾5秒の直前の秒を経過0秒として、各秒の値に exp(−経過秒/30) を掛けて加算する。遅れL秒の式は直近L秒を除き、それ以前を exp(−(経過秒−L)/30) で重み付けする。30秒は仮定。Lは5・10・20・30秒から訓練記録内のファイル均等MAEで選ぶ。生理的な反応時間の推定値ではない。','',
    '標準化付きリッジ回帰 λ=1。1ファイルずつ評価用に除外。遅れ選択も残りの中で1ファイルずつ外して実施。MAEは絶対誤差の平均。RMSEは大きな誤差を強く反映。単位はbpm。改善日数は開始心拍のみよりMAEが小さい記録数。']
  for(const {min,scale,d} of sets){
    assert.equal(files(d).length,5)
    const unit=scale===1?'m/s':'km/h',lag=chooseLag(d),m=fit(d,keys(lag))
    const fixed=k=>score(d,()=>k)
    const ref=fixed(['hr0']),sum=fixed(keys('sum')),order=fixed(keys(0)),time=score(d,tr=>keys(chooseLag(tr)))
    models.push({unit,min,lag,decaySeconds:30,deltaHR:m})
    report.push('','## '+unit+' 仮定・'+min+'分（'+d.length+'区間）','',
      '| モデル | 区間均等MAE | ファイル均等MAE | 区間RMSE | 改善日数 |','|---|---:|---:|---:|---:|')
    for(const [label,q] of [['開始心拍のみ',ref],['4変数の合計',sum],['順番あり・遅れなし',order],['順番＋遅れ',time]])
      report.push('| '+label+' | '+[q.pooled,q.macro,q.rmse].map(fmt).join(' | ')+' | '+(q===ref?'—':q.folds.filter((f,i)=>f.mae<ref.folds[i].mae).length)+' |')
    report.push('', '検証ごとの遅れ（秒） '+time.folds.map(f=>f.k[1].split('_')[1]).join(' / '),
      '', '全記録で再学習した式（L='+lag+'秒、Xは上記の重み付き合計）','',
      '終点心拍 = '+m.intercept.toPrecision(7)+' + '+(1+m.coef.hr0).toPrecision(7)+' × 開始心拍'+names.map(x=>' + ('+m.coef[x+'_'+lag].toPrecision(7)+') × '+x.toUpperCase()).join(''))
  }
  fs.writeFileSync(path.join(__dirname,'time-models.json'),JSON.stringify(models,null,2))
  fs.writeFileSync(path.join(__dirname,'time-evaluation.md'),report.join('\n')+'\n')
}
function test(){
  const v=[0,0,0,3,6,9,9,9,6,3,0,0,0]
  const [a,b,,stop]=motion(v,v)
  assert.equal(a.reduce((x,y)=>x+y),45);assert.equal(b.reduce((x,y)=>x+y),45)
  assert.equal(stop.reduce((x,y)=>x+y),6)
  assert.ok(weighted([0,1],0)>weighted([1,0],0))
  assert.equal(weighted([0,1],1),0)
  const s={N:300,hr:Array(300).fill(100),speed:Array(300).fill(1),pl:Array(300).fill(2)}
  const before=rows(s,5,1)[0]
  s.speed.fill(20,295);s.pl.fill(999,295);s.hr.fill(130,295)
  assert.deepEqual(rows(s,5,1)[0],{...before,hr1:130,dhr:30})
  s.hr[295]=NaN;assert.equal(rows(s,5,1).length,0)
}
module.exports={rows,score,chooseLag,test,motion,weighted}
if(require.main===module){
  test()
  if(process.argv.includes('--local')){try{run()}catch(e){console.error('集計失敗',e.name);process.exitCode=1}}
}
