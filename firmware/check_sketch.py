"""XIAO ESP32-C3 に最新のスケッチが書き込まれているかを確かめる。--upload を付けると書き込んでから確かめる。

  python firmware/check_sketch.py              確かめるだけ
  python firmware/check_sketch.py --upload     最新のスケッチを書き込み、確かめる
    --sketch servo_runner   firmware/ の下の別のスケッチ（省略時は axle_ver2）
    --port COM18            ポートを指定（省略時は ESP32-C3 の USB を自動で探す）
  python firmware/check_sketch.py --upload --ota          Wi-Fi で書き込む（USB なしで可）
    --ota 192.168.1.23      ボードの IP・名前を指定（省略時は z7-axle.local）
    パスワードは firmware/<スケッチ>/config.h の OTA_PASSWORD から読む。1回目は USB で書き込んでおく。
    USB もつながっていれば、書き込んだあと USB でいつもどおり確かめる。

確かめ方：firmware/<スケッチ> を今のソースでコンパイルし、ボードのフラッシュ（起動に使うアプリの領域。USB で書くと
app0、Wi-Fi で書くと app0 と app1 を交互に使うので、otadata を読んで決める）と
esptool で1バイトずつ比べる。ビルドは毎回同じ結果になるので、同じソースを Arduino IDE（ボード XIAO_ESP32C3）で
書き込んだ場合も一致する。続けて HELLO を送り、READY の返事を確かめる（Windows のみ）。
照合・書き込みのたびにボードがリセットされ、サーボは初期姿勢に戻る。ブラウザ・シリアルモニター・
Tera Term がポートを使っている間は確かめられないので、先に切断する。

終了コード：0 最新が動いている / 1 そうではない / 2 確かめられなかった
"""
import argparse
import json
import os
import re
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path

FIRMWARE = Path(__file__).resolve().parent
# Partition Scheme は Minimal SPIFFS（1.9MB APP with OTA）。BLE と Wi-Fi（OTA）の両方を入れると標準の 1.25MB に収まらない
FQBN = 'esp32:esp32:XIAO_ESP32C3:PartitionScheme=min_spiffs'
USB_IDS = {('0x303A', '0x1001')}  # ESP32-C3 の内蔵 USB（USB Serial/JTAG）
OTADATA = (0xE000, 0x2000)        # どちらのアプリの領域で起動するかの記録（標準・Minimal SPIFFS とも）
LATEST = 'axle_ver2'  # ロボットで使っている最新のスケッチ
OTA_HOST = 'z7-axle.local'  # z7_ota.h の Z7_OTA_HOST
OTA_PORT = 3232             # ArduinoOTA の標準のポート
IDE_CLI = 'Arduino IDE/resources/app/lib/backend/resources/arduino-cli.exe'  # Arduino IDE 2 に入っている arduino-cli


def fail(message, code=2):
    sys.stdout.flush()
    print(message, file=sys.stderr)
    sys.exit(code)


def run(*args):
    return subprocess.run(args, capture_output=True, text=True, encoding='utf-8', errors='replace')


def find_cli():
    candidates = [os.environ.get('ARDUINO_CLI'), shutil.which('arduino-cli'),
                  Path(os.environ.get('ProgramFiles', r'C:\Program Files')) / IDE_CLI,
                  Path(os.environ.get('LOCALAPPDATA', '')) / 'Programs' / IDE_CLI]
    for path in candidates:
        if path and Path(path).is_file():
            return str(path)
    fail('arduino-cli が見つかりません。Arduino IDE 2 を入れるか、環境変数 ARDUINO_CLI に場所を指定してください。')


def find_port(cli, required=True):
    result = run(cli, 'board', 'list', '--format', 'json')
    try:
        ports = json.loads(result.stdout).get('detected_ports', [])
    except ValueError:
        fail('ボードの一覧を取得できませんでした：' + result.stderr.strip())
    def usb_id(port):
        props = port['port'].get('properties') or {}
        return props.get('vid', '').upper().replace('X', 'x'), props.get('pid', '').upper().replace('X', 'x')
    found = [p['port']['address'] for p in ports if usb_id(p) in USB_IDS]
    if not found and not required:
        return None
    if not found:
        fail('XIAO ESP32-C3 が見つかりません。USB をつなぎ直すか、--port で指定してください。')
    if len(found) > 1:
        fail(f'ESP32-C3 が複数あります（{"、".join(found)}）。--port で指定してください。')
    return found[0]


