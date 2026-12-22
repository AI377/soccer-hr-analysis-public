// node analysis/x345/select-model.cjs
// 指定5記録の区間終了時心拍推定。個別の観測値は出力しない。
const fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict')
const {Collector,windows,splitCsv}=require('./core.cjs')
const dataDir = process.env.SOCCER_HR_DATA_DIR
const filesOnDisk = dataDir ? fs.readdirSync(dataDir, { withFileTypes: true })
  .filter(entry => entry.isFile() && /\.csv$/i.test(entry.name))
  .map(entry => entry.name).sort() : []
const ids = filesOnDisk.map((_, index) => 'record-' + (index + 1))
const mean=a=>a.reduce((s,x)=>s+x,0)/a.length
const files=d=>[...new Set(d.map(r=>r.file))]
const fmt=x=>x.toFixed(3)
function read(id,withGPS=false){
  const lines=fs.readFileSync(path.join(dataDir, filesOnDisk[ids.indexOf(id)]),'utf8').split(/\r?\n/)
  const h=splitCsv(lines.shift()).map(x=>x.trim())
  const ix=['Excel Timestamp','Speed','Heart Rate','Accel X','Accel Y','Accel Z'].map(x=>h.indexOf(x))
  if(withGPS)ix.push(h.indexOf('Latitude'),h.indexOf('Longitude'))
  assert(!ix.includes(-1))
  // 単位換算前の数値を保持。しきい値の方を各仮定の元単位へ換算する。
  const c=new Collector({time:0,speed:1,hr:2,ax:3,ay:4,az:5,unit:'ms',accUnit:'g'})
  const gps=[]
  for(const line of lines)if(line.trim()){
    const row=splitCsv(line),values=ix.map(i=>row[i])
    c.add(values)
    if(withGPS&&c.lastT!==null){
      const t=Math.floor(c.lastT-c.t0),lat=parseFloat(values[6]),lon=parseFloat(values[7])
      if(Math.abs(lat)<=90&&Math.abs(lon)<=180&&(lat||lon)){
        const b=gps[t]??={lat:0,lon:0,n:0}
        b.lat+=lat;b.lon+=lon;b.n++
      }
    }
  }
  const series=c.finish(id)
  if(withGPS)series.gps=gps.map(b=>[b.lat/b.n,b.lon/b.n])
  return series
}
function make(s,min){
  const w=windows(s,min,4,.9), alt=windows(s,min,4*9.80665,.9)
  const out=[]
  for(let i=0;i<w.length;i++){
    const r=w[i], start=i*min*60, end=start+r.sec
    if(!Number.isFinite(r.dhr)||r.sec!==min*60)continue
    const speed=s.speed.slice(start,end)
    if(!speed.every(Number.isFinite))continue
    r.x4ms=alt[i].x4
    r.x5km=speed.filter(v=>v<1.8).length
    r.v30=mean(speed.slice(-30))
    r.p30=s.pl.slice(end-30,end).reduce((a,b)=>a+b,0)
    out.push(r)
  }
  return out
}
// 標準化は訓練側のみ。切片は罰しない。平均二乗誤差 + λΣβ²、λ=1。
function fit(d,keys){
  const n=d.length, y=mean(d.map(r=>r.dhr))
  const mu=keys.map(k=>mean(d.map(r=>r[k])))
  const sd=keys.map((k,j)=>Math.sqrt(mean(d.map(r=>(r[k]-mu[j])**2)))||1)
  const z=d.map(r=>keys.map((k,j)=>(r[k]-mu[j])/sd[j]))
  const b=keys.map(()=>0), err=d.map(r=>r.dhr-y)
  for(let it=0;it<200;it++){
    let max=0
    for(let j=0;j<b.length;j++){
      let num=-n*b[j],den=n
      for(let i=0;i<n;i++){num+=z[i][j]*err[i];den+=z[i][j]**2}
      const step=num/den
      b[j]+=step;max=Math.max(max,Math.abs(step))
      for(let i=0;i<n;i++)err[i]-=step*z[i][j]
    }
    if(max<1e-10)break
    if(it===199)throw Error('回帰が未収束')
  }
  const coef=Object.fromEntries(keys.map((k,j)=>[k,b[j]/sd[j]]))
  const intercept=y-keys.reduce((v,k,j)=>v+coef[k]*mu[j],0)
  return {keys,intercept,coef}
}
function predict(model,r){
  return r.hr0+model.intercept+model.keys.reduce((v,k)=>v+model.coef[k]*r[k],0)
}
function cv(d,choose){
  const folds=files(d).map(file=>{
    const train=d.filter(r=>r.file!==file),test=d.filter(r=>r.file===file)
    const keys=choose(train), m=fit(train,keys)
    const errors=test.map(r=>Math.abs(r.hr1-predict(m,r)))
    return {mae:mean(errors),errors,keys}
  })
  return {pooled:mean(folds.flatMap(f=>f.errors)),macro:mean(folds.map(f=>f.mae)),folds}
}
const base=['hr0']
const candidates=[base,...['x3','x4','x5','p30','v30'].map(k=>['hr0',k]),
  ['hr0','x3','x5'],['hr0','x3','x4','x5'],['hr0','p30','v30']]
