#pragma once
// ************************************************************
//  z7_link.h：axle_ver2 をブラウザ（Guitar Motion Lab）から動かすための受信部
//
//  ブラウザは servo_runner と同じ形式で送ってきます（1行1命令）。
//    HELLO                  → READY axle_ver2 13  （2 ＝ ボディ揺らし、3 ＝ k キー（歩いて前進）、4 ＝ j キーとコマンド I〜Z、5 ＝ v キー（歩いて後退）、6 ＝ h キー（片手を挙げる）、7 ＝ 動作コード（角度・車輪・待つ）、8 ＝ DRIVE（WASD の手動操作）、9 ＝ モード a（ボディ揺らしだけ）、10 ＝ 動作コードの揺らし（S）、11 ＝ 名前のコマンド（Hype_01 など）とモードの速さ、12 ＝ 動作コードのボディの角度（B）、13 ＝ くり返す動作コードを始めるとき脚を1回分の終わりの姿勢へそろえる版）
//    <名前> はコマンドの名前（英数字と _ で15文字まで。ブラウザは Hype_01・HypeUp_01・Chill_01・ChillUp_01・Groove_01・GrooveUp_01 など）
//    RUN <名前> <0|1> M<キー>[:<速さ>] → OK RUN <名前> 1   （キー b / w / s / z / k / j / v / h のモードを開始。別のモード中なら切り替え）
//                              キーの前に a を付けると（Mab など）ボディも揺らす。キー操作の ab と同じ
//                              :<速さ> は 25〜300（％。100 がスケッチの設定どおり、150 で 1.5 倍の速さ。Mab:150 など）
//    動作コード（servo_runner と同じ書き方。サーボ番号はブラウザの 1 左前・2 右前・3 左後・4 右後）
//      A<n|*>:<角度>[:<ミリ秒>]  脚を角度へ動かす（待たずに次へ）  W<n|*>:<速さ -100〜100>  タイヤ  D<ミリ秒>  待つ
//      B<角度>[:<ミリ秒>]  ボディ揺らしのサーボを角度へ動かす（待たずに次へ。bodyMinusEnd〜bodyPlusEnd に収める。S とは一緒に使わない）
//      S（<0|1> のすぐ後）  動作コードの間ずっとボディを揺らす（ブラウザの「揺らし」。af・ar と同じリズム。命令の数には入れない）
//    DEF <名前> <0|1> <動作コード…> → OK DEF <名前> <命令の数>   （覚えるだけで動かさない。ESP32 のみ。Z7_MAX_PROGRAMS 個まで）
//    RUN <名前>                       → OK RUN <名前> <命令の数>   （DEF で覚えた動作コードを開始。短い1行なので Bluetooth でも速い）
//    RUN <名前> <0|1> <動作コード…> → OK RUN <名前> <命令の数>   （その場で開始。ESP32 では同時に覚える）
//    DRIVE <前後> <旋回>     → OK DRIVE   （手動操作。タイヤだけで走る。前後 -100〜100（＋が前）、旋回 -100〜100（＋が右回り）。
//                              W＋D のように両方なら曲がりながら進む。0 0 で止まる。実行中の動作は止めて初期姿勢へ戻す）
//    STOP                   → OK STOP
//    HB                     300ミリ秒ごとの生存確認（返事なし）
//  ブラウザから開始したモードは、1秒間なにも届かなければ停止します（WD STOP）。
//
//  つなぎ方
//    Arduino Uno：USBシリアル（115200bps）だけ
//    ESP32（XIAO ESP32-C3 など。arduino-esp32 4.x）：USBシリアル ＋ Bluetooth（BLE）
//      BLE は Nordic UART（BLEStream）。名前は Z7_BLE_NAME（初期値 Z7-axle）。
//      ブラウザの「Bluetoothで接続」から、ケーブルなしで同じ命令を送れます。
//      Bluetooth が切れたときは、ブラウザから開始したモードをすぐ止めます（BT STOP）。
//      返事は USB と Bluetooth の両方へ送ります。
//
//  どのコマンドにどのモードを割り当てるかは、ブラウザの「05 コマンドの動作」で
//  「モード b」「モード ab 150」のように書いて決めます。スケッチを書き直す必要はありません。
//
//  Tera Term からのキー操作（w b s z t f r a ↑↓）は今までどおり使えます：
//  ブラウザの命令（HELLO・HB・RUN・STOP）の頭文字 H・R・S で始まる行だけを命令として読み、
//  それ以外の文字（小文字・矢印キー・a の代わりの A など）は z7Key() にそのまま渡します。
//
//  ★ スケッチ側で次の3つの関数を用意してください（axle_ver2.ino の例は docs/servo.md）。
// ************************************************************