def build(cli, sketch, out):
    result = run(cli, 'compile', '-b', FQBN, '--output-dir', out, '--format', 'json', str(FIRMWARE / sketch))
    try:
        report = json.loads(result.stdout)
    except ValueError:
        report = {}
    if not report.get('success'):
        fail(f'{sketch} のコンパイルに失敗しました。\n' + (report.get('compiler_err') or result.stderr).strip())
    builder = report['builder_result']
    props = dict(p.split('=', 1) for p in builder['build_properties'])
    size = next((s['size'] for s in builder.get('executable_sections_size', []) if s['name'] == 'text'), None)
    return Path(out) / f'{sketch}.ino.bin', props, size


def busy(text, port):
    if 'could not open port' in text.lower() or 'access is denied' in text.lower() or 'PermissionError' in text:
        fail(f'{port} を開けません。ブラウザの「切断」を押すか、シリアルモニター・Tera Term を閉じてから、もう一度実行してください。')


def upload(cli, port, out):
    """Arduino IDE と同じ手順（arduino-cli upload）で、ブートローダーなども含めて書き込む。"""
    result = run(cli, 'upload', '-b', FQBN, '-p', port, '--input-dir', out)
    text = result.stdout + result.stderr
    busy(text, port)
    return result.returncode == 0, text


def ota_password(sketch):
    """config.h の OTA_PASSWORD を読む（なければ空）。"""
    config = FIRMWARE / sketch / 'config.h'
    if not config.is_file():
        return ''
    match = re.search(r'^\s*#define\s+OTA_PASSWORD\s+"([^"\\]*)"', config.read_text(encoding='utf-8'), re.M)
    return match.group(1) if match else ''  # " と \ はパスワードに使わない


def upload_ota(props, host, password, binfile):
    """ESP32 コアの espota で Wi-Fi 経由で書き込む（Arduino IDE のネットワークポートと同じ）。
    ボードは受け取ったデータを MD5 で照合してから再起動する。"""
    try:
        address = socket.gethostbyname(host)
    except OSError:
        fail(f'{host} が見つかりません。ボードの電源と Wi-Fi（config.h の WIFI_SSID）を確認するか、'
             '--ota にシリアルの「OTA ready」に出る IP を指定してください。')
    tools = Path(props['runtime.platform.path']) / 'tools'
    cmd = [str(tools / 'espota.exe')] if os.name == 'nt' else ['python3', str(tools / 'espota.py')]
    cmd += ['-r', '-i', address, '-p', str(OTA_PORT), '-f', str(binfile)]
    if password:
        cmd.append('--auth=' + password)
    result = run(*cmd)
    text = result.stdout + result.stderr
    if 'authentication failed' in text.lower():
        fail('Wi-Fi 書き込みのパスワードが違います（config.h の OTA_PASSWORD と、ボードに入っている版の値）。')
    return result.returncode == 0, text, address


def app_slots(props):
    """パーティション表から app0（ota_0）と app1（ota_1）の位置を読む。"""
    csv = Path(props['build.path']) / 'partitions.csv'
    if not csv.is_file():
        csv = Path(props['runtime.platform.path']) / 'tools' / 'partitions' / f"{props['build.partitions']}.csv"
    slots = {}
    for line in csv.read_text(encoding='utf-8').splitlines():
        cols = [c.strip() for c in line.split('#')[0].split(',')]
        if len(cols) >= 4 and cols[1] == 'app' and cols[2] in ('ota_0', 'ota_1'):
            slots[cols[2]] = int(cols[3], 0)
    if len(slots) != 2:
        fail(f'{csv.name} に app0・app1 がありません（OTA のないパーティション）。')
    return slots['ota_0'], slots['ota_1']


def esptool(props, port, *args, after='hard-reset'):
    exe = Path(props['tools.esptool_py.path']) / (props.get('tools.esptool_py.cmd') or 'esptool')
    if os.name == 'nt' and exe.suffix != '.exe':
        exe = exe.with_suffix('.exe')
    result = subprocess.run([str(exe), '--chip', props['build.mcu'], '--port', port, '--before', 'default-reset',
                             '--after', after, *args], capture_output=True, text=True, encoding='utf-8', errors='replace')
    text = result.stdout + result.stderr
    busy(text, port)
    return result.returncode == 0, text