// 同じ生データで単位が未確定のため、単位換算の影響を受けない候補で選択。
const eligible=candidates.filter(keys=>!keys.includes('x4')&&!keys.includes('x5'))
function select(d){
  const scores=eligible.map(keys=>({keys,...cv(d,()=>keys)}))
  const best=Math.min(...scores.map(s=>s.macro))
  return scores.filter(s=>s.macro<=best+0.5).sort((a,b)=>a.keys.length-b.keys.length||a.macro-b.macro)[0].keys
}
function main(){
  const sets={5:[],10:[]}
  for(const id of ids){const s=read(id);for(const min of [5,10])sets[min].push(...make(s,min))}
  const report=['# 区間の終点心拍を推定するモデル','',
    '開始心拍 hr0 は冒頭5秒の平均。x3 は元単位の3軸加速度の変化の大きさの合計、p30 はその最後30秒分。v30 は最後30秒の速度平均。x4 は4g通過イベント、x5 は停止秒数。運動の記録がそろってから終点心拍を推定する。','',
    '完全な5分・10分区間で、両端各5秒の心拍と全秒の速度がある場合のみ採用。既存の集計処理を使用。加速度の欠測があると合計が小さくなる可能性がある。','',
    '単位未確認のため、最終選択は同じ機器・同じ単位で一律に換算しても結果が変わらない候補に限定。x4・x5 は4条件で別途比較する。各訓練集合で標準化した切片付きリッジ回帰（λ=1）。各ファイルを順に除外し、残りの中でさらに1ファイルずつ除外して変数を選ぶ。ファイル均等MAEが最良から0.5 bpm以内なら変数が少ない方を優先する暫定ルール。','',
    'MAE（bpm）は小さいほどよい。区間均等は全区間の平均、ファイル均等はファイル別平均の平均。改善日数は開始心拍だけより誤差が小さいファイルの数。']
  const models={}
  for(const min of [5,10]){
    const d=sets[min]
    if(files(d).length<3)throw Error('評価可能な記録不足')
    const ref=cv(d,()=>base),nested=cv(d,select),keys=select(d),m=fit(d,keys)
    models[min]=m
    report.push('','## '+min+'分（'+d.length+'区間、'+files(d).length+'記録）','',
      '全記録で選んだ式。係数は元CSVと同じ単位で使う。','',
      '終点心拍 = '+m.intercept.toPrecision(8)+keys.map(k=>' + ('+(m.coef[k]+Number(k==='hr0')).toPrecision(8)+') × '+k).join(''),'',
      '外側の検証で選ばれた変数（ファイル順） '+nested.folds.map(f=>f.keys.join('+')).join(' / '),'',
      '| 式 | 区間均等 | ファイル均等 | 改善日数 |','|---|---:|---:|---:|')
    function show(label,q){
      report.push('| '+label+' | '+fmt(q.pooled)+' | '+fmt(q.macro)+' | '+q.folds.filter((f,i)=>f.mae<ref.folds[i].mae-1e-8).length+' |')
    }
    show('変数選択を含む検証',nested)
    for(const ks of eligible)show(ks.join('+'),cv(d,()=>ks))
    for(const speed of ['m/s','km/h'])for(const acc of ['g','m/s²']){
      const data=d.map(r=>({...r,x4:acc==='g'?r.x4:r.x4ms,x5:speed==='m/s'?r.x5:r.x5km}))
      for(const ks of candidates.filter(a=>!eligible.includes(a)))show(ks.join('+')+' ('+speed+', '+acc+')',cv(data,()=>ks))
    }
  }
  fs.writeFileSync(path.join(__dirname,'selected-models.json'),JSON.stringify(models,null,2))
  fs.writeFileSync(path.join(__dirname,'model-evaluation.md'),report.join('\n'))
}
module.exports={predict,fit,select,read,ids}
if(require.main===module){
  try{main()}catch{console.error('集計できませんでした。入力と区間数を確認してください。');process.exitCode=1}
}
