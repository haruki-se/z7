#include <Wire.h>
#include <Adafruit_PWMServoDriver.h>
#include <math.h>
#include "z7_link.h"  // ブラウザ（Guitar Motion Lab）からの命令を受け取る

// ************************************************************
//  axle_ver2：車軸サーボ4個 ＋ タイヤサーボ4個（同期制御）
//
//  配列の並び順は、すべて次の順番です。
//    [0] 右後輪   [1] 右前輪   [2] 左前輪   [3] 左後輪
//
//  キー操作
//    w：対角ペアで前後（開始／停止）
//    b：4本同時に上下（開始／停止）
//    s：4本そろえて前傾・後傾（ゼログラビティ風。開始／停止）
//    z：s と同じ動きを車軸サーボだけで行う（タイヤは回さない。開始／停止）
//    t：タイヤ回転テスト（停止中のみ。1回転分まわす）
//    ↑：前進（もう一度押すと停止）   ※ f キーでも同じ
//    ↓：後退（もう一度押すと停止）   ※ r キーでも同じ
//
//  ※ 矢印キーは Arduino IDE のシリアルモニタからは送れません。
//     Tera Term などのターミナルソフト（115200bps）を使ってください。
//
//  ブラウザから動かす場合（ギターの演奏に合わせる）
//    ブラウザの「05 コマンドの動作」で「モード b」のように書くと、
//    そのコマンドでこのスケッチの b / w / s / z の動きが始まります（z7_link.h）。
//    初期値：激しい演奏→A→b、チョーキング→B→w、落ち着いた演奏→C→s、カッティング→D→z
//    割り当てはブラウザで変更できます（このスケッチの書き直しは不要）。
// ************************************************************

Adafruit_PWMServoDriver pwm = Adafruit_PWMServoDriver(0x40);

const int N = 4;  // 脚の数

// ========================================
// 接続チャンネル（PCA9685の端子番号）
// ========================================

const int axleCh[N] = {0, 1, 2, 3};  // 車軸サーボ FS90MG
const int tireCh[N] = {4, 5, 6, 7};  // タイヤサーボ SG90-HV（360°連続回転）

// ========================================
// 車軸サーボ：パルス幅（個体差の調整用）
// ★ 0°で行き過ぎる → usMin を大きく、180°で行き過ぎる → usMax を小さく
// ========================================

//              右後  右前  左前  左後
int usMin[N] = { 700,  600,  600,  600};  // 0° のパルス幅
int usMax[N] = {2300, 2300, 2300, 2300};  // 180° のパルス幅
const int US_MID = 1450;                   // 90° のパルス幅（全サーボ共通）

// ========================================
// 初期姿勢（起動時・停止時の角度）
// ========================================

//                    右後 右前 左前 左後
float initialAngle[N] = {120, 60,  60, 120};

// ========================================
// wキー：対角の脚をペアで前後に動かす
// ========================================

//                 右後 右前 左前 左後
int walkAngle[N]   = {30,  30,  30,  30};  // 初期角度から前後に振る角度
int forwardSign[N] = { 1,   1,  -1,  -1};  // 前に出す向き（1：角度を増やす／-1：減らす）

unsigned long intervalW = 350;  // 姿勢を切り替える間隔（ミリ秒）
unsigned long moveTimeW = 300;  // 1回の移動にかける時間（ミリ秒）

// ========================================
// bキー：4本同時に上下する
// ========================================

//                 右後 右前 左前 左後
int bounceAngle[N] = {-90, 90, -90,  90};  // 初期角度からの変化量

unsigned long intervalB = 300;
unsigned long moveTimeB = 250;

// ========================================
// sキー：ゼログラビティ風に、4本そろえて前・後ろへゆっくり傾ける
//   初期姿勢 → 前傾 → 停止 → 後傾 → 停止 → 前傾 … をくり返す
// ========================================

