#include <Wire.h>
#include <Adafruit_PWMServoDriver.h>
#include <math.h>
#include "z7_link.h"  // ブラウザ（Guitar Motion Lab）からの命令を受け取る
#include "z7_ota.h"   // Wi-Fi 経由での書き込み（ESP32 のみ。設定は config.h）

// ************************************************************
//  axle_ver2：車軸サーボ4個 ＋ タイヤサーボ4個（同期制御）＋ ボディ揺らしサーボ1個
//
//  配列の並び順は、すべて次の順番です。
//    [0] 右後輪   [1] 右前輪   [2] 左前輪   [3] 左後輪
//
//  キー操作
//    w：対角ペアで前後（開始／停止）
//    b：4本同時に上下（開始／停止）
//    s：4本そろえて前傾・後傾（ゼログラビティ風。開始／停止）
//    z：s と同じ動きを車軸サーボだけで行う（タイヤは回さない。開始／停止）
//    k：w と同じ対角ペアの歩き方で、一歩ごとに少しずつ前進する（開始／停止）
//    j：k より脚を速く振り、タイヤを控えめに回す（開始／停止）
//    v：k の後退版。同じ歩き方で、一歩ごとに少しずつ後ろへ進む（開始／停止）
//    h：右後の脚を少し前へ出して支え、右前の脚を前へ挙げて、下ろす（片手を挙げる動きの試作。開始／停止）
//    （ブラウザから送る動作コード「角度・車輪・待つ」は、キーではなくブラウザからだけ動かす。下の「動作コード」）
//    t：タイヤ回転テスト（停止中のみ。1回転分まわす）
//    a：ボディ揺らしサーボを 45°→80°→26° で往復（もう一度押すと停止）
//    aw・ab・as・az・ak・aj・av・ah：w・b・s・z・k・j・v・h の動きに合わせてボディも揺らす（同じキーでもう一度押すと停止）
//      ※ a のあと 0.6 秒以内に w・b・s・z・k・j・v・h を押す。a だけなら単独の往復（0.6 秒後に動く）
//    af・ar：前進・後退しながらボディを揺らす（もう一度押すと停止）
//    ↑：前進（もう一度押すと停止）   ※ f キーでも同じ
//    ↓：後退（もう一度押すと停止）   ※ r キーでも同じ
//
//  ※ 矢印キーは Arduino IDE のシリアルモニタからは送れません。
//     Tera Term などのターミナルソフト（115200bps）を使ってください。
//  ※ ボディ揺らしのキーは小文字の a を使ってください（大文字の A も同じ動きです）。
//
//  ブラウザから動かす場合（ギターの演奏に合わせる）
//    ブラウザの「05 コマンドの動作」で「モード b」のように書くと、
//    そのコマンドでこのスケッチの b / w / s / z / k / j / v / h の動きが始まります（z7_link.h）。
//    「モード ab」のように a を付けると、ボディの揺らしも加えます（キー操作の ab と同じ）。
//    「モード ab 150」のように速さ（25〜300%）を付けると、その割合で速く（遅く）動きます（版 11 から）。
//    コマンドは名前です（版 11 から。それまでは A〜Z の1文字）。激しい演奏の動きは Hype_01〜、落ち着いた演奏は
//    Chill_01〜、カッティングは Groove_01〜、盛り上がったとき用はそれぞれ HypeUp_01〜・ChillUp_01〜・GrooveUp_01〜。
//    割り当てと動きはブラウザで変更できます（このスケッチの書き直しは不要）。
//    「角度 1 60 300」「車輪 全部 50」「待つ 200」のような動作コードも実行できます（版 7 から）。
//    ブラウザの「手動操作」で、W A S D キーで前後左右に走らせることもできます（版 8 から。DRIVE）。
//    ブラウザは接続したときに動作コードを DEF で送って覚えさせ、演奏中は「RUN GrooveUp_01」の短い1行だけを送ります。
//
//  ボード：Seeed XIAO ESP32-C3（Arduino IDE のボード「XIAO_ESP32C3」、arduino-esp32 4.x）
//    ★ Tools → Partition Scheme は「Minimal SPIFFS (1.9MB APP with OTA/128KB SPIFFS)」
//      （BLE と Wi-Fi の両方で標準の 1.25MB に収まらない。違う設定だとサイズオーバーで書き込めない）
//    配線（docs/servo.md「XIAO ESP32-C3 の配線」）
//      電池 6〜14V → DFR0753（5V に降圧）→ PCA9685 の端子台 CN4（+5V・GND）＝サーボの電源
//                                        → XIAO の 5V・GND
//      XIAO 3V3 → PCA9685 CN2 の VCC（ロジック電源。PCA9685 の +5V・OE ピンは使わない）
//      XIAO D4 → CN2 の SDA、D5 → CN2 の SCL（I2C_SDA / I2C_SCL で指定）
//    ブラウザとは USB に加えて Bluetooth（名前 Z7-axle）でもつながる（z7_link.h）
//    スケッチは Wi-Fi でも書き込める（z7_ota.h。check_sketch.py --upload --ota）
//    ※ Arduino Uno でも動く（SDA＝A4、SCL＝A5、USB のみ）
// ************************************************************

Adafruit_PWMServoDriver pwm = Adafruit_PWMServoDriver(0x40);

// PCA9685 につなぐ I2C のピン（配線図：XIAO ESP32-C3 の D4＝SDA、D5＝SCL）
#if defined(ESP32)
const int I2C_SDA = D4;
const int I2C_SCL = D5;
#endif

const int N = 4;  // 脚の数

// ========================================
// 接続チャンネル（PCA9685の端子番号）
// ========================================

const int axleCh[N] = {0, 1, 2, 3};  // 車軸サーボ FS90MG
const int tireCh[N] = {4, 5, 6, 7};  // タイヤサーボ SG90-HV（360°連続回転）
const int bodyCh     = 8;             // ボディ揺らしサーボ FS90MG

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
// kキー・jキー・vキー：w と同じ対角ペアの歩き方で、一歩ごとに少しずつ前進（v は後退）する
//   1歩（姿勢の切り替え1回）ごとに、タイヤを脚の動きを打ち消す分より stepMm だけ多く前へ転がす。
//   転がす速さは1歩の始めと終わりで0、真ん中で最大。歩いたあと holdTime 止まる
//   k・j・v は設定だけが違う（j は k より脚を速く振り、タイヤを控えめに回す。v は k の後退版）
// ========================================

