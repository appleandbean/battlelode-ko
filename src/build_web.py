r"""배틀 로드 러너 한글판 — 휴대폰 브라우저(웹어셈블리) 빌드.

  _build\beetle-pce-fast-libretro (libretro/beetle-pce-fast-libretro, GPL-2.0)
  + web\blr_web.c (얇은 프런트엔드: 프레임 진행·5인 패드·상태 저장/해시)
  → Emscripten → 모바일\site\game\ (blr.js, blr.wasm) + 한글판 롬(blr.pce)

실행: D:\devtools\emsdk\python\3.13.3_64bit\python.exe -I "<이 파일 전체 경로>" [--clean] [-j N] [--no-rom]
  --no-rom: site\game\blr.pce 를 지운다(롬 없이 게시 → 휴대폰에서 롬 파일을 골라 쓰게 됨)
  빌드하면 모바일\src\ 에 프런트엔드 소스(GPL 공개용)와 site\COPYING-GPL-2.0.txt 를 함께 둔다.
처음이면 코어 소스를 받는다:
  git clone https://github.com/libretro/beetle-pce-fast-libretro.git _build\beetle-pce-fast-libretro
  (확인한 커밋: 2e08e70fdb558ad865b738d48ffab5b03c4716e7)
"""
import hashlib
import os
import shutil
import subprocess
import sys
import zlib
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
CORE = os.path.join(HERE, '_build', 'beetle-pce-fast-libretro')
OBJ = os.path.join(HERE, '_build', 'obj')
WEB = os.path.join(HERE, 'web')
ROM = os.path.join(ROOT, '게임', '배틀 로드 러너 (한글).pce')
SITE = os.path.join(ROOT, '모바일', 'site', 'game')
EMSDK = r'D:\devtools\emsdk'

try:
    sys.stdout.reconfigure(encoding='utf-8')
except Exception:
    pass

SOURCES = '''
mednafen/hw_misc/arcade_card/arcade_card.c
mednafen/pce_fast/pcecd_drive.c
mednafen/pce_fast/pcecd.c
mednafen/pce_fast/psg.c
mednafen/pce_fast/huc6280.c
mednafen/pce_fast/input.c
mednafen/pce_fast/vdc.c
mednafen/sound/Blip_Buffer.c
mednafen/cdrom/CDAccess.c
mednafen/cdrom/CDAccess_Image.c
mednafen/cdrom/CDAccess_CCD.c
mednafen/cdrom/audioreader.c
mednafen/cdrom/cdromif.c
mednafen/cdrom/CDUtility.c
mednafen/cdrom/lec.c
mednafen/cdrom/galois.c
mednafen/cdrom/l-ec.c
mednafen/cdrom/edc_crc32.c
mednafen/cdrom/recover-raw.c
libretro.c
mednafen/general.c
mednafen/cdstream.c
mednafen/mempatcher.c
mednafen/okiadpcm.c
mednafen/file.c
mednafen/settings.c
mednafen/state.c
mednafen/mednafen-endian.c
libretro-common/streams/file_stream.c
libretro-common/streams/file_stream_transforms.c
libretro-common/file/file_path.c
libretro-common/file/retro_dirent.c
libretro-common/lists/string_list.c
libretro-common/lists/dir_list.c
libretro-common/compat/compat_strl.c
libretro-common/compat/compat_snprintf.c
libretro-common/compat/compat_posix_string.c
libretro-common/compat/compat_strcasestr.c
libretro-common/compat/fopen_utf8.c
libretro-common/encodings/encoding_utf.c
libretro-common/encodings/encoding_crc32.c
libretro-common/memmap/memalign.c
libretro-common/string/stdstring.c
libretro-common/time/rtime.c
libretro-common/vfs/vfs_implementation.c
'''.split()

DEFS = ['-DWANT_PCE_FAST_EMU', '-D__LIBRETRO__', '-DFRONTEND_SUPPORTS_RGB565', '-DNEED_CD', '-D_LOW_ACCURACY_',
        '-DMEDNAFEN_VERSION_NUMERIC=931', '-DSTDC_HEADERS', '-D__STDC_LIMIT_MACROS', '-DINLINE=inline', '-DNDEBUG',
        '-DHAVE_UNISTD_H']
INCS = ['-I' + os.path.join(CORE, p) for p in ('.', 'mednafen', 'mednafen/include', 'mednafen/hw_sound',
                                                'mednafen/hw_cpu', 'mednafen/hw_misc', 'libretro-common/include')]
# -ftrivial-auto-var-init=zero: 초기화 안 된 지역 변수를 0으로(휴대폰마다 다른 값이 들어가는 일을 막음, 결정론)
CFLAGS = ['-O3', '-std=gnu11', '-fno-strict-aliasing', '-ftrivial-auto-var-init=zero', '-Wno-everything']

EXPORTS = ['_blr_init', '_blr_frame', '_blr_present', '_blr_video_w', '_blr_video_h', '_blr_audio_ptr',
           '_blr_audio_frames', '_blr_state_ptr', '_blr_state_max', '_blr_save_state', '_blr_load_state',
           '_blr_hash', '_blr_bram_ptr', '_blr_bram_size', '_blr_ram_ptr', '_blr_reset']


