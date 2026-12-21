#pragma once
// config.h にコピーして使う（config.h は Git に入らない）。パスワードはこの PC の中だけに書く。
// WIFI_SSID が空なら Wi-Fi を使わない（OTA なし。USB と Bluetooth だけで動く）。
// ESP32-C3 は 2.4GHz の Wi-Fi にだけつながる（5GHz の SSID は不可）。
#define WIFI_SSID ""
#define WIFI_PASSWORD ""
#define OTA_PASSWORD ""  // Wi-Fi で書き込むときのパスワード。check_sketch.py --ota はここから読む