struct StepWalk {
  int swing[N];            // 初期角度から前後に振る角度（右後・右前・左前・左後）
  float stepMm;            // 1歩で進む距離（mm。マイナスなら後ろへ）。大きくすると速く進むが、1歩にかかる時間も延びる
  unsigned long moveTime;  // 1歩の移動時間（ミリ秒）。タイヤが追いつかないときは自動で延びる
  unsigned long holdTime;  // 1歩のあと止まっている時間（ミリ秒）
  float tireSpeedScale;    // タイヤの上限速度を、ほかのモードの何倍にするか（0.9 ＝ 1割遅く）
};

//                    振る角度（右後 右前 左前 左後） 距離  移動  停止  タイヤ上限
StepWalk walkK = {{15, 15, 15, 15}, 10.0, 300, 150, 0.90};  // 振れ幅は w の半分。1歩 約330ms
StepWalk walkJ = {{15, 15, 15, 15},  5.0, 280, 150, 0.85};  // k より脚が速く（約295ms）、タイヤは控えめ
StepWalk walkV = {{15, 15, 15, 15}, -10.0, 300, 150, 0.90};  // k の後退版（距離がマイナス）

// ========================================
// hキー：片手を挙げる（試作）。raiseLeg の脚を前へ挙げて、下ろす
//   初期姿勢 → 支える → 止まる → 挙げる → 止まる → 下ろす → 止まる → 挙げる … をくり返す
//   「支える」：挙げる脚と同じ側の後ろ脚（balanceLeg）を少し前へ出し、挙げる脚がなくても倒れないようにする。
//   止めるまで前へ出したままにして、止めると初期姿勢へ戻す。ほかの2本は初期姿勢のまま
//   挙げる脚と支える脚のタイヤは、引きずられないよう、脚の振りに合わせて回す
//   （前へ振るときは前へ、戻すときは後ろへ。計算は w などのタイヤ同期と同じ）。ほかの2本のタイヤは回さない
// ========================================

int raiseLeg = 1;                 // 挙げる脚（0 右後、1 右前、2 左前、3 左後）
float raiseAngle = 80.0;          // 初期角度から前へ挙げる角度（右前は 60° → 140°）。0〜180° に収まるように
int balanceLeg = 0;               // 支える脚：挙げる脚と同じ側の後ろ脚（右前を挙げるなら 0 右後、左前なら 3 左後）
float balanceAngle = 20.0;        // 支える脚を初期角度から前へ出す角度（右後は 120° → 140°）。まだ倒れるなら大きく
float raiseSpeed = 120.0;         // 挙げる・下ろす速さ（°/秒）。80° なら約0.7秒
unsigned long holdTimeH = 500;    // 挙げたあと・下ろしたあとに止まっている時間（ミリ秒）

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

// ブラウザの「モード ab 150」などの速さ（1.0 ＝ 上の設定どおり、1.5 ＝ 1.5倍速く、0.5 ＝ 半分の速さ）。
//   モードの移動・止まる時間を 1/modeTempo 倍、傾く・挙げる・ボディの速さを modeTempo 倍にする。キー操作では 1.0
float modeTempo = 1.0;
unsigned long tempoMs(unsigned long ms) { return (unsigned long)(ms / modeTempo); }

// ========================================
// aキー：ボディ揺らしサーボ（8番）を、プラス側の端とマイナス側の端の間で往復させる
//   初期角度 → プラス側 → マイナス側 → プラス側 … をくり返す
//   パルス幅は左前輪と同じ（600〜2300µs）
//   車軸・タイヤの動作とは独立して動く
// ========================================

float bodyInitial = 45.0;   // 初期角度
// プラス側がロボットの右、マイナス側が左（揺らし始めは右へ）。2026-12-18 に右／左を
// 15/24 → 20/19 → 15/29 → 5/39 と変えた（左へ大きく揺れるように）。2026-12-21 に 25/19 → 35/9 → 35/19（右へ大きく揺れるように）
float bodySwingPlus  = 35.0;   // プラス側（右）に振る角度（45 + 35 = 80°）
float bodySwingMinus = 19.0;   // マイナス側（左）に振る角度（45 - 19 = 26°）
float bodySpeed   = 60.0;   // 振る速さ（°/秒）。小さいほどゆっくり

// af・ar：前進・後退中のボディの揺らし方（初期値は aw と同じ）
unsigned long bodyDriveMoveTime = 300;  // 片側の端まで動く時間（ミリ秒）。aw の moveTimeW と同じ
unsigned long bodyDriveInterval = 350;  // 次の揺れを始めるまでの間隔（ミリ秒）。aw の intervalW と同じ

// aw・ab・as・az など車軸に合わせて揺らすとき、ボディは車軸より遅れて動き出す（ミリ秒）
//   サーボ9個（車軸・タイヤ・ボディ）が同時に動き出すと、その瞬間の電流で 5V が下がり、XIAO がリセットした
//   （ボディを載せて av を送ったとき）。遅らせた分、ボディは次の姿勢までの時間いっぱいをかけて振る
//   （車軸と同じ時間より速くはしない。止まっている時間がない動作では遅らせない）
unsigned long BODY_SYNC_DELAY_MS = 100;

// aw・ab・as・az：a を押してから次のキーを待つ時間（ミリ秒）
unsigned long A_KEY_WAIT_MS = 600;

int bodyUsMin = 600;        // 0° のパルス幅（左前輪と同じ）
int bodyUsMax = 2300;       // 180° のパルス幅（左前輪と同じ）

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
int tireNeutralUs[N] = {1405, 1405, 1405, 1405};

// ---- SG90-HV の速度特性 ----
float tireMaxDps     = 600.0;  // 最高速度（°/秒）。仕様 0.1秒/60°（4.8V）＝600°/秒
int   TIRE_FULL_US   = 500;    // 停止パルスから何µsずらすと最高速になるか
int   tireDeadbandUs = 50;     // 少しずらしただけでは回らない場合の不感帯（µs）

// 停止中のタイヤへのパルス
//   false：停止パルス（tireNeutralUs）を出し続ける。パルスを切ると、信号線のノイズを
//          パルスと読んでタイヤがピクピク動くことがある（後輪で起きた）
//   true ：パルスを止める。停止中にタイヤがじわじわ回ることはない
//   ※ false のとき電池だけでも脚が震えたので、原因の切り分けのため true に戻している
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

// ---- 動作コード（ブラウザの 角度・車輪・待つ）----
// ブラウザのサーボ番号（1 左前、2 右前、3 左後、4 右後）→ このスケッチの並び（右後・右前・左前・左後）
const int PAGE_TO_LEG[N] = {2, 1, 3, 0};
// 「車輪 … 100」のときの車体の速さ（mm/秒）。マイナスなら後ろへ。100mm/秒 ≒ タイヤ 286°/秒（↑↓キーと同じ）
float programWheelMmS = 100.0;
// 脚を動かすときにタイヤを同期させるか（true：w・b などと同じく、タイヤを転がして車体の位置を保つ）
bool programTireSync = true;