def env():
    e = dict(os.environ)
    em = os.path.join(EMSDK, 'upstream', 'emscripten')
    node = os.path.join(EMSDK, 'node', '24.19.0_64bit', 'bin')
    py = os.path.join(EMSDK, 'python', '3.13.3_64bit')
    e['PATH'] = os.pathsep.join([em, node, py, e['PATH']])
    e['EMSDK'] = EMSDK
    e['EM_CONFIG'] = os.path.join(EMSDK, '.emscripten')
    e['EMSDK_PYTHON'] = os.path.join(py, 'python.exe')
    e['EMSDK_NODE'] = os.path.join(node, 'node.exe')
    return e


EMCC = os.path.join(EMSDK, 'upstream', 'emscripten', 'emcc.exe')


def compile_one(src, e):
    name = os.path.basename(src) if os.path.isabs(src) else src
    out = os.path.join(OBJ, name.replace('/', '_').replace('.c', '.o'))
    srcp = os.path.join(CORE, src) if not os.path.isabs(src) else src
    if os.path.exists(out) and os.path.getmtime(out) >= os.path.getmtime(srcp):
        return out
    cmd = [EMCC, '-c', srcp, '-o', out] + CFLAGS + DEFS + INCS
    r = subprocess.run(cmd, env=e, capture_output=True, text=True, encoding='utf-8', errors='replace')
    if r.returncode:
        raise SystemExit(f'컴파일 실패: {src}\n{r.stdout}\n{r.stderr}')
    return out


def main():
    args = sys.argv[1:]
    jobs = 2
    if '-j' in args:
        jobs = int(args[args.index('-j') + 1])
    if '--clean' in args and os.path.isdir(OBJ):
        shutil.rmtree(OBJ)
    if not os.path.isdir(CORE):
        raise SystemExit('코어 소스가 없습니다. 이 파일 맨 위 설명의 git clone 을 먼저 하세요.')
    os.makedirs(OBJ, exist_ok=True)
    e = env()
    srcs = SOURCES + [os.path.join(WEB, 'blr_web.c'), os.path.join(WEB, 'stubs.c')]
    with ThreadPoolExecutor(jobs) as ex:
        objs = list(ex.map(lambda s: compile_one(s, e), srcs))
    print(f'컴파일 {len(objs)}개 완료')
    os.makedirs(SITE, exist_ok=True)
    out_js = os.path.join(SITE, 'blr.js')
    link = [EMCC] + objs + ['-O3', '-o', out_js,
                            '-sMODULARIZE=1', '-sEXPORT_NAME=createBLR', '-sENVIRONMENT=web,worker,node',
                            '-sALLOW_MEMORY_GROWTH=0', '-sINITIAL_MEMORY=33554432', '-sSTACK_SIZE=1048576',
                            '-sFORCE_FILESYSTEM=1', '-sFILESYSTEM=1',
                            '-sEXPORTED_FUNCTIONS=' + ','.join(EXPORTS),
                            '-sEXPORTED_RUNTIME_METHODS=FS,HEAPU8,HEAP16,HEAPU32',
                            '-sINVOKE_RUN=0', '-sEXIT_RUNTIME=0']
    r = subprocess.run(link, env=e, capture_output=True, text=True, encoding='utf-8', errors='replace')
    if r.returncode:
        raise SystemExit(f'링크 실패\n{r.stdout}\n{r.stderr}')
    rom = open(ROM, 'rb').read()
    if '--no-rom' in args:   # 롬을 빼고 게시할 때(사이트가 휴대폰의 롬 파일을 고르게 한다)
        if os.path.exists(os.path.join(SITE, 'blr.pce')):
            os.remove(os.path.join(SITE, 'blr.pce'))
    else:
        open(os.path.join(SITE, 'blr.pce'), 'wb').write(rom)
    # GPL: 배포 저장소(모바일\)에 프런트엔드 소스와 코어 라이선스를 함께 둔다
    src_dir = os.path.join(ROOT, '모바일', 'src')
    os.makedirs(src_dir, exist_ok=True)
    for fn in ('blr_web.c', 'stubs.c'):
        shutil.copyfile(os.path.join(WEB, fn), os.path.join(src_dir, fn))
    shutil.copyfile(os.path.abspath(__file__), os.path.join(src_dir, 'build_web.py'))
    shutil.copyfile(os.path.join(CORE, 'COPYING'), os.path.join(ROOT, '모바일', 'site', 'COPYING-GPL-2.0.txt'))
    for fn in ('blr.js', 'blr.wasm', 'blr.pce'):
        p = os.path.join(SITE, fn)
        if not os.path.exists(p):
            continue
        print(f'  {fn}: {os.path.getsize(p):,}바이트  sha1 {hashlib.sha1(open(p, "rb").read()).hexdigest()[:12]}')
    print(f'  롬 CRC32 {zlib.crc32(rom):08X}')


if __name__ == '__main__':
    main()
