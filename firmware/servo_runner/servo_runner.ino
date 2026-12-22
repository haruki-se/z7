/* Guitar Motion Lab / servo_runner
 * Receives a command's 動作コード over USB serial (115200 baud) and runs it on
 * 4 angle servos (FS90MG, 脚/駆動軸) + 4 continuous-rotation servos (SG90HV, 車輪).
 *
 * Lines from the PC (one per line, '\n'):
 *   HELLO                                  -> "READY servo_runner 2"  (2 = command names)
 *   RUN <name> <loop 0|1> <tokens...>      -> "OK RUN <name> <ops>"  / "ERR <reason>"
 *       <name>: the command, letters, digits and _ (up to 15, e.g. Hype_01)
 *       A<n|*>:<deg>[:<ms>]  angle servo -> deg (0-180), linear ramp over ms, does not wait
 *       W<n|*>:<speed>       wheel servo speed -100..100 (+ = forward after WHEEL_INVERT)
 *       D<ms>                wait
 *   STOP                                   -> program ends, wheels stop, angles stay  -> "OK STOP"
 *   HB                                     heartbeat (no reply)
 * Safety: if no line arrives for WATCHDOG_MS, the program ends and the wheels stop ("WD STOP").
 *
 * WIRING (PCA9685): Arduino 5V->VCC, GND->GND, SDA->SDA (Uno/Nano A4), SCL->SCL (A5).
 *   Legs (FS90MG) ch0-3, wheels (SG90HV) ch4-7, in the order 1 左前, 2 右前, 3 左後, 4 右後.
 * POWER: feed the servos through the PCA9685 V+ terminal from a separate 5-6 V supply
 *   (3 A or more). Never from the Arduino 5V pin. All grounds must be common.
 */
#include <Arduino.h>
#include "op.h"

// ---------------- configuration ----------------
#ifndef USE_PCA9685
#define USE_PCA9685 0          // 0: servos on Arduino pins (needs the Servo library), 1: Adafruit PCA9685 board (I2C)
#endif
const uint8_t ANGLE_PINS[4] = {2, 3, 4, 5};   // used when USE_PCA9685 = 0. Order: 1 左前, 2 右前, 3 左後, 4 右後
const uint8_t WHEEL_PINS[4] = {6, 7, 8, 9};
// Only connected servos get a signal. Now: one FS90MG as leg 1 (左前) on D2. Set true as you add servos.
const bool ANGLE_ENABLED[4] = {true, false, false, false};
const bool WHEEL_ENABLED[4] = {false, false, false, false};
const uint8_t PCA9685_ADDRESS = 0x40;            // default address (A0-A5 jumpers open)
const uint32_t PCA9685_OSCILLATOR_HZ = 27000000;  // trim if pulse widths are off (typ. 23-27 MHz)
const uint8_t ANGLE_CHANNELS[4] = {0, 1, 2, 3};   // used when USE_PCA9685 = 1
const uint8_t WHEEL_CHANNELS[4] = {4, 5, 6, 7};
const uint8_t ANGLE_MIN[4] = {0, 0, 0, 0};       // mechanical limits per leg, degrees
const uint8_t ANGLE_MAX[4] = {180, 180, 180, 180};
const bool WHEEL_INVERT[4] = {false, true, false, true}; // right side mounted mirrored
const int WHEEL_STOP_US[4] = {1500, 1500, 1500, 1500};   // trim until each wheel stands still at speed 0
const int WHEEL_RANGE_US = 400;                          // pulse change at speed 100
const int ANGLE_MIN_US = 700, ANGLE_MAX_US = 2560;       // FS90MG pulse range for 0-180 deg (measured with sketch_nov27a)
const uint32_t WATCHDOG_MS = 1000;
// ------------------------------------------------

