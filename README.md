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