//                  右後 右前 左前 左後
int sLeanAngle[N]   = {70,  70,  70,  70};  // 初期角度から傾ける角度
int sForwardSign[N] = { 1,   1,  -1,  -1};  // 前に傾く向き（1：角度を増やす／-1：減らす）

float sLeanSpeed = 80.0;          // 傾く速さ（°/秒）。小さいほどゆっくり
unsigned long holdTimeS = 300;    // 傾いたあと止まっている時間（ミリ秒）

// 傾くときにタイヤを同期させるか
//   true ：タイヤを転がして、車体の位置を保つ
//   false：タイヤは回さない（足を地面に置いたまま、車体側が動く）
bool sTireSync = true;

// 停止キーで初期姿勢へ戻るときの移動時間（ミリ秒）
unsigned long resetTime = 400;

// ************************************************************
//  タイヤ同期制御の設定
// ************************************************************

// ---- 車体の寸法 ----
const float ARM_LENGTH_MM  = 45.0;  // 車軸の回転中心 → タイヤ中心
const float TIRE_RADIUS_MM = 20.0;  // タイヤ半径（直径40mm）

// アームが真下を向いているときの車軸サーボの角度
//                       右後 右前 左前 左後
float axleDownAngle[N] = {90,  90,  90,  90};

// ---- 計算に入れる成分（補正用）----
// groundGain：地面を転がる分（タイヤ中心の水平移動 ÷ 半径）
// armGain   ：タイヤモーター本体がアームと一緒に回る分
//             モーターがアームに固定されているなら 1.0、固定されていなければ 0.0
float groundGain = 1.0;
float armGain    = 1.0;

// ---- タイヤサーボごとの補正 ----
//                 右後 右前 左前 左後
int   tireSign[N] = {  1,   1,   1,   1};  // 回転方向が逆なら -1 にする
float tireGain[N] = {1.0, 1.0, 1.0, 1.0};  // 回転量が足りない → 大きく、多すぎる → 小さく

// 停止パルス（この値でタイヤがじわじわ回るなら、止まる値に合わせる）
int tireNeutralUs[N] = {1400, 1400, 1400, 1405};

// ---- SG90-HV の速度特性 ----
float tireMaxDps     = 600.0;  // 最高速度（°/秒）。仕様 0.1秒/60°（4.8V）＝600°/秒
int   TIRE_FULL_US   = 500;    // 停止パルスから何µsずらすと最高速になるか
int   tireDeadbandUs = 50;     // 少しずらしただけでは回らない場合の不感帯（µs）

// 停止中はタイヤへのパルスを止める（true 推奨：停止パルスのずれによるクリープを防ぐ）
const bool TIRE_OFF_WHEN_IDLE = true;

// ---- 速度の上限 ----
// タイヤが追いつけない速さで車軸を動かそうとしたら、移動時間を自動で延ばす
float TIRE_SPEED_MARGIN = 0.8;    // 最高速度の何割までを使うか（負荷で遅くなる分の余裕）
float axleMaxDps        = 500.0;  // 車軸サーボの上限速度（FS90MG 仕様 0.10秒/60°＝600°/秒）

// ---- 回転テスト（tキー）----
float         tireTestDps = 360.0;  // テスト速度（°/秒）
unsigned long tireTestMs  = 1000;   // テスト時間（ミリ秒）→ 360°/秒 × 1秒 ＝ ちょうど1回転

// ---- 前進・後退（↑↓キー）----
// 「前」の向きは w キーの forwardSign と同じ。tireSign を合わせておけば自動で正しい向きになる
float driveSpeedMmS = 100.0;  // 車体の速さ（mm/秒）。100mm/秒 ≒ タイヤ 286°/秒

const unsigned long UPDATE_MS = 20;  // 角度と速度を更新する間隔（ミリ秒）

// ************************************************************
//  ここから下は、通常は変更不要です
// ************************************************************