// キー（'b' 'w' 's' 'z' 'k' 'j' 'v' 'h'）のモードを開始する。別のモード中なら切り替える
//   withBody：ボディも揺らす（Mab など a 付き）。tempo：速さ（％。100 がスケッチの設定どおり）
void z7StartMode(char key, bool withBody, int tempo);
void z7StartBodyOnly(int tempo);  // 「モード a」：脚は初期姿勢のまま、ボディだけを揺らす
void z7Stop();               // モードと前進・後退を止め、初期姿勢へ戻す
void z7Key(char c);          // 今までの1文字キー操作の処理

// 動作コードの1命令。type：'A' 脚の角度、'W' タイヤの速さ、'D' 待つ、'B' ボディの角度。servo：ブラウザの番号 0〜3（1 左前、2 右前、3 左後、4 右後）、-1 は全部
struct Z7Op { char type; int8_t servo; int16_t value; uint16_t ms; };
const uint8_t Z7_MAX_OPS = 24;  // ブラウザの motion.js MAX_OPS と同じ
struct Z7Program { uint8_t count; bool loop; bool body; Z7Op ops[Z7_MAX_OPS]; };  // body：S 付き（ボディを揺らす）
void z7StartProgram(const Z7Program &program);  // 動作コードを開始する（別の動作中なら切り替える）
void z7Drive(int forward, int turn);            // 手動操作（DRIVE）。forward・turn は -100〜100、0 0 で止める

const char Z7_MODES[] = "bwszkjvh";          // ブラウザから受け付けるモード（増やすときは motion.js の MODES にも追加）
const char Z7_LINE_START[] = "DHRS";     // ブラウザの命令の頭文字（DEF・HELLO・HB・RUN・STOP）
#define Z7_READY "READY axle_ver2 13"     // 版を上げたら motion.js の FIRMWARE と check_sketch.py も確認
const uint8_t Z7_NAME_MAX = 15;           // コマンドの名前の長さ（英数字と _）
const unsigned long Z7_WATCHDOG_MS = 1000;

// 1つの入力（USB または Bluetooth）ごとの、行の読み取り状態
struct Z7Input {
  char line[320];  // 動作コードの1行（ブラウザの MAX_LINE 300 文字）が入る長さ
  uint16_t len;
  bool inLine, overflow;
  uint8_t esc;  // 矢印キー ESC [ A の途中か
};
static Z7Input z7Usb = {};
static bool z7Remote = false;
static unsigned long z7LastLine = 0;

// ---------- 返事の送り先 ----------
#if defined(ESP32)

#include <BLE.h>  // arduino-esp32 4.x の BLE ライブラリ（BLEStream ＝ Nordic UART）

#define Z7_BLE_NAME "Z7-axle"  // ブラウザの接続画面に出る名前

static Z7Input z7Ble = {};
// DEF で覚えた動作コード（名前ごと）。ブラウザのコマンドは 65 個。name が空の枠は空き
const uint8_t Z7_MAX_PROGRAMS = 96;
struct Z7Slot { char name[Z7_NAME_MAX + 1]; Z7Program program; };
static Z7Slot z7Slots[Z7_MAX_PROGRAMS];
// 名前の枠（create なら、なければ空きの枠を使う）。見つからない・空きがないときは nullptr
static Z7Slot *z7Slot(const char *name, bool create) {
  Z7Slot *free = nullptr;
  for (Z7Slot &slot : z7Slots) {
    if (!strcmp(slot.name, name)) return &slot;
    if (!free && !slot.name[0]) free = &slot;
  }
  if (!create || !free) return nullptr;
  strcpy(free->name, name);
  return free;
}
static BLEStream z7BleSerial(512);         // Nordic UART（6e400001-…）。受信は loop() で読む
static volatile bool z7BleLost = false;    // Bluetooth が切れた（BLE のタスクから知らせる）