// ---- 手動操作（ブラウザの W A S D。DRIVE）----
// 前後 100 のときの車体の速さ（mm/秒）。タイヤの最高速度（tireMaxDps 600°/秒 × 半径 20mm ≒ 209mm/秒）で、パルスは最大まで出る。
// 手動操作はタイヤだけで走り、脚の同期分の余裕（TIRE_SPEED_MARGIN）は要らないので、上限いっぱいまで使う
float manualMaxMmS = 210.0;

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
uint8_t syncLegs = 0x0F;  // タイヤを同期させる脚（ビット i ＝ 脚 i）。h キーは挙げる脚と支える脚だけ、ほかは全部
float moveAdvanceMm = 0;  // 今の移動で前へ進む距離（mm。k・j・v キーの1歩。マイナスは後ろへ）
unsigned long lastUpdateTime = 0;

// 動作モード
char mode = 'n';                  // 'n'：停止、'w'・'b'・'s'・'z'・'k'・'j'・'v'・'h'：実行中、'p'：ブラウザの動作コードを実行中
bool firstPose = true;
unsigned long poseStartTime = 0;  // 今の姿勢へ動き始めた時刻

// タイヤ回転テスト
bool tireTest = false;
unsigned long tireTestEnd = 0;

// タイヤの速度指令
float syncDps[N] = {0, 0, 0, 0};  // 車軸に合わせる分（°/秒）
int driveDir = 0;                 // 1：前進、-1：後退、0：停止
float manualWheel[N] = {0, 0, 0, 0};  // 手動操作（DRIVE）のタイヤの速さ（-100〜100、＋が前。右後・右前・左前・左後）
bool tiresIdle = false;           // true：タイヤへのパルスを止めている

// 動作コードの実行状態（mode == 'p'）
Z7Program program;                 // 実行中の動作コード
uint8_t programPc = 0;             // 次に実行する命令
bool programRunning = false;       // false：最後まで実行し終えた（1回だけの動作コード。脚とタイヤはそのまま）
bool programBodyMoved = false;     // 動作コードの B（ボディの角度）でボディを動かした（終えるとき初期角度へ戻す）
unsigned long programWaitUntil = 0;
float legFrom[N], legTo[N];        // 脚ごとの移動（動作コードでは脚ごとに別々の時間で動く）
unsigned long legStart[N], legMs[N];
bool legRamp[N] = {false, false, false, false};
float programWheel[N] = {0, 0, 0, 0};  // 「車輪」の速さ（-100〜100、＋が前）

// 矢印キー（ESC [ A ／ ESC [ B）の読み取り状態
int escState = 0;

// ボディ揺らしサーボの状態
bool  bodyOn   = false;      // true：a キーで単独に往復中
bool  bodySync = false;      // true：aw・ab・as・az で車軸の動きに合わせて揺らしている
bool  bodyDrive = false;     // true：af・ar で前進・後退に合わせて揺らしている
bool  bodyDrivePlus = true;  // af・ar で今向かっている側（true：プラス側）
unsigned long bodyDriveTime = 0;  // af・ar で今の揺れを始めた時刻
float bodyAngle  = 0;        // 今の角度
float bodyStartAngle = 0;    // 今の移動を始めた角度
float bodyTarget = 0;        // 向かっている角度
unsigned long bodyMoveStart = 0;
unsigned long bodyMoveDur   = 1;
bool  bodyMoving = false;

// a キーのあとの2文字目待ち
bool pendingA = false;
unsigned long pendingATime = 0;

// ========================================
// 角度サーボを動かす（小数の角度もなめらかに出力）
// ========================================

void setServoAngle(int ch, float deg, int usMinV, int usMaxV) {
  deg = constrain(deg, 0.0, 180.0);
  float us;
  if (deg <= 90.0) {
    us = usMinV + (US_MID - usMinV) * (deg / 90.0);
  } else {
    us = US_MID + (usMaxV - US_MID) * ((deg - 90.0) / 90.0);
  }
  pwm.writeMicroseconds(ch, (uint16_t)(us + 0.5));
}

void setAxle(int i, float deg) {
  setServoAngle(axleCh[i], deg, usMin[i], usMax[i]);
}

// ========================================
// ボディ揺らしサーボ（aキー）
// ========================================

void setBody(float deg) {
  setServoAngle(bodyCh, deg, bodyUsMin, bodyUsMax);
}

float bodyPlusEnd()  { return bodyInitial + bodySwingPlus;  }  // 例：80°（右）
float bodyMinusEnd() { return bodyInitial - bodySwingMinus; }  // 例：26°（左）

// 目標角度まで duration ミリ秒かけて一定速度で動かす（wait ミリ秒後に動き出す。それまでは今の角度で待つ）
void startBodyMoveAfter(unsigned long wait, float target, unsigned long duration) {
  bodyStartAngle = bodyAngle;
  bodyTarget     = constrain(target, 0.0, 180.0);
  bodyMoveStart  = millis() + wait;
  bodyMoveDur    = max(duration, 1UL);
  bodyMoving     = true;
}

// 目標角度まで duration ミリ秒かけて一定速度で動かす（すぐに動き出す）
void startBodyMove(float target, unsigned long duration) {
  startBodyMoveAfter(0, target, duration);
}

// bodySpeed（°/秒）で target まで動くのにかかる時間
unsigned long bodySpeedTime(float target) {
  return (unsigned long)(fabs(target - bodyAngle) / max(bodySpeed * modeTempo, 1.0f) * 1000.0);
}

// a キー：単独の往復の開始／停止
void toggleBody() {
  modeTempo = 1.0;  // キー操作は設定どおりの速さ
  if (bodySync || bodyDrive) {
    Serial.println(F("a : body is synced (press the same a-key again to stop)"));
    return;
  }

  bodyOn = !bodyOn;

  if (bodyOn) {
    startBodyMove(bodyPlusEnd(), bodySpeedTime(bodyPlusEnd()));  // まず + 側へ
    Serial.println(F("BODY START"));
  } else {
    startBodyMove(bodyInitial, bodySpeedTime(bodyInitial));      // 初期角度へ戻って止まる
    Serial.println(F("BODY STOP"));
  }
}

unsigned long poseInterval();  // 後ろで定義