// 車軸の移動状態
float startAngle[N];
float targetAngle[N];
float currentAngle[N];
unsigned long moveStartTime = 0;
unsigned long moveDuration  = 0;
bool moving = false;
bool moveSync = true;  // 今の移動でタイヤを同期させるか
unsigned long lastUpdateTime = 0;

// 動作モード
char mode = 'n';                  // 'n'：停止、'w'・'b'・'s'・'z'：実行中
bool firstPose = true;
unsigned long poseStartTime = 0;  // 今の姿勢へ動き始めた時刻

// タイヤ回転テスト
bool tireTest = false;
unsigned long tireTestEnd = 0;

// タイヤの速度指令
float syncDps[N] = {0, 0, 0, 0};  // 車軸に合わせる分（°/秒）
int driveDir = 0;                 // 1：前進、-1：後退、0：停止
bool tiresIdle = false;           // true：タイヤへのパルスを止めている

// 矢印キー（ESC [ A ／ ESC [ B）の読み取り状態
int escState = 0;

// ========================================
// 車軸サーボを角度で動かす（小数の角度もなめらかに出力）
// ========================================

void setAxle(int i, float deg) {
  deg = constrain(deg, 0.0, 180.0);
  float us;
  if (deg <= 90.0) {
    us = usMin[i] + (US_MID - usMin[i]) * (deg / 90.0);
  } else {
    us = US_MID + (usMax[i] - US_MID) * ((deg - 90.0) / 90.0);
  }
  pwm.writeMicroseconds(axleCh[i], (uint16_t)(us + 0.5));
}

// ========================================
// タイヤサーボを速度（°/秒）で回す
// ========================================

void setTireDps(int i, float dps) {
  float out = tireSign[i] * tireGain[i] * dps;

  if (fabs(out) < 1.0) {  // ほぼ0なら止める
    pwm.writeMicroseconds(tireCh[i], tireNeutralUs[i]);
    return;
  }

  float us = out / tireMaxDps * TIRE_FULL_US;
  us += (us > 0) ? tireDeadbandUs : -tireDeadbandUs;
  us = constrain(us, -(float)TIRE_FULL_US, (float)TIRE_FULL_US);

  pwm.writeMicroseconds(tireCh[i], (uint16_t)(tireNeutralUs[i] + us));
}

void stopTires() {
  for (int i = 0; i < N; i++) {
    if (TIRE_OFF_WHEN_IDLE) {
      pwm.setPWM(tireCh[i], 0, 4096);  // パルスを止める（完全停止）
    } else {
      pwm.writeMicroseconds(tireCh[i], tireNeutralUs[i]);
    }
  }
  tiresIdle = true;
}

// 前進・後退のためのタイヤ速度（°/秒）
//   車軸の「前」（forwardSign）へアームを振るときと同じ向きに転がす
float driveDps(int i) {
  return -forwardSign[i] * driveDir * (driveSpeedMmS / TIRE_RADIUS_MM) * RAD_TO_DEG;
}

// タイヤへ「同期分 ＋ 前進・後退分」の速度を出力する
void outputTires() {
  if (tireTest) return;  // 回転テスト中はテストを優先

  // 車軸が止まっている、または車軸だけ動かす（z キーなど）ときは、タイヤへのパルスを止める
  if ((!moving || !moveSync) && driveDir == 0) {
    if (!tiresIdle) stopTires();
    return;
  }

  tiresIdle = false;
  for (int i = 0; i < N; i++) {
    setTireDps(i, syncDps[i] + driveDps(i));
  }
}

// ========================================
// 車軸の移動を開始する
//   目標角度まで duration ミリ秒かけて一定速度で動かす。
//   タイヤ（または車軸）が追いつけない速さなら、時間を自動で延ばす。
// ========================================

