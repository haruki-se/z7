#include <Wire.h>

// ************************************************************
//  i2c_scan：XIAO ESP32-C3 と PCA9685 の I2C 配線を確かめる（2秒ごとにくり返す）
//
//  1. XIAO の全ピン（D0〜D10）を、内部プルダウンで弱く GND へ引いて読む
//     PCA9685 の基板のプルアップ（VCC）につながっているピンは HIGH のまま残る
//     → 配線図どおりなら D4・D5 が HIGH。別のピンが HIGH なら、ソケットのずれや線の取り違え
//     ※ D9（BOOT ボタン）・D8 は XIAO の基板上でプルアップされているので、いつも HIGH
//  2. 配線図どおり（SDA＝D4、SCL＝D5）と逆向きで I2C の全アドレスを探す
//  3. 1 で HIGH になった D8・D9 以外のピンの組み合わせでも探す
//
//  PCA9685 は 0x40（ほかに全体呼び出し用の 0x70 も返事をする）
//  確かめ終わったら axle_ver2 を書き込み直す：python firmware/check_sketch.py --upload
// ************************************************************

struct Pin { int gpio; const char *name; };
const Pin PINS[] = {{D0, "D0"}, {D1, "D1"}, {D2, "D2"}, {D3, "D3"}, {D4, "D4"}, {D5, "D5"},
                    {D6, "D6"}, {D7, "D7"}, {D8, "D8"}, {D9, "D9"}, {D10, "D10"}};
const int NPINS = sizeof(PINS) / sizeof(PINS[0]);

int scan(int sda, int scl, const char *label) {
  Wire.end();
  Wire.begin(sda, scl);
  Wire.setClock(100000);
  Wire.setTimeOut(20);
  Serial.printf("scan %s:", label);
  int found = 0;
  for (uint8_t addr = 1; addr < 127; addr++) {
    Wire.beginTransmission(addr);
    if (Wire.endTransmission() == 0) {
      Serial.printf(" 0x%02X", addr);
      found++;
    }
  }
  Serial.println(found ? "" : " none");
  Wire.end();
  return found;
}

void report() {
  bool high[NPINS];
  Serial.print("pull-down test (HIGH = connected to a pull-up):");
  for (int i = 0; i < NPINS; i++) {
    pinMode(PINS[i].gpio, INPUT_PULLDOWN);
  }
  delay(5);
  for (int i = 0; i < NPINS; i++) {
    high[i] = digitalRead(PINS[i].gpio);
    Serial.printf(" %s=%s", PINS[i].name, high[i] ? "H" : "L");
    pinMode(PINS[i].gpio, INPUT);
  }
  Serial.println();

  scan(D4, D5, "SDA=D4 SCL=D5 (wiring diagram)");
  scan(D5, D4, "SDA=D5 SCL=D4 (swapped)");

  // D4・D5 以外で HIGH だったピン（D8・D9 は基板上のプルアップなので除く）の組み合わせ
  for (int a = 0; a < NPINS; a++) {
    for (int b = 0; b < NPINS; b++) {
      if (a == b || !high[a] || !high[b]) continue;
      if (PINS[a].gpio == D8 || PINS[a].gpio == D9 || PINS[b].gpio == D8 || PINS[b].gpio == D9) continue;
      if ((PINS[a].gpio == D4 && PINS[b].gpio == D5) || (PINS[a].gpio == D5 && PINS[b].gpio == D4)) continue;
      char label[24];
      snprintf(label, sizeof(label), "SDA=%s SCL=%s", PINS[a].name, PINS[b].name);
      scan(PINS[a].gpio, PINS[b].gpio, label);
    }
  }
  Serial.println("READY i2c_scan 1");
}

void setup() {
  Serial.begin(115200);
#if ARDUINO_USB_CDC_ON_BOOT
  Serial.setTxTimeoutMs(0);
  for (unsigned long t = millis(); !Serial && millis() - t < 1000;) delay(10);
#endif
  report();
}

void loop() {
  delay(2000);
  report();
}