// 1行を Bluetooth へ送る（BLEStream が MTU に合わせて分けて送る）
static void z7BleSend(const char *s) {
  if (!z7BleSerial.isConnected()) return;
  char buf[80];
  size_t n = snprintf(buf, sizeof(buf), "%s\n", s);
  if (n >= sizeof(buf)) { n = sizeof(buf) - 1; buf[n - 1] = '\n'; }
  z7BleSerial.write((const uint8_t *)buf, n);
}

static void z7BleBegin() {
  z7BleSerial.onDisconnect([](const BLEConnInfo &, uint8_t) { z7BleLost = true; });
  BTStatus status = z7BleSerial.begin(Z7_BLE_NAME);  // 切れたあとは自動で次の接続を待つ
  if (!status) {
    Serial.print("BLE failed: ");
    Serial.println(status.toString());
    return;
  }
  Serial.println("BLE ready: " Z7_BLE_NAME);
}

static void z7Out(const char *s) { Serial.println(s); z7BleSend(s); }
#define Z7_SAY(text) z7Out(text)

#else

static void z7Out(const char *s) { Serial.println(s); }
#define Z7_SAY(text) Serial.println(F(text))  // Uno では文字列をRAMに置かない

#endif

// ---------- 命令の処理 ----------
static bool z7ParseInt(const char *s, long lo, long hi, long &out, const char **end) {
  char *e;
  out = strtol(s, &e, 10);
  if (e == s || out < lo || out > hi) return false;
  *end = e;
  return true;
}

// 動作コードの1語（A1:60:300・W*:50・D200・B70:300）を読む。書き方が違えば false（途中まで実行することはない）
static bool z7ParseOp(const char *t, Z7Op &op) {
  const char *p = t + 1;
  long v;
  op.servo = -1; op.ms = 0; op.value = 0;
  if (t[0] == 'D') {
    if (!z7ParseInt(p, 10, 10000, v, &p) || *p) return false;
    op.type = 'D'; op.ms = v;
    return true;
  }
  if (t[0] == 'B') {  // ボディの角度：B<角度>[:<ミリ秒>]
    if (!z7ParseInt(p, 0, 180, v, &p)) return false;
    op.type = 'B'; op.value = v;
    if (*p == ':') { p++; if (!z7ParseInt(p, 0, 5000, v, &p)) return false; op.ms = v; }
    return *p == 0;
  }
  if (t[0] != 'A' && t[0] != 'W') return false;
  op.type = t[0];
  if (*p == '*') p++;
  else { if (!z7ParseInt(p, 1, 4, v, &p)) return false; op.servo = v - 1; }
  if (*p++ != ':') return false;
  if (op.type == 'W') { if (!z7ParseInt(p, -100, 100, v, &p) || *p) return false; op.value = v; return true; }
  if (!z7ParseInt(p, 0, 180, v, &p)) return false;
  op.value = v;
  if (*p == ':') { p++; if (!z7ParseInt(p, 0, 5000, v, &p)) return false; op.ms = v; }
  return *p == 0;
}

