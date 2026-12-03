#pragma once
// ************************************************************
//  z7_link.h：axle_ver2 をブラウザ（Guitar Motion Lab）から動かすための受信部
//
//  ブラウザは servo_runner と同じ形式で送ってきます（115200bps、1行1命令）。
//    HELLO                  → READY axle_ver2 1
//    RUN <A-H> <0|1> M<キー> → OK RUN <A-H> 1   （キー b / w / s / z のモードを開始。別のモード中なら切り替え）
//    STOP                   → OK STOP
//    HB                     300ミリ秒ごとの生存確認（返事なし）
//  ブラウザから開始したモードは、1秒間なにも届かなければ停止します（WD STOP）。
//
//  どのコマンド（A〜H）にどのモードを割り当てるかは、ブラウザの「05 コマンドの動作」で
//  「モード b」のように書いて決めます。スケッチを書き直す必要はありません。
//
//  Tera Term からのキー操作（w b s z t f r ↑↓）は今までどおり使えます：
//  小文字や矢印キーは z7Key() にそのまま渡し、大文字で始まる行だけをブラウザの命令として読みます。
//
//  ★ スケッチ側で次の3つの関数を用意してください（axle_ver2.ino の例は docs/servo.md）。
// ************************************************************

void z7StartMode(char key);  // キー（'b' 'w' 's' 'z'）のモードを開始する。別のモード中なら切り替える
void z7Stop();               // モードと前進・後退を止め、初期姿勢へ戻す
void z7Key(char c);          // 今までの1文字キー操作の処理

const char Z7_MODES[] = "bwsz";          // ブラウザから受け付けるモード（増やすときは motion.js の MODES にも追加）
const unsigned long Z7_WATCHDOG_MS = 1000;

static char z7Line[64];
static uint8_t z7Len = 0;
static bool z7InLine = false, z7Overflow = false, z7Remote = false;
static uint8_t z7Esc = 0;                 // 矢印キー ESC [ A の途中か
static unsigned long z7LastLine = 0;

static void z7HandleRun(char *rest) {
  // rest = "<A-H> <0|1> M<key>"
  char *save = nullptr;
  char *cmd = strtok_r(rest, " ", &save), *loopText = strtok_r(nullptr, " ", &save);
  char *token = strtok_r(nullptr, " ", &save), *extra = strtok_r(nullptr, " ", &save);
  if (!cmd || strlen(cmd) != 1 || cmd[0] < 'A' || cmd[0] > 'H' || !loopText) { Serial.println(F("ERR RUN format")); return; }
  if (!token || extra || token[0] != 'M' || strlen(token) != 2 || !strchr(Z7_MODES, token[1])) {
    Serial.println(F("ERR axle_ver2 runs only one line: mode b / w / s / z"));
    return;
  }
  z7StartMode(token[1]);
  z7Remote = true;
  Serial.print(F("OK RUN ")); Serial.print(cmd[0]); Serial.println(F(" 1"));
}

static void z7HandleLine(char *line) {
  z7LastLine = millis();
  if (!strcmp(line, "HB")) return;
  if (!strcmp(line, "HELLO")) { Serial.println(F("READY axle_ver2 1")); return; }
  if (!strcmp(line, "STOP")) { z7Stop(); z7Remote = false; Serial.println(F("OK STOP")); return; }
  if (!strncmp(line, "RUN ", 4)) { z7HandleRun(line + 4); return; }
  Serial.println(F("ERR unknown"));
}

// setup() の最後で呼ぶ
void z7Begin() {
  Serial.println(F("READY axle_ver2 1"));
  z7LastLine = millis();
}

// loop() の中で、今まで Serial.read() でキーを読んでいた部分の代わりに呼ぶ
void z7Poll() {
  while (Serial.available()) {
    char c = Serial.read();
    if (!z7InLine) {
      // 矢印キー（ESC [ A / ESC O A など）の 'O' 'A' 'B' はブラウザの命令ではなくキー操作
      if (c == 27) z7Esc = 1;
      else if (z7Esc == 1 && (c == '[' || c == 'O')) z7Esc = 2;
      else if (z7Esc == 2) z7Esc = 0;
      else if (c >= 'A' && c <= 'Z') { z7InLine = true; z7Len = 0; z7Overflow = false; }
      else z7Esc = 0;
      if (!z7InLine) { if (c != '\r' && c != '\n') z7Key(c); continue; }
    }
    if (c == '\r') continue;
    if (c == '\n') {
      z7Line[z7Len] = 0;
      if (z7Overflow) Serial.println(F("ERR line too long")); else z7HandleLine(z7Line);
      z7InLine = false;
    } else if (z7Len < sizeof(z7Line) - 1) z7Line[z7Len++] = c;
    else z7Overflow = true;
  }
  if (z7Remote && millis() - z7LastLine > Z7_WATCHDOG_MS) {
    z7Stop(); z7Remote = false;
    Serial.println(F("WD STOP"));
  }
}