def boot_slot(props, port):
    """otadata を読み、起動に使うアプリの領域（番号と位置）を返す。
    記録は2つあり、番号（ota_seq）の大きいほうが新しい。番号 n なら app(n-1)%2。どちらも空なら app0。"""
    slots = app_slots(props)
    with tempfile.TemporaryDirectory() as tmp:
        dump = Path(tmp) / 'otadata.bin'
        ok, text = esptool(props, port, 'read-flash', hex(OTADATA[0]), hex(OTADATA[1]), str(dump), after='no-reset')
        if not ok:
            fail(f'{port} の otadata を読めませんでした：\n' + '\n'.join(text.strip().splitlines()[-4:]))
        data = dump.read_bytes()
    seqs = [struct.unpack_from('<I', data, off)[0] for off in (0, 0x1000)]
    seqs = [n for n in seqs if n not in (0, 0xFFFFFFFF)]
    index = (max(seqs) - 1) % 2 if seqs else 0
    return index, slots[index]


def flash_matches(props, port, binfile):
    """起動に使うアプリの領域を esptool の verify-flash で比べる。終わるとボードを再起動する。"""
    index, offset = boot_slot(props, port)
    print(f'  起動する領域：app{index}（{offset:#x}〜）')
    ok, text = esptool(props, port, 'verify-flash', hex(offset), str(binfile))
    if ok and 'verification successful' in text.lower():
        return True
    if 'mismatch' in text.lower():
        return False
    fail(f'{port} のフラッシュを読めませんでした：\n' + '\n'.join(text.strip().splitlines()[-4:]))


def board_says(port, wait=2.5):
    """ポートを開き、起動時の表示と HELLO への返事を行ごとに返す。Windows 以外は None。
    ESP32-C3 の USB は DTR・RTS でリセットや書き込みモードに入るので、どちらも off のまま開く（リセットしない）。"""
    if os.name != 'nt':
        return None
    import ctypes
    from ctypes import wintypes as w
    k = ctypes.WinDLL('kernel32', use_last_error=True)
    k.CreateFileW.restype = w.HANDLE
    k.CreateFileW.argtypes = [w.LPCWSTR, w.DWORD, w.DWORD, w.LPVOID, w.DWORD, w.DWORD, w.HANDLE]
    for name in ('GetCommState', 'SetCommState', 'SetCommTimeouts'):
        getattr(k, name).argtypes = [w.HANDLE, w.LPVOID]
    k.BuildCommDCBW.argtypes = [w.LPCWSTR, w.LPVOID]
    k.ReadFile.argtypes = k.WriteFile.argtypes = [w.HANDLE, w.LPVOID, w.DWORD, w.LPDWORD, w.LPVOID]
    k.CloseHandle.argtypes = [w.HANDLE]

    class DCB(ctypes.Structure):  # 中身は BuildCommDCBW が埋める（全体で28バイト）
        _fields_ = [('DCBlength', w.DWORD), ('rest', ctypes.c_byte * 24)]

    # 再起動の直後は USB がつながり直すまで開けない。起動時の表示を取りこぼさないよう、開けしだい（最大5秒）すぐに開く
    deadline = time.monotonic() + 5
    while True:
        handle = k.CreateFileW('\\\\.\\' + port, 0xC0000000, 0, None, 3, 0, None)  # 読み書き、既存のポートを開く
        if handle not in (None, w.HANDLE(-1).value):
            break
        if time.monotonic() > deadline:
            return None
        time.sleep(0.05)
    data, got = bytearray(), w.DWORD()
    buffer = ctypes.create_string_buffer(256)

    def read_for(seconds):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if k.ReadFile(handle, buffer, len(buffer), ctypes.byref(got), None) and got.value:
                data.extend(buffer.raw[:got.value])
            else:
                time.sleep(0.02)

    try:
        dcb = DCB(ctypes.sizeof(DCB))
        if not (k.GetCommState(handle, ctypes.byref(dcb))
                and k.BuildCommDCBW('baud=115200 parity=N data=8 stop=1 dtr=off rts=off', ctypes.byref(dcb))
                and k.SetCommState(handle, ctypes.byref(dcb))):
            return None
        k.SetCommTimeouts(handle, ctypes.byref((w.DWORD * 5)(0xFFFFFFFF, 0, 0, 0, 0)))  # 届いたぶんだけ読んですぐ戻る
        read_for(wait)
        hello = ctypes.create_string_buffer(b'HELLO\n', 6)
        k.WriteFile(handle, hello, 6, ctypes.byref(got), None)
        read_for(0.6)
    finally:
        k.CloseHandle(handle)
    return [line.strip() for line in data.decode('utf-8', 'replace').splitlines() if line.strip()]


