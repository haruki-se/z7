#pragma once
// ************************************************************
//  z7_ota.h：Wi-Fi 経由でスケッチを書き込む（ArduinoOTA）。ESP32 のみ
//
//  使い方
//    1. config.example.h を config.h にコピーし、Wi-Fi の SSID・パスワードと OTA のパスワードを書く
//       （config.h は Git に入らない）
//    2. 1回目は USB で書き込む：python firmware/check_sketch.py --upload
//    3. 2回目からは Wi-Fi で書き込める：python firmware/check_sketch.py --upload --ota
//       （Arduino IDE のポート一覧に出る「z7-axle at 192.168.x.x」からも書き込める）
//
//  ・Wi-Fi につながらなくても、ロボットはそのまま動く（起動を待たせない。つながりしだい OTA を始める）
//  ・書き込みが始まると z7OtaStart() でサーボを止める（書き込み中は loop() が止まるため）
//  ・このファイルを外したスケッチを Wi-Fi で書き込むと、次からは USB でしか書き込めなくなる
//
//  ★ スケッチ側で次の関数を用意してください。
// ************************************************************

void z7OtaStart();  // 書き込みが始まる直前に呼ばれる。タイヤを止め、動作を止める

#if defined(ESP32)

#include <WiFi.h>
#include <ArduinoOTA.h>

#if __has_include("config.h")
#include "config.h"
#else
#include "config.example.h"
#endif

#define Z7_OTA_HOST "z7-axle"  // mDNS 名（z7-axle.local）。Arduino IDE のポート一覧にもこの名前で出る

static bool z7OtaReady = false;

// setup() で呼ぶ。Wi-Fi への接続は裏で進める（ここでは待たない）
void z7OtaBegin() {
  if (!strlen(WIFI_SSID)) {
    Serial.println("OTA off: no WIFI_SSID in config.h");
    return;
  }
  WiFi.mode(WIFI_STA);
  WiFi.setHostname(Z7_OTA_HOST);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  ArduinoOTA.setHostname(Z7_OTA_HOST);
  if (strlen(OTA_PASSWORD)) ArduinoOTA.setPassword(OTA_PASSWORD);
  ArduinoOTA.onStart([]() {
    z7OtaStart();
    Serial.println("OTA START");
  });
  ArduinoOTA.onEnd([]() { Serial.println("OTA END: restarting"); });
  ArduinoOTA.onError([](ota_error_t error) {
    Serial.print("OTA ERROR ");
    Serial.println((int)error);
  });
}

// loop() の中で呼ぶ。つながったら OTA を始め、書き込みの要求を受け付ける
void z7OtaPoll() {
  if (!strlen(WIFI_SSID)) return;
  if (!z7OtaReady) {
    if (WiFi.status() != WL_CONNECTED) return;
    ArduinoOTA.begin();
    z7OtaReady = true;
    Serial.print("OTA ready: " Z7_OTA_HOST ".local ");
    Serial.println(WiFi.localIP());
  }
  ArduinoOTA.handle();
}

#else

void z7OtaBegin() {}
void z7OtaPoll() {}

#endif