void startAxleMove(const float target[N], unsigned long duration, bool sync) {
  // タイヤ速度 ÷ 車軸速度 の最大値（アームが真下のとき cos = 1）
  // タイヤを同期させないときは、タイヤ側の速度制限は考えない
  float factor = sync ? ARM_LENGTH_MM / TIRE_RADIUS_MM * groundGain + armGain : 0.0;
  moveSync = sync;
  unsigned long needed = duration;

  // 前進・後退中は、その分タイヤの速度に余裕が減る（最低でも最高速度の2割は使う）
  float driveUse  = (driveDir != 0) ? fabs(driveDps(0)) : 0.0;
  float available = max(tireMaxDps * TIRE_SPEED_MARGIN - driveUse, tireMaxDps * 0.2);

  for (int i = 0; i < N; i++) {
    startAngle[i]  = currentAngle[i];
    targetAngle[i] = constrain(target[i], 0.0, 180.0);

    float delta = fabs(targetAngle[i] - startAngle[i]);
    float tireNeed = factor * delta * fabs(tireGain[i]) / available * 1000.0;
    float axleNeed = delta / axleMaxDps * 1000.0;

    needed = max(needed, (unsigned long)ceil(tireNeed));
    needed = max(needed, (unsigned long)ceil(axleNeed));
  }

  if (needed > duration) {
    Serial.print(F("move time "));
    Serial.print(duration);
    Serial.print(F(" -> "));
    Serial.print(needed);
    Serial.println(F(" ms"));
  }

  moveDuration  = max(needed, 1UL);
  moveStartTime = millis();
  lastUpdateTime = moveStartTime - UPDATE_MS;  // すぐに1回目の更新をする
  moving = true;

  tireTest = false;  // 回転テスト中なら打ち切る
}

// ========================================
// 車軸を少しずつ動かし、それに合わせてタイヤを回す
//
//   アームが真下から θ だけ回ったとき、タイヤ中心の水平位置は L·sinθ。
//   滑らずに転がるために必要なタイヤの回転（モーター本体から見た値）は
//     dψ = −( L/r · cosθ ・groundGain ＋ armGain ) · dθ
//   第1項：地面を転がる分、第2項：モーター本体がアームと一緒に回る分
// ========================================

void updateMotion(unsigned long now) {
  if (!moving) return;

  unsigned long elapsed = now - moveStartTime;

  // 移動が終わったら、最終角度にそろえて同期分の回転を止める
  if (elapsed >= moveDuration) {
    for (int i = 0; i < N; i++) {
      currentAngle[i] = targetAngle[i];
      setAxle(i, currentAngle[i]);
      syncDps[i] = 0;
    }
    moving = false;
    return;
  }

  float p = (float)elapsed / moveDuration;

  for (int i = 0; i < N; i++) {
    currentAngle[i] = startAngle[i] + (targetAngle[i] - startAngle[i]) * p;
    setAxle(i, currentAngle[i]);

    float axleDps = (targetAngle[i] - startAngle[i]) * 1000.0 / moveDuration;
    float theta   = (currentAngle[i] - axleDownAngle[i]) * DEG_TO_RAD;
    float ratio   = ARM_LENGTH_MM / TIRE_RADIUS_MM * cos(theta) * groundGain + armGain;

    syncDps[i] = moveSync ? -ratio * axleDps : 0.0;
  }
}

// ========================================
// 各モードの目標角度を求める
// ========================================

void poseW(bool poseA, float tgt[N]) {
  // 姿勢A：右前・左後が前、右後・左前が後ろ（姿勢Bはその逆）
  int d13 = poseA ? -1 :  1;  // 右後[0]・左前[2]
  int d24 = poseA ?  1 : -1;  // 右前[1]・左後[3]
  int dir[N] = {d13, d24, d13, d24};

  for (int i = 0; i < N; i++) {
    tgt[i] = initialAngle[i] + dir[i] * forwardSign[i] * walkAngle[i];
  }
}

void poseB(bool moved, float tgt[N]) {
  for (int i = 0; i < N; i++) {
    tgt[i] = moved ? initialAngle[i] + bounceAngle[i] : initialAngle[i];
  }
}