#if USE_PCA9685
#include <Wire.h>
#include <Adafruit_PWMServoDriver.h>
Adafruit_PWMServoDriver pca = Adafruit_PWMServoDriver(PCA9685_ADDRESS);
void writeUs(bool wheel, uint8_t i, int us) {
  if (!(wheel ? WHEEL_ENABLED[i] : ANGLE_ENABLED[i])) return;
  pca.writeMicroseconds(wheel ? WHEEL_CHANNELS[i] : ANGLE_CHANNELS[i], us);
}
#else
#if defined(ESP32)
#include <ESP32Servo.h>
#else
#include <Servo.h>
#endif
Servo angleServo[4], wheelServo[4];
void writeUs(bool wheel, uint8_t i, int us) {
  if (!(wheel ? WHEEL_ENABLED[i] : ANGLE_ENABLED[i])) return;
  (wheel ? wheelServo[i] : angleServo[i]).writeMicroseconds(us);
}
#endif

const uint8_t MAX_OPS = 24;
Op ops[MAX_OPS];
uint8_t opCount = 0, pc = 0;
bool running = false, looping = false;
char name[16] = "-";  // the command running ("-" when none)
uint32_t waitUntil = 0, lastLineAt = 0, totalWait = 0;

float angleNow[4] = {90, 90, 90, 90};
float rampFrom[4], rampTo[4];
uint32_t rampStart[4], rampMs[4];
bool ramping[4] = {false, false, false, false};
int wheelSpeed[4] = {0, 0, 0, 0};

void writeAngle(uint8_t i, float deg) {
  deg = constrain(deg, ANGLE_MIN[i], ANGLE_MAX[i]);
  angleNow[i] = deg;
  writeUs(false, i, ANGLE_MIN_US + (long)((ANGLE_MAX_US - ANGLE_MIN_US) * deg / 180.0f));
}
void writeWheel(uint8_t i, int speed) {
  speed = constrain(speed, -100, 100);
  wheelSpeed[i] = speed;
  int signedSpeed = WHEEL_INVERT[i] ? -speed : speed;
  writeUs(true, i, WHEEL_STOP_US[i] + (long)WHEEL_RANGE_US * signedSpeed / 100);
}
void stopWheels() { for (uint8_t i = 0; i < 4; i++) writeWheel(i, 0); }
void stopProgram() { running = false; opCount = 0; strcpy(name, "-"); stopWheels(); }

bool parseInt(const char *s, long lo, long hi, long &out, const char **end) {
  char *e; out = strtol(s, &e, 10);
  if (e == s || out < lo || out > hi) return false;
  *end = e; return true;
}
// Token -> Op. Returns false on any malformed token so a bad line never half-runs.
bool parseToken(const char *t, Op &op) {
  const char *p = t + 1; long v;
  op.servo = -1; op.ms = 0;
  if (t[0] == 'D') {
    if (!parseInt(p, 10, 10000, v, &p) || *p) return false;
    op.type = 'D'; op.ms = v; op.value = 0; return true;
  }
  if (t[0] != 'A' && t[0] != 'W') return false;
  op.type = t[0];
  if (*p == '*') p++;
  else { if (!parseInt(p, 1, 4, v, &p)) return false; op.servo = v - 1; }
  if (*p++ != ':') return false;
  if (op.type == 'W') { if (!parseInt(p, -100, 100, v, &p) || *p) return false; op.value = v; return true; }
  if (!parseInt(p, 0, 180, v, &p)) return false;
  op.value = v;
  if (*p == ':') { p++; if (!parseInt(p, 0, 5000, v, &p)) return false; op.ms = v; }
  return *p == 0;
}

void handleRun(char *rest) {
  char *save = nullptr;
  char *cmd = strtok_r(rest, " ", &save), *loopText = strtok_r(nullptr, " ", &save);
  bool named = cmd && cmd[0] && strlen(cmd) < sizeof(name);
  for (const char *c = cmd; named && *c; c++) named = isalnum((unsigned char)*c) || *c == '_';
  if (!named || !loopText || (strcmp(loopText, "0") && strcmp(loopText, "1"))) {
    Serial.println(F("ERR RUN format")); return;
  }
  Op parsed[MAX_OPS]; uint8_t count = 0; uint32_t waitSum = 0;
  for (char *t = strtok_r(nullptr, " ", &save); t; t = strtok_r(nullptr, " ", &save)) {
    if (count >= MAX_OPS) { Serial.println(F("ERR too many ops")); return; }
    if (!parseToken(t, parsed[count])) { Serial.print(F("ERR token ")); Serial.println(t); return; }
    if (parsed[count].type == 'D') waitSum += parsed[count].ms;
    count++;
  }
  memcpy(ops, parsed, sizeof(Op) * count);
  opCount = count; pc = 0; strcpy(name, cmd);
  looping = loopText[0] == '1' && waitSum >= 50;  // never spin a loop with no waiting
  totalWait = waitSum; running = true; waitUntil = millis();
  Serial.print(F("OK RUN ")); Serial.print(name); Serial.print(' '); Serial.println(count);
}