// 車軸の1回の移動に合わせて、ボディを片側の端へ動かす（aw・ab・as・az など）
//   最初の姿勢 → プラス側、次の姿勢 → マイナス側 … と交互に動く
//   車軸より最大 BODY_SYNC_DELAY_MS 遅れて動き出し、次の姿勢が始まるまでに着く
void syncBodyToPose() {
  if (!bodySync) return;
  float target = firstPose ? bodyPlusEnd() : bodyMinusEnd();
  unsigned long cycle = max(poseInterval(), moveDuration);
  unsigned long wait = min(BODY_SYNC_DELAY_MS, cycle - moveDuration);
  startBodyMoveAfter(wait, target, cycle - wait);
}

// af・ar：前進・後退に合わせた揺らしの開始／停止
void startBodyDrive() {
  bodyOn = false;
  bodyDrive = true;
  bodyDrivePlus = true;
  bodyDriveTime = millis();
  startBodyMove(bodyPlusEnd(), bodyDriveMoveTime);  // まず + 側へ
}

void stopBodyDrive() {
  if (!bodyDrive) return;
  bodyDrive = false;
  startBodyMove(bodyInitial, bodySpeedTime(bodyInitial));  // 初期角度へ戻って止まる
}

// ボディを少しずつ動かす。単独の往復中なら、端で折り返す
void updateBody(unsigned long now) {
  // af・ar：一定間隔でプラス側とマイナス側を入れ替える
  if (bodyDrive && now - bodyDriveTime >= bodyDriveInterval) {
    bodyDrivePlus = !bodyDrivePlus;
    bodyDriveTime = now;
    startBodyMove(bodyDrivePlus ? bodyPlusEnd() : bodyMinusEnd(), bodyDriveMoveTime);
  }

  if (!bodyMoving) return;
  if ((long)(now - bodyMoveStart) < 0) return;  // 動き出す時刻まで待つ

  unsigned long elapsed = now - bodyMoveStart;

  if (elapsed >= bodyMoveDur) {
    bodyAngle = bodyTarget;
    setBody(bodyAngle);
    bodyMoving = false;

    if (bodyOn) {
      // 端に着いたら反対側へ折り返す
      float next = (bodyTarget > bodyInitial) ? bodyMinusEnd() : bodyPlusEnd();
      startBodyMove(next, bodySpeedTime(next));
    }
    return;
  }

  float p = (float)elapsed / bodyMoveDur;
  bodyAngle = bodyStartAngle + (bodyTarget - bodyStartAngle) * p;
  setBody(bodyAngle);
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
  return -forwardSign[i] * (driveDir * driveSpeedMmS + manualWheel[i] / 100.0 * manualMaxMmS) / TIRE_RADIUS_MM * RAD_TO_DEG;
}

// 前進・後退（↑↓キー）か手動操作（DRIVE）で走っているか
bool driving() {
  if (driveDir != 0) return true;
  for (int i = 0; i < N; i++) if (manualWheel[i] != 0) return true;
  return false;
}

// タイヤへ「同期分 ＋ 前進・後退分」の速度を出力する
void outputTires() {
  if (tireTest) return;  // 回転テスト中はテストを優先
  if (mode == 'p') return;  // 動作コードの実行中は updateProgram() が出力する

  // 車軸が止まっている、または車軸だけ動かす（z キーなど）ときは、タイヤへのパルスを止める
  if ((!moving || !moveSync) && !driving()) {
    if (!tiresIdle) stopTires();
    return;
  }

  tiresIdle = false;
  for (int i = 0; i < N; i++) {
    setTireDps(i, syncDps[i] + driveDps(i));
  }
}

// 1歩で advanceMm 進むときの、タイヤの速度の最大値（°/秒・移動時間1秒あたり。後ろへ進むときはマイナス）
//   速さを sin で変えるので、最大値は平均の π/2 倍
float advancePeakDeg(float advanceMm) {
  return HALF_PI * advanceMm / TIRE_RADIUS_MM * RAD_TO_DEG;
}

// ========================================
// 車軸の移動を開始する
//   目標角度まで duration ミリ秒かけて一定速度で動かす。
//   advanceMm：移動のあいだに前へ進む距離（mm。k・j・v キーの1歩。マイナスは後ろへ。ほかは 0）
//   tireScale：タイヤの上限速度の倍率（k・j・v キーで遅くする。ほかは 1）
//   タイヤ（または車軸）が追いつけない速さなら、時間を自動で延ばす。
// ========================================

void startAxleMove(const float target[N], unsigned long duration, bool sync, float advanceMm, float tireScale) {
  // タイヤ速度 ÷ 車軸速度 の最大値（アームが真下のとき cos = 1）
  // タイヤを同期させないときは、タイヤ側の速度制限は考えない
  float factor = sync ? ARM_LENGTH_MM / TIRE_RADIUS_MM * groundGain + armGain : 0.0;
  moveSync = sync;
  syncLegs = 0x0F;  // h キーは、このあと raiseMove() で挙げる脚と支える脚だけにする
  moveAdvanceMm = advanceMm;
  float advanceDeg = fabs(advancePeakDeg(advanceMm));  // 前進・後退分（同期分の最大と同時に来るとみなす）
  unsigned long needed = duration;

  // 前進・後退中は、その分タイヤの速度に余裕が減る（最低でも最高速度の2割は使う）
  float driveUse = 0;
  for (int i = 0; i < N; i++) driveUse = max(driveUse, (float)fabs(driveDps(i)));
  float available = max(tireMaxDps * TIRE_SPEED_MARGIN - driveUse, tireMaxDps * 0.2f);
  available *= tireScale;

  for (int i = 0; i < N; i++) {
    startAngle[i]  = currentAngle[i];
    targetAngle[i] = constrain(target[i], 0.0, 180.0);

    float delta = fabs(targetAngle[i] - startAngle[i]);
    float tireNeed = (factor * delta + advanceDeg) * fabs(tireGain[i]) / available * 1000.0;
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

    bool syncThis = moveSync && (syncLegs & (1 << i));
    syncDps[i] = syncThis ? -ratio * axleDps : 0.0;

    // k キー：前へ進む分（前進・後退の driveDps と同じ向き）。始めと終わりで0、真ん中で最大
    if (moveAdvanceMm != 0) {
      float advanceDps = advancePeakDeg(moveAdvanceMm) * 1000.0 / moveDuration * sin(PI * p);
      syncDps[i] += -forwardSign[i] * advanceDps;
    }
  }
}

// ========================================
// 各モードの目標角度を求める
// ========================================