// "<0|1> <語…>" の残りを program に読む（save は strtok_r の続き）。だめなら理由を返事して false
static bool z7ParseProgram(const char *loopText, char *&save, Z7Program &program) {
  if (!loopText || (strcmp(loopText, "0") && strcmp(loopText, "1"))) { Z7_SAY("ERR RUN format"); return false; }
  program.count = 0;
  program.body = false;
  uint32_t waitSum = 0;
  for (char *t = strtok_r(nullptr, " ", &save); t; t = strtok_r(nullptr, " ", &save)) {
    if (!strcmp(t, "S") && !program.count) { program.body = true; continue; }  // 揺らし（命令の前に1つだけ）
    if (program.count >= Z7_MAX_OPS) { Z7_SAY("ERR too many ops"); return false; }
    if (!z7ParseOp(t, program.ops[program.count])) { Z7_SAY("ERR token"); return false; }
    if (program.ops[program.count].type == 'D') waitSum += program.ops[program.count].ms;
    program.count++;
  }
  if (!program.count) { Z7_SAY("ERR empty program"); return false; }
  program.loop = loopText[0] == '1' && waitSum >= 50;  // 待ち時間のないくり返しは回さない
  return true;
}

static void z7Reply(const char *word, const char *name, int count) {
  char reply[40];
  snprintf(reply, sizeof(reply), "OK %s %s %d", word, name, count);
  z7Out(reply);
}

// コマンドの名前：英数字と _ で 1〜Z7_NAME_MAX 文字
static bool z7Name(const char *cmd) {
  if (!cmd || !cmd[0] || strlen(cmd) > Z7_NAME_MAX) return false;
  for (const char *c = cmd; *c; c++) if (!isalnum((unsigned char)*c) && *c != '_') return false;
  return true;
}

static void z7HandleRun(char *rest) {
  // rest = "<名前>"（DEF で覚えた動作コード）、"<名前> <0|1> M<key>[:<速さ>]"・"<名前> <0|1> Ma<key>[:<速さ>]"（モード）、
  //        または "<名前> <0|1> <動作コード…>"
  char *save = nullptr;
  char *cmd = strtok_r(rest, " ", &save), *loopText = strtok_r(nullptr, " ", &save);
  if (!z7Name(cmd)) { Z7_SAY("ERR RUN format"); return; }

  if (!loopText) {
#if defined(ESP32)
    const Z7Slot *stored = z7Slot(cmd, false);
    if (!stored || !stored->program.count) { Z7_SAY("ERR RUN not defined (send DEF first)"); return; }
    z7StartProgram(stored->program);
    z7Remote = true;
    z7Reply("RUN", cmd, stored->program.count);
#else
    Z7_SAY("ERR RUN format");
#endif
    return;
  }

  // モード：M の1語だけ
  char *peek = save;
  while (peek && *peek == ' ') peek++;
  if (peek && peek[0] == 'M') {
    char *token = strtok_r(nullptr, " ", &save), *extra = strtok_r(nullptr, " ", &save);
    long tempo = 100;
    char *colon = strchr(token, ':');
    if (colon) {  // M<key>:<速さ>
      const char *end;
      *colon = 0;
      if (!z7ParseInt(colon + 1, 25, 300, tempo, &end) || *end) { Z7_SAY("ERR mode speed: 25-300"); return; }
    }
    bool withBody = token[1] == 'a';
    char *key = token + (withBody ? 2 : 1);
    bool bodyOnly = withBody && key[0] == '\0';  // Ma：ボディ揺らしだけ
    if (extra || (!bodyOnly && (strlen(key) != 1 || !strchr(Z7_MODES, key[0])))) {
      Z7_SAY("ERR mode must be one line: b / w / s / z / k / j / v / h (a + key adds the body swing, a alone swings only the body)");
      return;
    }
    if (bodyOnly) z7StartBodyOnly(tempo);
    else z7StartMode(key[0], withBody, tempo);
    z7Remote = true;
    z7Reply("RUN", cmd, 1);
    return;
  }

  // 動作コード
  static Z7Program parsed;  // Uno のスタックに 150 バイトを置かない
  if (!z7ParseProgram(loopText, save, parsed)) return;
#if defined(ESP32)
  if (Z7Slot *slot = z7Slot(cmd, true)) slot->program = parsed;  // 空きがなければ覚えずに動かすだけ
#endif
  z7StartProgram(parsed);
  z7Remote = true;
  z7Reply("RUN", cmd, parsed.count);
}