void handleLine(char *line) {
  lastLineAt = millis();
  if (!strcmp(line, "HB")) return;
  if (!strcmp(line, "HELLO")) { Serial.println(F("READY servo_runner 2")); return; }
  if (!strcmp(line, "STOP")) { stopProgram(); Serial.println(F("OK STOP")); return; }
  if (!strncmp(line, "RUN ", 4)) { handleRun(line + 4); return; }
  Serial.println(F("ERR unknown"));
}

void stepProgram(uint32_t now) {
  for (uint8_t guard = 0; running && guard < MAX_OPS * 2 && (int32_t)(now - waitUntil) >= 0; guard++) {
    if (pc >= opCount) {
      if (!looping) { running = false; break; }  // one-shot: keep last servo state
      pc = 0;
    }
    const Op &op = ops[pc++];
    if (op.type == 'D') { waitUntil += op.ms; if ((int32_t)(now - waitUntil) > 1000) waitUntil = now; continue; }
    for (uint8_t i = 0; i < 4; i++) {
      if (op.servo >= 0 && op.servo != i) continue;
      if (op.type == 'W') writeWheel(i, op.value);
      else if (op.ms == 0) { ramping[i] = false; writeAngle(i, op.value); }
      else { rampFrom[i] = angleNow[i]; rampTo[i] = op.value; rampStart[i] = waitUntil; rampMs[i] = op.ms; ramping[i] = true; }
    }
  }
}

void updateRamps(uint32_t now) {
  static uint32_t last = 0;
  if (now - last < 15) return;
  last = now;
  for (uint8_t i = 0; i < 4; i++) {
    if (!ramping[i]) continue;
    float p = (float)(now - rampStart[i]) / rampMs[i];
    if (p >= 1) { p = 1; ramping[i] = false; }
    writeAngle(i, rampFrom[i] + (rampTo[i] - rampFrom[i]) * p);
  }
}

void setup() {
  Serial.begin(115200);
#if USE_PCA9685
  Wire.begin();
  Wire.beginTransmission(PCA9685_ADDRESS);
  if (Wire.endTransmission() != 0) Serial.println(F("ERR PCA9685 not found (check SDA/SCL, VCC, address)"));
  pca.begin(); pca.setOscillatorFrequency(PCA9685_OSCILLATOR_HZ); pca.setPWMFreq(50); delay(10);
#else
  for (uint8_t i = 0; i < 4; i++) {
    if (ANGLE_ENABLED[i]) angleServo[i].attach(ANGLE_PINS[i], ANGLE_MIN_US, ANGLE_MAX_US);
    if (WHEEL_ENABLED[i]) wheelServo[i].attach(WHEEL_PINS[i]);
  }
#endif
  for (uint8_t i = 0; i < 4; i++) writeAngle(i, 90);
  stopWheels();
  Serial.println(F("READY servo_runner 2"));
}

void loop() {
  static char line[320];  // MAX_LINE 300 of the browser (motion.js)
  static uint16_t length = 0;
  static bool overflow = false;
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\r') continue;
    if (c == '\n') {
      line[length] = 0;
      if (overflow) Serial.println(F("ERR line too long")); else if (length) handleLine(line);
      length = 0; overflow = false;
    } else if (length < sizeof(line) - 1) line[length++] = c;
    else overflow = true;
  }
  uint32_t now = millis();
  if ((running || wheelSpeed[0] || wheelSpeed[1] || wheelSpeed[2] || wheelSpeed[3]) && now - lastLineAt > WATCHDOG_MS) {
    stopProgram(); Serial.println(F("WD STOP"));
  }
  stepProgram(now);
  updateRamps(now);
}