void poseW(bool poseA, const int swing[N], float tgt[N]) {
  // 姿勢A：右前・左後が前、右後・左前が後ろ（姿勢Bはその逆）
  int d13 = poseA ? -1 :  1;  // 右後[0]・左前[2]
  int d24 = poseA ?  1 : -1;  // 右前[1]・左後[3]
  int dir[N] = {d13, d24, d13, d24};

  for (int i = 0; i < N; i++) {
    tgt[i] = initialAngle[i] + dir[i] * forwardSign[i] * swing[i];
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

// speed（°/秒）で動くのに必要な時間を求める
unsigned long timeAtSpeed(const float tgt[N], float speed) {
  float maxDelta = 0;
  for (int i = 0; i < N; i++) {
    maxDelta = max(maxDelta, (float)fabs(tgt[i] - currentAngle[i]));
  }
  return (unsigned long)(maxDelta / max(speed, 1.0f) * 1000.0);
}

// sLeanSpeed（°/秒）で動くのに必要な時間を求める
unsigned long leanTime(const float tgt[N]) {
  return timeAtSpeed(tgt, sLeanSpeed * modeTempo);
}

// h キー：raiseSpeed で tgt へ動かす。挙げる脚（raiseLeg）と支える脚（balanceLeg）のタイヤだけを脚の振りに合わせて回す
void raiseMove(const float tgt[N]) {
  startAxleMove(tgt, timeAtSpeed(tgt, raiseSpeed * modeTempo), true, 0, 1.0);
  syncLegs = (1 << raiseLeg) | (1 << balanceLeg);
}

// h キー：支える脚（balanceLeg）を前へ出したうえで、up なら raiseLeg を前へ挙げた姿勢、そうでなければ下ろした姿勢
//   動き始めは up でない姿勢から（startMode）：先に支える脚だけを前へ出し、止まってから挙げる
void poseH(bool up, float tgt[N]) {
  for (int i = 0; i < N; i++) {
    tgt[i] = initialAngle[i];
  }
  tgt[balanceLeg] = initialAngle[balanceLeg] + forwardSign[balanceLeg] * balanceAngle;
  if (up) tgt[raiseLeg] = initialAngle[raiseLeg] + forwardSign[raiseLeg] * raiseAngle;
}

// k・j・v キーの1歩を始める
void stepWalk(const StepWalk &walk, float tgt[N]) {
  poseW(firstPose, walk.swing, tgt);
  startAxleMove(tgt, tempoMs(walk.moveTime), true, walk.stepMm, walk.tireSpeedScale);
}

// 現在のモードの姿勢へ移動を開始する
void applyPose() {
  float tgt[N];

  switch (mode) {
    case 'w': poseW(firstPose, walkAngle, tgt); startAxleMove(tgt, tempoMs(moveTimeW), true, 0, 1.0); break;
    case 'b': poseB(firstPose, tgt); startAxleMove(tgt, tempoMs(moveTimeB), true, 0, 1.0); break;
    case 's': poseS(firstPose, tgt); startAxleMove(tgt, leanTime(tgt), sTireSync, 0, 1.0); break;
    case 'z': poseS(firstPose, tgt); startAxleMove(tgt, leanTime(tgt), false, 0, 1.0); break;  // 車軸だけ
    case 'k': stepWalk(walkK, tgt); break;  // w の歩き方＋前進
    case 'j': stepWalk(walkJ, tgt); break;  // k より速く振り、タイヤは控えめ
    case 'v': stepWalk(walkV, tgt); break;  // k の後退版
    case 'h': poseH(firstPose, tgt); raiseMove(tgt); break;  // 挙げる脚のタイヤだけ回す
  }

  syncBodyToPose();  // aw・ab・as・az のときは、ボディも同じ時間で動かす
}

// ========================================
// 動作コード（ブラウザの 角度・車輪・待つ）
//   servo_runner と同じ動き方：角度は移動を始めたらすぐ次の命令へ、待つで止まる、最後まで来たらくり返す。
//   脚を動かすときは、ほかのモードと同じ計算でタイヤを同期させる（programTireSync）。
//   タイヤや車軸が追いつけない速さの「角度」は、移動時間を自動で延ばす（0 ミリ秒＝すぐに、も同じ）
// ========================================

// 「車輪」の速さ（-100〜100）からタイヤの速度（°/秒）。向きは前進・後退（driveDps）と同じ
float programWheelDps(int leg) {
  return -forwardSign[leg] * (programWheel[leg] / 100.0) * (programWheelMmS / TIRE_RADIUS_MM) * RAD_TO_DEG;
}

// 脚 leg を target へ ms ミリ秒かけて動かし始める（追いつけない速さなら時間を延ばす）
void startLegRamp(int leg, float target, unsigned long ms, unsigned long now) {
  target = constrain(target, 0.0, 180.0);
  float delta = fabs(target - currentAngle[leg]);
  float available = max(tireMaxDps * TIRE_SPEED_MARGIN - (float)fabs(programWheelDps(leg)), tireMaxDps * 0.2f);
  float factor = programTireSync ? ARM_LENGTH_MM / TIRE_RADIUS_MM * groundGain + armGain : 0.0;
  unsigned long needed = max((unsigned long)ceil(factor * delta * fabs(tireGain[leg]) / available * 1000.0),
                             (unsigned long)ceil(delta / axleMaxDps * 1000.0));
  legFrom[leg]  = currentAngle[leg];
  legTo[leg]    = target;
  legStart[leg] = now;
  legMs[leg]    = max(max(ms, needed), 1UL);
  legRamp[leg]  = true;
}

// 命令を、待つところまで実行する
void stepProgram(unsigned long now) {
  for (uint8_t guard = 0; programRunning && guard < Z7_MAX_OPS * 2 && (long)(now - programWaitUntil) >= 0; guard++) {
    if (programPc >= program.count) {
      if (!program.loop) {  // 1回だけ：最後の状態のまま（揺らしは止めて初期角度へ）
        programRunning = false;
        if (program.body) stopBodyDrive();
        break;
      }
      programPc = 0;
    }
    const Z7Op &op = program.ops[programPc++];
    if (op.type == 'D') {
      programWaitUntil += op.ms;
      if ((long)(now - programWaitUntil) > 1000) programWaitUntil = now;  // 大きく遅れたら追いかけない
      continue;
    }
    if (op.type == 'B') {  // ボディの角度（揺らしの範囲に収める。S 付きの揺らし中は揺らしを優先）
      if (!bodyDrive) {
        startBodyMove(constrain((float)op.value, bodyMinusEnd(), bodyPlusEnd()), op.ms);
        programBodyMoved = true;
      }
      continue;
    }
    for (int page = 0; page < N; page++) {
      if (op.servo >= 0 && op.servo != page) continue;
      int leg = PAGE_TO_LEG[page];
      if (op.type == 'W') programWheel[leg] = constrain(op.value, -100, 100);
      else startLegRamp(leg, op.value, op.ms, now);
    }
  }
}

// 脚を少しずつ動かし、タイヤ（同期分＋「車輪」の分）を出力する（UPDATE_MS ごと）
void updateProgram(unsigned long now) {
  stepProgram(now);
  bool turning = false;
  for (int i = 0; i < N; i++) {
    float dps = programWheelDps(i);
    if (legRamp[i]) {
      unsigned long elapsed = now - legStart[i];
      float p = elapsed >= legMs[i] ? 1.0 : (float)elapsed / legMs[i];
      currentAngle[i] = legFrom[i] + (legTo[i] - legFrom[i]) * p;
      setAxle(i, currentAngle[i]);
      if (p >= 1.0) legRamp[i] = false;
      else if (programTireSync) {
        float axleDps = (legTo[i] - legFrom[i]) * 1000.0 / legMs[i];
        float theta   = (currentAngle[i] - axleDownAngle[i]) * DEG_TO_RAD;
        dps += -(ARM_LENGTH_MM / TIRE_RADIUS_MM * cos(theta) * groundGain + armGain) * axleDps;
      }
    }
    syncDps[i] = dps;
    if (fabs(dps) >= 1.0) turning = true;
  }
  if (!turning) { if (!tiresIdle) stopTires(); return; }
  tiresIdle = false;
  for (int i = 0; i < N; i++) setTireDps(i, syncDps[i]);
}

// 動作コードの実行を終える（ほかの動作へ切り替えるとき・停止するとき）。脚は今の角度のまま
//   B でボディを動かしていたら、ボディは初期角度へ戻す（ほかの揺らしが動かしているときはそちらに任せる）
void endProgram() {
  programRunning = false;
  for (int i = 0; i < N; i++) { legRamp[i] = false; programWheel[i] = 0; syncDps[i] = 0; }
  if (programBodyMoved) {
    programBodyMoved = false;
    if (!bodyOn && !bodySync && !bodyDrive) startBodyMove(bodyInitial, bodySpeedTime(bodyInitial));
  }
}

// ========================================
// キー入力
// ========================================

void startTireTest() {
  if (mode != 'n' || moving || driving()) {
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

  // 前進・後退を止めたら、af・ar の揺らしも止める
  if (driveDir == 0) stopBodyDrive();
}

// af・ar：前進・後退しながらボディを揺らす（同じキーをもう一度押すと停止）
void driveWithBody(int dir) {
  // 同じ向きで揺らし中なら、停止する
  if (driveDir == dir && bodyDrive) {
    toggleDrive(dir);  // 停止（揺らしも止まる）
    return;
  }

  if (driveDir != dir) toggleDrive(dir);  // その向きで走り出す

  // aw・ab・as・az で揺らしている間は、そちらを優先する
  if (!bodySync && !bodyDrive) startBodyDrive();

  Serial.println(dir == 1 ? F("START af") : F("START ar"));
}

void handleKey(char key);                  // 後ろで定義
void handleMode(char key, bool withBody);  // 後ろで定義

// 受信した1文字を処理する（矢印キーのエスケープシーケンスもここで読む）
void readInput(char c) {
  // a のあとに w・b・s・z・k・j・v・h が来たら、ボディ付きの動作（aw・ab・as・az・ak・aj・av・ah）
  if (pendingA) {
    pendingA = false;
    if (c == 'w' || c == 'b' || c == 's' || c == 'z' || c == 'k' || c == 'j' || c == 'v' || c == 'h') {
      handleMode(c, true);
      return;
    }
    if (c == 'f') { driveWithBody(1);  return; }  // af
    if (c == 'r') { driveWithBody(-1); return; }  // ar
    toggleBody();  // それ以外なら a 単独として扱い、この文字も続けて処理する
  }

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

  // ボディ揺らし（矢印キーの 'A' は上で処理済みなので、ここに来るのはキーの a・A だけ）
  // 次の文字を待って、aw・ab・as・az か a 単独かを決める
  if (c == 'A' || c == 'a') {
    pendingA = true;
    pendingATime = millis();
    return;
  }

  handleKey(c);
}

// 実行中の動作を止めて、初期姿勢へ戻る（キー操作とブラウザの STOP で共通）
void stopMode() {
  char key = mode;
  mode = 'n';
  if (key == 'p') endProgram();  // 脚は今の角度から、下の初期姿勢へ戻る
  if (key == 's') {
    // sキーは傾くときと同じ速さで、ゆっくり初期姿勢へ戻る
    startAxleMove(initialAngle, leanTime(initialAngle), sTireSync, 0, 1.0);
  } else if (key == 'z') {
    // zキーも同じ速さで戻る（タイヤは回さない）
    startAxleMove(initialAngle, leanTime(initialAngle), false, 0, 1.0);
  } else if (key == 'h') {
    // hキーは挙げるときと同じ速さで脚を下ろす（挙げた脚のタイヤだけ回す）
    raiseMove(initialAngle);
  } else {
    startAxleMove(initialAngle, resetTime, true, 0, 1.0);
  }

  // ボディも、車軸と同じ時間で初期角度に戻す
  if (bodySync) {
    bodySync = false;
    startBodyMove(bodyInitial, moveDuration);
  }

  Serial.println(F("STOP"));
}

// ボディの扱いを切り替える（withBody：true なら車軸の動きに合わせて揺らす）
void useBody(bool withBody) {
  if (withBody) {
    bodyOn    = false;  // a キーの単独往復は止めて、車軸に合わせる
    bodyDrive = false;  // af・ar の揺らしも、車軸に合わせる動きに切り替える
    bodySync  = true;
  } else if (bodySync) {
    bodySync = false;  // ボディなしの動作に切り替えたら、ボディは初期角度へ戻す
    startBodyMove(bodyInitial, bodySpeedTime(bodyInitial));
  }
}

// 動作を開始する（別の動作中なら、そのまま切り替える）
void startMode(char key, bool withBody) {
  if (mode == 'p') endProgram();
  useBody(withBody);

  mode = key;
  firstPose = key != 'h';  // h キーは、挙げる前に支える脚を前へ出す姿勢から
  applyPose();
  poseStartTime = moveStartTime;

  Serial.print(F("START "));
  if (withBody) Serial.print('a');
  Serial.println(key);
}

void handleKey(char key) {
  if (key == 't') {
    startTireTest();
    return;
  }

  // 改行や、割り当てていない文字は無視する
  if (key != 'w' && key != 'b' && key != 's' && key != 'z' && key != 'k' && key != 'j' && key != 'v' && key != 'h') {
    return;
  }

  handleMode(key, false);
}

// w・b・s・z・k・j・v・h（withBody：true なら aw・ab・as・az・ak・aj・av・ah）の開始／停止
void handleMode(char key, bool withBody) {
  modeTempo = 1.0;  // キー操作は設定どおりの速さ
  // 実行中と同じキーなら、停止して初期姿勢に戻る（タイヤも同期させる）
  if (mode == key) {
    stopMode();
    return;
  }

  // 別のキーなら、その動作の最初の姿勢へ移動する
  startMode(key, withBody);
}

// ========================================
// ブラウザからの命令（z7_link.h から呼ばれる）
// ========================================

// ブラウザの「モード a」で始めたボディだけの往復を止め、初期角度へ戻す（Tera Term の a キーの往復も同じ扱い）
void stopBodyOnly() {
  if (!bodyOn) return;
  bodyOn = false;
  startBodyMove(bodyInitial, bodySpeedTime(bodyInitial));
}

// 「モード a」を受けたとき：脚は初期姿勢へ戻して止め、ボディだけを a キーと同じように往復させる
//   すでにボディだけで揺らしていれば、そのまま続ける
void z7StartBodyOnly(int tempo) {
  if (mode != 'n') stopMode();  // 脚は初期姿勢へ（車軸に合わせた揺らしも止まる）
  stopBodyDrive();
  modeTempo = tempo / 100.0;  // 揺らし中なら、次の往復から新しい速さ
  if (bodyOn) return;
  bodyOn = true;
  startBodyMove(bodyPlusEnd(), bodySpeedTime(bodyPlusEnd()));  // まず + 側へ
  Serial.println(F("BODY START"));
}

// 「モード b」「モード ab」などを受けたとき（withBody：a 付きならボディも揺らす）
//   同じモードが実行中なら止めない。揺らしの有無だけ違うときは、車軸の動きを続けたまま切り替える
void z7StartMode(char key, bool withBody, int tempo) {
  stopBodyOnly();  // 「モード a」の揺らしは止める（a 付きなら、このあと車軸に合わせて揺らし直す）
  stopBodyDrive();  // 「揺らし」付きの動作コードの揺らしも止める
  modeTempo = tempo / 100.0;  // 同じモードの実行中なら、次の姿勢から新しい速さ
  if (mode == key) {
    if (withBody != bodySync) {
      useBody(withBody);  // 揺らしは次の姿勢から車軸に合わせて始まる
      Serial.println(withBody ? F("BODY SYNC") : F("BODY OFF"));
    }
    return;
  }
  startMode(key, withBody);
}

// 動作コードを受けたとき（DEF で覚えたもの、または RUN に付いてきたもの）。同じコマンドでも最初から始める
//   S 付き（ブラウザの「揺らし」）なら、af・ar と同じリズムでボディを揺らし続ける（揺らし付きの動作コードどうしの
//   切り替えでは、揺らしを途切れさせない）。S なしならボディは初期角度へ戻す
//   版13：くり返す動作コードは、最初の「待つ」までに動かさない脚を、1回分の終わりの角度へそろえてから始める
//   （startProgramPose）。前のコマンドの姿勢（伸び上がったまま・すぼんだままなど）を次の動きへ引きずらない
const unsigned long START_POSE_MS = 250;  // ブラウザの motion.js START_POSE_MS と同じ

// その脚の1回分の終わりの角度＝動作コードの中のその脚の最後の角度。一度も動かさない脚は初期姿勢。
// 最初の「待つ」より前に動かす脚は、動作コードがすぐ動かすのでそのまま。1回だけの動作コード（ゲームの座りこみ・
// 入力待ちなど）は、今の姿勢から続けることがあるのでそろえない
void startProgramPose(unsigned long now) {
  if (!program.loop) return;
  bool early[N] = {false, false, false, false};
  float target[N];
  for (int page = 0; page < N; page++) target[page] = initialAngle[PAGE_TO_LEG[page]];
  bool waited = false;
  for (uint8_t i = 0; i < program.count; i++) {
    const Z7Op &op = program.ops[i];
    if (op.type == 'D') { waited = true; continue; }
    if (op.type != 'A') continue;
    for (int page = 0; page < N; page++) {
      if (op.servo >= 0 && op.servo != page) continue;
      if (!waited) early[page] = true;
      target[page] = op.value;
    }
  }
  for (int page = 0; page < N; page++) {
    int leg = PAGE_TO_LEG[page];
    if (!early[page] && fabs(currentAngle[leg] - target[page]) >= 0.5) startLegRamp(leg, target[page], START_POSE_MS, now);
  }
}

void z7StartProgram(const Z7Program &next) {
  stopBodyOnly();
  useBody(false);  // 車軸に合わせた揺らし（ab など）は止める
  if (next.body) { if (!bodyDrive) startBodyDrive(); }
  else stopBodyDrive();
  endProgram();
  moving = false;  // モードや停止の移動の途中なら、そこで止めて今の角度から始める
  program = next;
  programPc = 0;
  programRunning = true;
  programWaitUntil = millis();
  mode = 'p';
  startProgramPose(programWaitUntil);
  Serial.print(F("START program "));
  Serial.println(program.count);
}

// 手動操作（DRIVE）：タイヤだけで走る。forward ＋ が前、turn ＋ が右回り（左のタイヤを前へ、右を後ろへ）
//   走り始めるとき、ほかの動作（モード・動作コード）は止めて初期姿勢へ戻す
void z7Drive(int forward, int turn) {
  if ((forward != 0 || turn != 0) && mode != 'n') stopMode();
  driveDir = 0;  // ↑↓キーの前進・後退は手動操作に置き換える
  stopBodyDrive();
  for (int i = 0; i < N; i++) {
    bool left = (i == 2 || i == 3);  // 左前・左後
    manualWheel[i] = constrain(forward + (left ? turn : -turn), -100, 100);
  }
}

// STOP を受けたとき、または通信が1秒途切れたとき：前進・後退、回転テスト、ボディの揺らしも止める
void z7Stop() {
  if (driveDir != 0) { driveDir = 0; Serial.println(F("DRIVE STOP")); }
  for (int i = 0; i < N; i++) manualWheel[i] = 0;
  stopBodyDrive();
  if (tireTest) { tireTest = false; stopTires(); }
  if (mode != 'n') stopMode();
  pendingA = false;
  if (bodyOn) {
    bodyOn = false;
    startBodyMove(bodyInitial, bodySpeedTime(bodyInitial));
    Serial.println(F("BODY STOP"));
  }
}

// Tera Term などからのキー操作
void z7Key(char c) {
  readInput(c);
}

// Wi-Fi での書き込みが始まるとき（z7_ota.h から呼ばれる）
//   書き込み中は loop() が止まり、PCA9685 は最後のパルスを出し続ける。
//   タイヤが回り続けないようパルスを止め、車軸とボディは今の角度で止める
void z7OtaStart() {
  driveDir = 0;
  for (int i = 0; i < N; i++) manualWheel[i] = 0;
  tireTest = false;
  mode = 'n';
  moving = false;
  endProgram();
  bodyOn = bodySync = bodyDrive = bodyMoving = false;
  pendingA = false;
  z7Remote = false;
  stopTires();
}

// ========================================
// 起動時の設定
// ========================================

void setup() {
  Serial.begin(115200);  // ブラウザと同じ速さ（Tera Term も 115200bps に）
#if defined(ESP32) && ARDUINO_USB_CDC_ON_BOOT
  Serial.setTxTimeoutMs(0);  // USB を抜いて電池だけで動かすとき、表示の送信待ちで動きを止めない
  // 再起動のあと PC が USB をつなぎ直すまで最大1秒待つ（起動時の表示を取りこぼさないように）
  for (unsigned long t = millis(); !Serial && millis() - t < 1000;) delay(10);
#endif

#if defined(ESP32)
  Wire.begin(I2C_SDA, I2C_SCL);  // pwm.begin() より先に、配線どおりのピンで I2C を始める
#endif
  pwm.begin();

  // PCA9685 が I2C で返事をするか（返事がなければ配線を表示する。動作はそのまま続ける）
  Wire.beginTransmission(0x40);
  if (Wire.endTransmission() != 0) {
    Serial.println(F("PCA9685 not found: check SDA(D4) SCL(D5) VCC(3V3) GND"));
  }

  pwm.setOscillatorFrequency(27000000);
  pwm.setPWMFreq(50);  // サーボ用に50Hz
  delay(10);

  stopTires();
  for (int i = 0; i < N; i++) {
    currentAngle[i] = initialAngle[i];
    setAxle(i, currentAngle[i]);
  }

  bodyAngle  = bodyInitial;
  bodyTarget = bodyInitial;
  setBody(bodyAngle);

  printResetReason();
  Serial.println(F("Ready"));
  Serial.println(F("w : START / STOP Diagonal Walk"));
  Serial.println(F("b : START / STOP Up and Down"));
  Serial.println(F("s : START / STOP Lean (Zero Gravity)"));
  Serial.println(F("z : START / STOP Lean (axle only)"));
  Serial.println(F("k : START / STOP Diagonal Walk, stepping forward"));
  Serial.println(F("j : START / STOP Diagonal Walk, quicker legs, gentler tires"));
  Serial.println(F("v : START / STOP Diagonal Walk, stepping backward"));
  Serial.println(F("h : START / STOP Raise Right-Front Leg"));
  Serial.println(F("t : Tire test (1 turn)"));
  Serial.println(F("a : START / STOP Body Swing"));
  Serial.println(F("aw / ab / as / az / ak / aj / av / ah : START / STOP with Body Swing"));
  Serial.println(F("af / ar : FORWARD / BACKWARD with Body Swing"));
  Serial.println(F("Up   (or f) : FORWARD / STOP"));
  Serial.println(F("Down (or r) : BACKWARD / STOP"));
  z7OtaBegin();  // Wi-Fi への接続を始める（待たない）
  z7Begin();  // ブラウザへ「READY axle_ver2 12」を知らせる
}

// 実行中の動作の、姿勢を切り替える間隔（ミリ秒）。停止中・動作コード中は 0
unsigned long poseInterval() {
  switch (mode) {
    case 'w': return tempoMs(intervalW);
    case 'b': return tempoMs(intervalB);
    case 's': return moveDuration + tempoMs(holdTimeS);  // 傾き終わってから holdTimeS 止まる
    case 'z': return moveDuration + tempoMs(holdTimeS);
    case 'k': return moveDuration + tempoMs(walkK.holdTime);  // 1歩ごとに少し止まる
    case 'j': return moveDuration + tempoMs(walkJ.holdTime);
    case 'v': return moveDuration + tempoMs(walkV.holdTime);
    case 'h': return moveDuration + tempoMs(holdTimeH);  // 挙げきって・下ろしきってから止まる
    default:  return 0;
  }
}

// 起動したとき、前回なぜ止まったかを表示する（電圧不足なら RESET brownout）
void printResetReason() {
#if defined(ESP32)
  const char *why;
  switch (esp_reset_reason()) {
    case ESP_RST_POWERON:  why = "power on";  break;
    case ESP_RST_BROWNOUT: why = "brownout (power too low: battery or servo current)"; break;
    case ESP_RST_SW:       why = "software (upload or restart)"; break;
    case ESP_RST_PANIC:    why = "panic (crash)"; break;
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT:      why = "watchdog"; break;
    case ESP_RST_EXT:      why = "reset button"; break;
    case ESP_RST_USB:      why = "usb"; break;
    default:               why = "other"; break;
  }
  Serial.print(F("RESET "));
  Serial.println(why);
#endif
}

// ========================================
// メイン処理
// ========================================

void loop() {
  // キー操作とブラウザの命令を読む（キーは z7Key → readInput へ渡される）
  z7Poll();
  z7OtaPoll();  // Wi-Fi での書き込みの要求を受け付ける

  unsigned long now = millis();

  // a だけ押して、次のキーが来なかったら a 単独（ボディの往復）として扱う
  if (pendingA && now - pendingATime >= A_KEY_WAIT_MS) {
    pendingA = false;
    toggleBody();
  }

  // 一定間隔で、車軸の移動とタイヤ（同期分＋前進・後退分）とボディを更新する
  if (now - lastUpdateTime >= UPDATE_MS) {
    lastUpdateTime = now;
    if (mode == 'p') updateProgram(now); else updateMotion(now);
    outputTires();
    updateBody(now);
  }

  // タイヤ回転テストの終了
  if (tireTest && (long)(now - tireTestEnd) >= 0) {
    stopTires();
    tireTest = false;
    Serial.println(F("TIRE TEST END"));
  }

  // 実行中の動作に合わせて、姿勢の切り替え間隔を選ぶ
  unsigned long interval = poseInterval();
  if (interval == 0) return;  // 停止中は次のキー入力を待つ

  // 移動が自動で延びた場合は、移動が終わるまで次の姿勢に切り替えない
  unsigned long waitTime = max(interval, moveDuration);

  if (now - poseStartTime >= waitTime) {
    firstPose = !firstPose;
    applyPose();
    poseStartTime = moveStartTime;
  }
}