// DEF：動作コードを覚えるだけ（動かさない）。ブラウザが接続したときと、動作コードを書き換えたときに送ってくる
static void z7HandleDef(char *rest) {
#if defined(ESP32)
  char *save = nullptr;
  char *cmd = strtok_r(rest, " ", &save), *loopText = strtok_r(nullptr, " ", &save);
  if (!z7Name(cmd)) { Z7_SAY("ERR DEF format"); return; }
  static Z7Program parsed;
  if (!z7ParseProgram(loopText, save, parsed)) return;
  Z7Slot *slot = z7Slot(cmd, true);
  if (!slot) { Z7_SAY("ERR DEF full"); return; }
  slot->program = parsed;
  z7Reply("DEF", cmd, parsed.count);
#else
  (void)rest;
  Z7_SAY("ERR DEF needs ESP32");  // Uno は覚える場所がないので、RUN に動作コードを付けて送る
#endif
}

// DRIVE <前後> <旋回>
static void z7HandleDrive(char *rest) {
  long forward, turn;
  const char *p = rest;
  if (!z7ParseInt(p, -100, 100, forward, &p) || *p++ != ' ' || !z7ParseInt(p, -100, 100, turn, &p) || *p) {
    Z7_SAY("ERR DRIVE format");
    return;
  }
  z7Drive(forward, turn);
  z7Remote = forward != 0 || turn != 0;  // 走っている間は、通信が1秒途切れたら止める
  Z7_SAY("OK DRIVE");
}

static void z7HandleLine(char *line) {
  z7LastLine = millis();
  if (!strcmp(line, "HB")) return;
  if (!strcmp(line, "HELLO")) { Z7_SAY(Z7_READY); return; }
  if (!strcmp(line, "STOP")) { z7Stop(); z7Remote = false; Z7_SAY("OK STOP"); return; }
  if (!strncmp(line, "RUN ", 4)) { z7HandleRun(line + 4); return; }
  if (!strncmp(line, "DEF ", 4)) { z7HandleDef(line + 4); return; }
  if (!strncmp(line, "DRIVE ", 6)) { z7HandleDrive(line + 6); return; }
  Z7_SAY("ERR unknown");
}

// 受信した1文字を処理する
static void z7Feed(Z7Input &in, char c) {
  if (!in.inLine) {
    // 矢印キー（ESC [ A / ESC O A など）の 'O' 'A' 'B' はブラウザの命令ではなくキー操作
    if (c == 27) in.esc = 1;
    else if (in.esc == 1 && (c == '[' || c == 'O')) in.esc = 2;
    else if (in.esc == 2) in.esc = 0;
    else if (c && strchr(Z7_LINE_START, c)) { in.inLine = true; in.len = 0; in.overflow = false; }
    else in.esc = 0;
    if (!in.inLine) { if (c != '\r' && c != '\n') z7Key(c); return; }
  }
  if (c == '\r') return;
  if (c == '\n') {
    in.line[in.len] = 0;
    if (in.overflow) Z7_SAY("ERR line too long"); else z7HandleLine(in.line);
    in.inLine = false;
  } else if (in.len < sizeof(in.line) - 1) in.line[in.len++] = c;
  else in.overflow = true;
}

// setup() の最後で呼ぶ
void z7Begin() {
#if defined(ESP32)
  z7BleBegin();
#endif
  Z7_SAY(Z7_READY);
  z7LastLine = millis();
}

// loop() の中で、今まで Serial.read() でキーを読んでいた部分の代わりに呼ぶ
void z7Poll() {
  while (Serial.available()) z7Feed(z7Usb, Serial.read());

#if defined(ESP32)
  while (z7BleSerial.available()) z7Feed(z7Ble, z7BleSerial.read());
  if (z7BleLost) {
    z7BleLost = false;
    z7Ble = {};  // 途中まで届いた行は捨てる
    if (z7Remote) { z7Stop(); z7Remote = false; Z7_SAY("BT STOP"); }
  }
#endif

  if (z7Remote && millis() - z7LastLine > Z7_WATCHDOG_MS) {
    z7Stop(); z7Remote = false;
    Z7_SAY("WD STOP");
  }
}