def main():
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding='utf-8', errors='replace')
    parser = argparse.ArgumentParser(description='XIAO ESP32-C3 に最新のスケッチが書き込まれているかを確かめる')
    parser.add_argument('--upload', action='store_true', help='最新のスケッチを書き込んでから確かめる')
    parser.add_argument('--sketch', default=LATEST, help=f'firmware/ の下のスケッチ名（省略時 {LATEST}）')
    parser.add_argument('--port', help='ポート（省略時は ESP32-C3 の USB を自動で探す）')
    parser.add_argument('--ota', nargs='?', const=OTA_HOST, metavar='HOST',
                        help=f'--upload を Wi-Fi で行う（HOST 省略時 {OTA_HOST}）')
    args = parser.parse_args()
    if args.ota and not args.upload:
        fail('--ota は --upload と一緒に使ってください（Wi-Fi では書き込みだけで、確かめるのは USB）。')
    if not (FIRMWARE / args.sketch / f'{args.sketch}.ino').is_file():
        fail(f'firmware/{args.sketch}/{args.sketch}.ino がありません。')

    cli = find_cli()
    port = args.port or find_port(cli, required=not args.ota)
    with tempfile.TemporaryDirectory() as out:
        binfile, props, size = build(cli, args.sketch, out)
        if args.ota:
            print(f'{args.ota}（Wi-Fi）：firmware/{args.sketch}（いまのソースのビルド {size} バイト）')
            ok, text, address = upload_ota(props, args.ota, ota_password(args.sketch), binfile)
            if not ok:
                fail('Wi-Fi での書き込みに失敗しました：\n' + '\n'.join(text.strip().splitlines()[-4:]))
            print(f'  書き込み：完了（{address}。ボードが MD5 で照合し、再起動しました）')
            if not port:
                print('  USB がつながっていないので、READY の返事は確かめていません。')
                return 0
            time.sleep(4)  # 再起動して USB がつながり直すのを待つ
            print(f'{port}：USB で確かめます')
        else:
            print(f'{port}：firmware/{args.sketch}（いまのソースのビルド {size} バイト）')
        if args.upload and not args.ota:
            ok, text = upload(cli, port, out)
            if not ok:
                fail('書き込みに失敗しました：\n' + '\n'.join(text.strip().splitlines()[-4:]))
            print('  書き込み：完了')
            time.sleep(2)  # 再起動して USB がつながり直すのを待つ
        same = flash_matches(props, port, binfile)
    print('  フラッシュ：' + ('一致' if same else '不一致（別のスケッチか、古い版）'))

    lines = board_says(port)
    ready = next((line for line in reversed(lines or []) if line.startswith('READY ')), None)
    if lines is None:
        print('  返事：確認していません（Windows のみ）')
    elif ready:
        print(f'  返事：{ready}')
    else:
        print('  起動時の表示：' + (' / '.join(lines[:3]) or 'なし') + '（READY の返事なし）')
    for line in lines or []:
        if line.startswith('PCA9685 not found'):
            print('  注意：PCA9685 が I2C で返事をしません（SDA＝D4、SCL＝D5、VCC＝3V3、GND の配線を確認）。サーボは動きません。')

    if same and (lines is None or (ready or '').split()[:2] == ['READY', args.sketch]):  # 版の番号はフラッシュの一致で確かめ済み
        print(f'OK：最新の {args.sketch} が動いています。')
        return 0
    if same:
        print(f'NG：最新の {args.sketch} は入っていますが、READY {args.sketch} の返事がありません（電源・配線を確認）。')
    else:
        print(f'NG：最新の {args.sketch} ではありません。書き込むには python firmware/check_sketch.py --upload'
              + ('' if args.sketch == LATEST else f' --sketch {args.sketch}'))
    return 1


if __name__ == '__main__':
    sys.exit(main())