void poseS(bool forward, float tgt[N]) {
  // 4本とも同じ向きに傾ける（forward：前傾、そうでなければ後傾）
  int dir = forward ? 1 : -1;

  for (int i = 0; i < N; i++) {
    tgt[i] = initialAngle[i] + dir * sForwardSign[i] * sLeanAngle[i];
  }
}

// sLeanSpeed（°/秒）で動くのに必要な時間を求める
unsigned long leanTime(const float tgt[N]) {
  float maxDelta = 0;
  for (int i = 0; i < N; i++) {
    maxDelta = max(maxDelta, (float)fabs(tgt[i] - currentAngle[i]));
  }
  return (unsigned long)(maxDelta / max(sLeanSpeed, 1.0f) * 1000.0);
}

// 現在のモードの姿勢へ移動を開始する
void applyPose() {
  float tgt[N];

  switch (mode) {
    case 'w': poseW(firstPose, tgt); startAxleMove(tgt, moveTimeW, true); break;
    case 'b': poseB(firstPose, tgt); startAxleMove(tgt, moveTimeB, true); break;
    case 's': poseS(firstPose, tgt); startAxleMove(tgt, leanTime(tgt), sTireSync); break;
    case 'z': poseS(firstPose, tgt); startAxleMove(tgt, leanTime(tgt), false); break;  // 車軸だけ
  }
}

// ========================================
// キー入力
// ========================================

void startTireTest() {
  if (mode != 'n' || moving || driveDir != 0) {
    Serial.println(F("t : stop the motion first"));
    return;
  }
  for (int i = 0; i < N; i++) {
    setTireDps(i, tireTestDps);
  }
  tiresIdle = false;
  tireTest = true;
  tireTestEnd = millis() + tireTestMs;
  Serial.println(F("TIRE TEST"));
}

// 前進・後退の切り替え（同じ向きをもう一度押すと停止）
void toggleDrive(int dir) {
  tireTest = false;  // 回転テスト中なら打ち切る
  driveDir = (driveDir == dir) ? 0 : dir;

  if (driveDir == 1)       Serial.println(F("FORWARD"));
  else if (driveDir == -1) Serial.println(F("BACKWARD"));
  else                     Serial.println(F("DRIVE STOP"));
}

void handleKey(char key);  // 後ろで定義

// 受信した1文字を処理する（矢印キーのエスケープシーケンスもここで読む）
void readInput(char c) {
  // 矢印キーは ESC [ A（↑）／ ESC [ B（↓）の3文字で届く（ESC O A の場合もある）
  if (c == 27) { escState = 1; return; }
  if (escState == 1) { escState = (c == '[' || c == 'O') ? 2 : 0; return; }
  if (escState == 2) {
    escState = 0;
    if (c == 'A') toggleDrive(1);   // ↑
    if (c == 'B') toggleDrive(-1);  // ↓
    return;                          // ←→ などは無視
  }

  // シリアルモニタ用の代わりのキー
  if (c == 'f') { toggleDrive(1);  return; }
  if (c == 'r') { toggleDrive(-1); return; }

  handleKey(c);
}

// 実行中の動作を止めて、初期姿勢へ戻る（キー操作とブラウザの STOP で共通）
void stopMode() {
  char key = mode;
  mode = 'n';
  if (key == 's') {
    // sキーは傾くときと同じ速さで、ゆっくり初期姿勢へ戻る
    startAxleMove(initialAngle, leanTime(initialAngle), sTireSync);
  } else if (key == 'z') {
    // zキーも同じ速さで戻る（タイヤは回さない）
    startAxleMove(initialAngle, leanTime(initialAngle), false);
  } else {
    startAxleMove(initialAngle, resetTime, true);
  }
  Serial.println(F("STOP"));
}

