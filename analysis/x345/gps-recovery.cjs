// node analysis/x345/gps-recovery.cjs
const fs=require('fs'),path=require('path'),assert=require('assert/strict')
const {ids,read,fit}=require('./select-model.cjs')
const {train,estimate}=require('./history.cjs')
const {make,mean}=require('./errors.cjs')
const {motion}=require('./time-model.cjs')
// 1秒平均位置の外接矩形の対角線。座標は保存しない。
function classify(s,scale){
  const stop=[],gps=[],missing=[]
  for(let i=0;i<s.N;i++){
    let n=0
    for(let k=i-19;k<=i;k++)if(s.speed[k]/scale<.5)n++
    const flag=i>=19&&n>=15&&s.speed[i]/scale<.5
    stop.push(+flag)
    const points=flag?s.gps.slice(i-19,i+1).filter(Boolean):[]
    const unknown=flag&&points.length<15
    missing.push(+unknown)
    if(!flag||unknown){gps.push(0);continue}
    const lat=points.map(p=>p[0]),lon=points.map(p=>p[1])
    const width=a=>Math.max(...a)-Math.min(...a)
    const dist=111195*Math.hypot(width(lat),width(lon)*Math.cos(mean(lat)*Math.PI/180))
    gps.push(+(dist<=10))
  }
  return {stop,gps,missing}
}
// H(t+1)=a H(t)+(1-a)(b+β·u(t))。定数項と各特徴の重みを逐次更新し、
// 線形性を使って終点の残差から状態別係数を推定する。
function dynamics(v,p,hr0,rest,tau=null){
  const [pos,neg]=motion(v,p)
  let init=hr0
  const z={v:0,up:0,down:0,pl:0,idle:0,offset:0,rv:0,rpl:0}
  for(let i=5;i<v.length;i++){
    const a=Math.exp(-1/(rest[i]?(tau?.[i]??55):35))
    init*=a
    const u=rest[i]?{offset:1,rv:v[i],rpl:p[i]}:{v:v[i],up:pos[i],down:neg[i],pl:p[i],idle:+(v[i]<.5)}
    for(const k in z)z[k]=a*z[k]+(1-a)*(u[k]||0)
  }
  return {z,init,weight:1-init/hr0}
}
function regression(tr,key){
  const keys=Object.keys(tr[0][key].z)
  return fit(tr.map(r=>{
    const {z,init,weight}=r[key]
    return {...Object.fromEntries(keys.map(k=>[k,z[k]/weight])),dhr:(r.y-init)/weight}
  }),keys)
}
function apply(m,d){return d.init+m.intercept*d.weight+m.keys.reduce((v,k)=>v+d.z[k]*m.coef[k],0)}
function build(tr){
  const base=train(tr,'last15')
  const m={base}
  for(const k of ['play','stop','gps'])m[k]=regression(tr,k)
  // 終盤の休憩有無で分ける2本の回帰木。学習例が乏しい場合は共通式に戻す。
  for(const k of ['stop','gps'])for(const state of [0,1]){
    const subset=tr.filter(r=>r[k].state===state)
    m[k+state]=subset.length>=12&&new Set(subset.map(r=>r.id)).size>=2?train(subset,'last15'):null
  }
  return m
}
function predictions(m,r){
  const y=estimate(m.base,r),out={base:y}
  for(const k of ['play','stop','gps']){
    out[k]=apply(m[k],r[k])
    if(k==='play')continue
    out[k+'Tree']=estimate(m[k+r[k].state]||m.base,r)
    out[k+'Mix']=(out[k]+y)/2
  }
  return out
}
function prepare(s,scale){
  const states=classify(s,scale),d=[]
  for(let i=0;i+300<=s.N;i+=30){
    const r=make(s,i,scale)
    if(!r)continue
    const v=s.speed.slice(i,i+295).map(x=>x/scale),p=s.pl.slice(i,i+295)
    for(const k of ['play','stop','gps']){
      const mask=k==='play'?Array(295).fill(0):states[k].slice(i,i+295)
      r[k]=dynamics(v,p,r.x.hr0,mask)
      r[k].state=+(mean(mask.slice(-30))>=.5)
      r[k].seconds=mask.reduce((a,b)=>a+b,0)
    }
    r.missing=states.missing.slice(i,i+295).reduce((a,b)=>a+b,0)
    d.push(r)
  }
  return d
}
function test(){
  const s={N:300,name:'test',speed:Array(300).fill(0),pl:Array(300).fill(1),hr:Array(300).fill(120),gps:Array.from({length:300},()=>[35,135])}
  const r=prepare(s,1)[0]
  assert.equal(r.gps.seconds,276)
  const params={intercept:150,keys:['offset'],coef:{offset:-40}}
  let h=120
  for(let i=5;i<295;i++){
    const a=Math.exp(-1/(i<19?35:55));h=h*a+(1-a)*(i<19?150:110)
  }
  assert(Math.abs(h-apply(params,r.gps))<1e-8)
  s.hr.fill(NaN,5,295);s.hr.fill(180,295);s.speed.fill(5,295);s.gps.fill(null,295)
  const next=prepare(s,1)[0]
  assert.deepEqual({...r,y:next.y},next)
  s.gps=s.gps.map((_,i)=>[35+i*.00002,135])
  assert.equal(prepare(s,1)[0].gps.seconds,0)
}
const labels={base:'従来の過去15分モデル',play:'運動式のみ',stop:'停止時間で切替',gps:'GPS＋停止時間で切替',stopTree:'終盤の停止で決定木を切替',gpsTree:'終盤のGPS＋停止で決定木を切替',stopMix:'停止切替と従来式の平均',gpsMix:'GPS切替と従来式の平均'}
function run(){
  test()
  const sets=[[],[]]
  for(const id of ids){
    const s=read(id,true)
    for(const [j,scale] of [1,3.6].entries())sets[j].push(...prepare(s,scale))
  }
  const out=['# GPSと停止時間を使った5分間の終点心拍推定','',
    '対象は2選手・5記録の共通64区間。別の1記録を評価用に確保し、残る4記録だけを30秒ずつずらして学習。開始5秒の平均心拍を初期値とし、295秒目までの運動を使う。最後5秒の平均心拍は正解にのみ使用。従来式と決定木には開始前15分の履歴も使用。','',
    '直近20秒で15秒以上が0.5 m/s未満かつ現在停止なら停止候補。うち有効な位置が15秒以上あり、緯度経度の広がりを換算した外接矩形の対角線が10m以内なら休憩候補。それ以外は運動式を適用。開始から20秒未満は休憩としない。位置欠測で判定できない場合も運動式を使用。実際の休憩ラベルは未確認。','',
    '毎秒 H次 = a×H現在 + (1−a)×目標心拍 として更新。運動中は a=exp(−1/35)、目標は速度、加速、減速、揺れ、停止フラグの線形式。休憩中は a=exp(−1/55)、目標は別の切片と速度・揺れの線形式。時定数と判定閾値は仮定。回復中も必ず低下するとは制約しない。下表の誤差はbpm。','',
    '別案の決定木は入力末尾30秒中15秒以上が候補なら休憩用の木を使用し、学習例12未満または2記録未満なら共通の木に戻す。平均は毎秒更新式と従来式の等重み。']
  for(const [j,d] of sets.entries()){
    const a=[]
    for(const id of ids){
      const m=build(d.filter(r=>r.id!==id))
      for(const r of d.filter(r=>r.id===id&&r.fixed)){
        const p=predictions(m,r)
        a.push({id,errors:Object.fromEntries(Object.entries(p).map(([k,y])=>[k,Math.abs(y-r.y)])),r})
      }
    }
    assert.equal(a.length,64)
    const sum=fn=>a.reduce((n,x)=>n+fn(x.r),0)
    assert.equal(mean(a.map(x=>x.errors.base)).toFixed(3),j?'13.441':'12.648')
    out.push('','## '+(j?'km/h':'m/s')+' 仮定','',
      '終盤の停止候補 '+sum(r=>r.stop.state)+'区間、GPS併用の休憩候補 '+sum(r=>r.gps.state)+'区間。停止候補の合計 '+sum(r=>r.stop.seconds)+'秒、GPS併用 '+sum(r=>r.gps.seconds)+'秒、位置不足 '+sum(r=>r.missing)+'秒。','',
      '| 方法 | MAE | 記録均等MAE | RMSE | 誤差10以内 | 誤差20以上 | 従来の大誤差区間MAE |','|---|---:|---:|---:|---:|---:|---:|')
    for(const [k,label] of Object.entries(labels)){
      const err=x=>x.errors[k],e=a.map(err)
      assert(e.every(Number.isFinite))
      out.push('|'+[label,...[mean(e),mean(ids.map(id=>mean(a.filter(x=>x.id===id).map(err)))),Math.sqrt(mean(e.map(x=>x*x)))].map(x=>x.toFixed(3)),e.filter(x=>x<=10).length,e.filter(x=>x>=20).length,mean(a.filter(x=>x.errors.base>=20).map(err)).toFixed(3)].join('|')+'|')
    }
    out.push('','| 終盤の推定状態 | 区間数 | 従来の大誤差数 | 従来MAE | GPS切替式MAE | GPS決定木MAE |','|---|---:|---:|---:|---:|---:|')
    for(const state of [0,1]){
      const z=a.filter(x=>x.r.gps.state===state)
      if(z.length)out.push('|'+[state?'休憩候補':'プレー扱い',z.length,z.filter(x=>x.errors.base>=20).length,...['base','gps','gpsTree'].map(k=>mean(z.map(x=>x.errors[k])).toFixed(3))].join('|')+'|')
    }
    const m=build(d)
    const q=m.gps.coef,f=x=>x.toFixed(5)
    out.push('','全記録で再学習したGPS切替式の目標心拍','',
      '運動時　'+f(m.gps.intercept)+' + ('+f(q.v)+')速度 + ('+f(q.up)+')加速 + ('+f(q.down)+')減速 + ('+f(q.pl)+')揺れ + ('+f(q.idle)+')停止','',
      '休憩時　'+f(m.gps.intercept+q.offset)+' + ('+f(q.rv)+')速度 + ('+f(q.rpl)+')揺れ')
    fs.writeFileSync(path.join(__dirname,'gps-recovery-'+(j?'kmh':'ms')+'.json'),JSON.stringify(m))
  }
  fs.writeFileSync(path.join(__dirname,'gps-recovery.md'),out.join('\n')+'\n')
}
module.exports={classify,prepare,predictions,test,dynamics,regression,apply}
if(require.main===module)try{run()}catch(e){console.error(e.name,e.stack.split('\n').find(l=>l.includes('gps-recovery.cjs:')));process.exitCode=1}
