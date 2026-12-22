# サッカーの運動データから5分区間の終点心拍を推定

可変回復モデルと、1記録ずつ学習から外す評価コード。研究内の5記録・64区間では、速度をm/sと仮定し「負荷と履歴に運動要約・経過時間を加えた共通木」で **MAE 12.441 bpm** を記録しました。使用するデータと速度単位で結果は変わります。研究データは配布対象外です。

## 実行方法

Node.js 22以降を使用します。各記録に評価可能な5分区間を含むCSVを、リポジトリ外の専用フォルダーに3件以上置きます。必要な列は Excel Timestamp、Speed、Heart Rate、Accel X、Accel Y、Accel Z、Latitude、Longitude です。時刻はExcelシリアル値の重複のない昇順です。

```powershell
$env:SOCCER_HR_DATA_DIR = 'C:/path/to/csv-folder'
node analysis/x345/adaptive.cjs
```

出力先は analysis/x345/ です。adaptive-results.md に集計結果を、adaptive-ms.json と adaptive-kmh.json に学習済みモデルを保存します。

合成データの内部チェックは `node -e "require('./analysis/x345/adaptive.cjs').verify()"` で実行できます。

## HP第3版候補

5分ごとのHP消耗に、試合開始からの累積運動負荷65%、15分半減の短期運動負荷10%、現在の5分の運動強度25%を使います。過去の負荷は対象区間の開始まで、現在の負荷は対象区間の終了時に確定します。回復と心拍乖離の補正は第2版の式を使います。

研究内の5記録・64区間では、速度をm/sと仮定したとき、心拍の上振れ量を推定するMAEは第2版の7.634 bpmから6.865 bpmになりました。比重の選択と比較に同じ5記録を使った探索結果です。本人が感じるつらさとの一致は今後の検証項目です。

### バックエンドで使う

```js
const {initialState, update} = require('./analysis/x345/hp-v3.cjs')

// 合成入力の例。実運用では学習側の5分平均の90パーセンタイルを使う。
const reference = {speed: 3, shake: 2}
let state = initialState()

const block = {
  start: 0,
  speed: 2,
  shake: 1,
  distance: 1.5,
  stopShare: 0.1,
  startHR: 130,
  endHR: 155,
  expected: 148,
  beforeHR: null,
  forecast: null
}

const result = update(state, block, reference)
state = result.state
console.log(state.hp)
```

記録ごとに初期化し、`start` は記録開始からの秒数を0、300、600の順で渡します。`speed` は平均速度（m/s）、`shake` は3軸加速度変化量の平均です。`distance` はGPSの平均移動速度（m/s）、`stopShare` は0.5 m/s未満の割合です。`startHR` と `endHR` は区間の両端の心拍（bpm）、`expected` は心拍推定モデルから得た区間終了時の推定心拍です。任意の `beforeHR` と `forecast` には予測起点の心拍と5分先の予測値を渡せます。取得できない値は `null` を渡します。
