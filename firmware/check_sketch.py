"""Arduino に最新のスケッチが書き込まれているかを確かめる。--upload を付けると書き込んでから確かめる。

  python firmware/check_sketch.py              確かめるだけ
  python firmware/check_sketch.py --upload     最新のスケッチを書き込み、確かめる
    --sketch servo_runner   firmware/ の下の別のスケッチ（省略時は axle_ver2）
    --port COM14            ポートを指定（省略時は Arduino UNO を自動で探す）

確かめ方：firmware/<スケッチ> を今のソースでコンパイルし、ボードのフラッシュと avrdude で1バイトずつ比べる。
ビルドは毎回同じ結果になるので、同じソースを Arduino IDE で書き込んだ場合も一致する。続けて HELLO を送り、
READY の返事を確かめる（Windows のみ）。
どちらもボードがリセットされ、サーボは初期姿勢に戻る（ブラウザで接続したときと同じ）。ブラウザ・シリアルモニター・
Tera Term がポートを使っている間は確かめられないので、先に切断する。

終了コード：0 最新が動いている / 1 そうではない / 2 確かめられなかった
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

FIRMWARE = Path(__file__).resolve().parent
FQBN = 'arduino:avr:uno'
LATEST = 'axle_ver2'  # ロボットで使っている最新のスケッチ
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


def find_port(cli):
    result = run(cli, 'board', 'list', '--format', 'json')
    try:
        ports = json.loads(result.stdout).get('detected_ports', [])
    except ValueError:
        fail('ボードの一覧を取得できませんでした：' + result.stderr.strip())
    found = [p['port']['address'] for p in ports if any(b.get('fqbn') == FQBN for b in p.get('matching_boards', []))]
    if not found:
        fail('Arduino UNO が見つかりません。USB をつなぎ直すか、--port で指定してください。')
    if len(found) > 1:
        fail(f'Arduino UNO が複数あります（{"、".join(found)}）。--port で指定してください。')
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
    return Path(out) / f'{sketch}.ino.hex', props, size


def avrdude(props, port, operation):
    """書き込み（flash:w）と照合（flash:v）。Arduino IDE が Uno に書き込むときと同じ設定で avrdude を呼ぶ。"""
    tool = Path(props['tools.avrdude.path'])
    exe = tool / 'bin' / ('avrdude.exe' if os.name == 'nt' else 'avrdude')
    result = subprocess.run([str(exe), f'-C{tool / "etc" / "avrdude.conf"}', f'-p{props["build.mcu"]}',
                             f'-c{props["upload.protocol"]}', f'-P{port}', f'-b{props["upload.speed"]}', '-D',
                             f'-U{operation}'], capture_output=True, text=True, errors='replace')
    text = result.stdout + result.stderr
    if 'unable to open port' in text or 'cannot open port' in text:
        fail(f'{port} を開けません。ブラウザの「切断」を押すか、シリアルモニター・Tera Term を閉じてから、もう一度実行してください。')
    return result.returncode == 0, text


def flash_matches(props, port, hexfile):
    ok, text = avrdude(props, port, f'flash:v:{hexfile}:i')
    if ok and 'verified' in text:
        return True
    if 'mismatch' in text:
        return False
    fail(f'{port} のフラッシュを読めませんでした：\n' + '\n'.join(text.strip().splitlines()[-4:]))


def board_says(port, wait=2.5):
    """ポートを開き（Uno はリセットされる）、起動時の表示と HELLO への返事を行ごとに返す。Windows 以外は None。"""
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

    handle = k.CreateFileW('\\\\.\\' + port, 0xC0000000, 0, None, 3, 0, None)  # 読み書き、既存のポートを開く
    if handle in (None, w.HANDLE(-1).value):
        return None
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
                and k.BuildCommDCBW('baud=115200 parity=N data=8 stop=1 dtr=on', ctypes.byref(dcb))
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
    parser = argparse.ArgumentParser(description='Arduino に最新のスケッチが書き込まれているかを確かめる')
    parser.add_argument('--upload', action='store_true', help='最新のスケッチを書き込んでから確かめる')
    parser.add_argument('--sketch', default=LATEST, help=f'firmware/ の下のスケッチ名（省略時 {LATEST}）')
    parser.add_argument('--port', help='ポート（省略時は Arduino UNO を自動で探す）')
    args = parser.parse_args()
    if not (FIRMWARE / args.sketch / f'{args.sketch}.ino').is_file():
        fail(f'firmware/{args.sketch}/{args.sketch}.ino がありません。')

    cli = find_cli()
    port = args.port or find_port(cli)
    with tempfile.TemporaryDirectory() as out:
        hexfile, props, size = build(cli, args.sketch, out)
        print(f'{port}：firmware/{args.sketch}（いまのソースのビルド {size} バイト）')
        if args.upload:
            ok, text = avrdude(props, port, f'flash:w:{hexfile}:i')
            if not ok:
                fail('書き込みに失敗しました：\n' + '\n'.join(text.strip().splitlines()[-4:]))
            print('  書き込み：完了')
            time.sleep(1)
        same = flash_matches(props, port, hexfile)
    print('  フラッシュ：' + ('一致' if same else '不一致（別のスケッチか、古い版）'))

    lines = board_says(port)
    ready = next((line for line in reversed(lines or []) if line.startswith('READY ')), None)
    if lines is None:
        print('  返事：確認していません（Windows のみ）')
    elif ready:
        print(f'  返事：{ready}')
    else:
        print('  起動時の表示：' + (' / '.join(lines[:3]) or 'なし') + '（READY の返事なし）')

    if same and (lines is None or ready == f'READY {args.sketch} 1'):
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