// 動作を開始する（別の動作中なら、そのまま切り替える）
void startMode(char key) {
  mode = key;
  firstPose = true;
  applyPose();
  poseStartTime = moveStartTime;

  Serial.print(F("START "));
  Serial.println(key);
}

void handleKey(char key) {
  if (key == 't') {
    startTireTest();
    return;
  }

  // 改行や、割り当てていない文字は無視する
  if (key != 'w' && key != 'b' && key != 's' && key != 'z') {
    return;
  }

  // 実行中と同じキーなら、停止して初期姿勢に戻る（タイヤも同期させる）
  if (mode == key) {
    stopMode();
    return;
  }

  // 別のキーなら、その動作の最初の姿勢へ移動する
  startMode(key);
}

// ========================================
// ブラウザからの命令（z7_link.h から呼ばれる）
// ========================================

// 「モード b」などを受けたとき。同じモードが実行中なら何もしない（止めない）
void z7StartMode(char key) {
  if (mode == key) return;
  startMode(key);
}

// STOP を受けたとき、または通信が1秒途切れたとき：前進・後退と回転テストも止める
void z7Stop() {
  if (driveDir != 0) { driveDir = 0; Serial.println(F("DRIVE STOP")); }
  if (tireTest) { tireTest = false; stopTires(); }
  if (mode != 'n') stopMode();
}

// Tera Term などからのキー操作
void z7Key(char c) {
  readInput(c);
}

// ========================================
// 起動時の設定
// ========================================

void setup() {
  Serial.begin(115200);  // ブラウザと同じ速さ（Tera Term も 115200bps に）

  pwm.begin();
  pwm.setOscillatorFrequency(27000000);
  pwm.setPWMFreq(50);  // サーボ用に50Hz
  delay(10);

  stopTires();
  for (int i = 0; i < N; i++) {
    currentAngle[i] = initialAngle[i];
    setAxle(i, currentAngle[i]);
  }

  Serial.println(F("Ready"));
  Serial.println(F("w : START / STOP Diagonal Walk"));
  Serial.println(F("b : START / STOP Up and Down"));
  Serial.println(F("s : START / STOP Lean (Zero Gravity)"));
  Serial.println(F("z : START / STOP Lean (axle only)"));
  Serial.println(F("t : Tire test (1 turn)"));
  Serial.println(F("Up   (or f) : FORWARD / STOP"));
  Serial.println(F("Down (or r) : BACKWARD / STOP"));
  z7Begin();  // ブラウザへ「READY axle_ver2 1」を知らせる
}

// ========================================
// メイン処理
// ========================================

void loop() {
  // キー操作とブラウザの命令を読む（キーは z7Key → readInput へ渡される）
  z7Poll();

  unsigned long now = millis();

  // 一定間隔で、車軸の移動とタイヤ（同期分＋前進・後退分）を更新する
  if (now - lastUpdateTime >= UPDATE_MS) {
    lastUpdateTime = now;
    updateMotion(now);
    outputTires();
  }

  // タイヤ回転テストの終了
  if (tireTest && (long)(now - tireTestEnd) >= 0) {
    stopTires();
    tireTest = false;
    Serial.println(F("TIRE TEST END"));
  }

  // 実行中の動作に合わせて、姿勢の切り替え間隔を選ぶ
  unsigned long interval;
  switch (mode) {
    case 'w': interval = intervalW; break;
    case 'b': interval = intervalB; break;
    case 's': interval = moveDuration + holdTimeS; break;  // 傾き終わってから holdTimeS 止まる
    case 'z': interval = moveDuration + holdTimeS; break;
    default:  return;  // 停止中は次のキー入力を待つ
  }

  // 移動が自動で延びた場合は、移動が終わるまで次の姿勢に切り替えない
  unsigned long waitTime = max(interval, moveDuration);

  if (now - poseStartTime >= waitTime) {
    firstPose = !firstPose;
    applyPose();
    poseStartTime = moveStartTime;
  }
}
