/* 배틀 로드 러너 한글판 — 휴대폰 브라우저용 얇은 libretro 프런트엔드.
 *
 * beetle-pce-fast(libretro, GPL-2.0)를 그대로 묶고, 페이지(JS)가 프레임 단위로 직접 부른다.
 * 각자 실행(lockstep): 모든 휴대폰이 같은 롬·같은 초기 백업 메모리·같은 프레임별 패드 입력으로 진행하면 같은 장면이 된다.
 *  - 프레임은 페이지가 부를 때만 진행한다(스스로 시간을 재지 않음).
 *  - 화면 그리기를 건너뛰지 않는다(건너뛰면 스프라이트 충돌 판정 등이 달라질 수 있음). 그림을 캔버스로 옮길지만 고른다.
 *  - 엔진이 쓰는 큰 버퍼는 모두 정적 배열(실행 중 페이지 쪽 malloc 순서가 휴대폰마다 달라도 영향 없음).
 *
 * 패드 비트(페이지와 같음): 0 I, 1 II, 2 SELECT, 3 RUN, 4 위, 5 오른쪽, 6 아래, 7 왼쪽
 */
#include <stdint.h>
#include <stdio.h>
#include <stdarg.h>
#include <string.h>
#include <emscripten/emscripten.h>
#include "libretro.h"

#define MAXP 5
#define MAX_W 512
#define MAX_H 243
#define STATE_MAX (1024 * 1024)

static uint8_t pads[MAXP];
static const uint16_t *vid_src;
static unsigned vid_w = 256, vid_h = 232;
static size_t vid_pitch;
static uint32_t rgba[MAX_W * MAX_H];
static int16_t audio[8192 * 2];
static unsigned audio_frames;
static uint8_t state_buf[STATE_MAX];
static size_t state_size;
static int loaded;

/* 화면 위·아래 잘라내기(Mednafen 기본과 같은 232줄: 4~235) */
static const char *opt(const char *key)
{
   if (!strcmp(key, "pce_fast_initial_scanline")) return "4";
   if (!strcmp(key, "pce_fast_last_scanline")) return "235";
   if (!strcmp(key, "pce_fast_frameskip")) return "disabled";
   if (!strcmp(key, "pce_fast_turbo_toggling")) return "disabled";
   if (!strcmp(key, "pce_fast_nospritelimit")) return "disabled";
   if (!strcmp(key, "pce_fast_ocmultiplier")) return "1";
   return NULL;
}

static void log_fn(enum retro_log_level level, const char *fmt, ...)
{
   char buf[512];
   va_list ap;
   va_start(ap, fmt);
   vsnprintf(buf, sizeof(buf), fmt, ap);
   va_end(ap);
   if (level >= RETRO_LOG_WARN) fprintf(stderr, "[core] %s", buf);
}

static bool env_cb(unsigned cmd, void *data)
{
   switch (cmd)
   {
      case RETRO_ENVIRONMENT_GET_LOG_INTERFACE:
         ((struct retro_log_callback *)data)->log = log_fn;
         return true;
      case RETRO_ENVIRONMENT_GET_SYSTEM_DIRECTORY:
      case RETRO_ENVIRONMENT_GET_SAVE_DIRECTORY:
         *(const char **)data = "/";
         return true;
      case RETRO_ENVIRONMENT_SET_PIXEL_FORMAT:
         return *(enum retro_pixel_format *)data == RETRO_PIXEL_FORMAT_RGB565;
      case RETRO_ENVIRONMENT_GET_INPUT_BITMASKS:
         return true;
      case RETRO_ENVIRONMENT_GET_VARIABLE:
      {
         struct retro_variable *v = (struct retro_variable *)data;
         v->value = opt(v->key);
         return v->value != NULL;
      }
      case RETRO_ENVIRONMENT_GET_VARIABLE_UPDATE:
         *(bool *)data = false;
         return true;
      case RETRO_ENVIRONMENT_SET_GEOMETRY:
      case RETRO_ENVIRONMENT_SET_INPUT_DESCRIPTORS:
      case RETRO_ENVIRONMENT_SET_CONTROLLER_INFO:
      case RETRO_ENVIRONMENT_SET_MEMORY_MAPS:
      case RETRO_ENVIRONMENT_SET_VARIABLES:
      case RETRO_ENVIRONMENT_SET_PERFORMANCE_LEVEL:
         return true;
      default:
         return false;
   }
}

static void video_cb(const void *data, unsigned w, unsigned h, size_t pitch)
{
   if (!data) return;
   vid_src = (const uint16_t *)data;
   vid_w = w > MAX_W ? MAX_W : w;
   vid_h = h > MAX_H ? MAX_H : h;
   vid_pitch = pitch / 2;
}

static void audio_cb(int16_t l, int16_t r)
{
   if (audio_frames < 8192) { audio[audio_frames * 2] = l; audio[audio_frames * 2 + 1] = r; audio_frames++; }
}

static size_t audio_batch_cb(const int16_t *data, size_t frames)
{
   size_t room = 8192 - audio_frames;
   size_t n = frames < room ? frames : room;
   memcpy(audio + audio_frames * 2, data, n * 4);
   audio_frames += n;
   return frames;
}

static void input_poll_cb(void) {}

/* 페이지 패드 비트 → libretro 조이패드 비트(코어가 다시 PCE 버튼으로 바꾼다) */
static int16_t input_state_cb(unsigned port, unsigned device, unsigned index, unsigned id)
{
   uint8_t p;
   int16_t m = 0;
   if (port >= MAXP || device != RETRO_DEVICE_JOYPAD || index) return 0;
   p = pads[port];
   if (p & 1) m |= 1 << RETRO_DEVICE_ID_JOYPAD_A;        /* I */
   if (p & 2) m |= 1 << RETRO_DEVICE_ID_JOYPAD_B;        /* II */
   if (p & 4) m |= 1 << RETRO_DEVICE_ID_JOYPAD_SELECT;
   if (p & 8) m |= 1 << RETRO_DEVICE_ID_JOYPAD_START;    /* RUN */
   if (p & 16) m |= 1 << RETRO_DEVICE_ID_JOYPAD_UP;
   if (p & 32) m |= 1 << RETRO_DEVICE_ID_JOYPAD_RIGHT;
   if (p & 64) m |= 1 << RETRO_DEVICE_ID_JOYPAD_DOWN;
   if (p & 128) m |= 1 << RETRO_DEVICE_ID_JOYPAD_LEFT;
   if (id == RETRO_DEVICE_ID_JOYPAD_MASK) return m;
   return (m >> id) & 1;
}

/* 롬은 페이지가 /game.pce 로 써 둔다. 성공하면 1 */
EMSCRIPTEN_KEEPALIVE int blr_init(void)
{
   struct retro_game_info info;
   unsigned i;
   if (loaded) return 1;
   retro_set_environment(env_cb);
   retro_set_video_refresh(video_cb);
   retro_set_audio_sample(audio_cb);
   retro_set_audio_sample_batch(audio_batch_cb);
   retro_set_input_poll(input_poll_cb);
   retro_set_input_state(input_state_cb);
   retro_init();
   memset(&info, 0, sizeof(info));
   info.path = "/game.pce";
   if (!retro_load_game(&info)) return 0;
   for (i = 0; i < MAXP; i++) retro_set_controller_port_device(i, RETRO_DEVICE_JOYPAD);
   state_size = retro_serialize_size();
   loaded = 1;
   return 1;
}

/* 한 프레임 진행. 각 인자는 1P~5P 패드 비트 */
EMSCRIPTEN_KEEPALIVE void blr_frame(int p1, int p2, int p3, int p4, int p5)
{
   pads[0] = p1; pads[1] = p2; pads[2] = p3; pads[3] = p4; pads[4] = p5;
   audio_frames = 0;
   retro_run();
}

/* 마지막 프레임 그림을 RGBA로 옮긴다(캔버스에 그릴 때만 부름) */
EMSCRIPTEN_KEEPALIVE uint32_t *blr_present(void)
{
   unsigned x, y;
   if (!vid_src) return rgba;
   for (y = 0; y < vid_h; y++)
   {
      const uint16_t *s = vid_src + y * vid_pitch;
      uint32_t *d = rgba + y * vid_w;
      for (x = 0; x < vid_w; x++)
      {
         uint16_t c = s[x];
         uint32_t r = (c >> 11) & 31, g = (c >> 5) & 63, b = c & 31;
         r = (r << 3) | (r >> 2); g = (g << 2) | (g >> 4); b = (b << 3) | (b >> 2);
         d[x] = 0xff000000u | (b << 16) | (g << 8) | r;
      }
   }
   return rgba;
}
EMSCRIPTEN_KEEPALIVE int blr_video_w(void) { return vid_w; }
EMSCRIPTEN_KEEPALIVE int blr_video_h(void) { return vid_h; }
EMSCRIPTEN_KEEPALIVE int16_t *blr_audio_ptr(void) { return audio; }
EMSCRIPTEN_KEEPALIVE int blr_audio_frames(void) { return audio_frames; }

/* 상태 저장: 정적 버퍼에 쓰고 크기를 돌려준다(실패 0) */
EMSCRIPTEN_KEEPALIVE uint8_t *blr_state_ptr(void) { return state_buf; }
EMSCRIPTEN_KEEPALIVE int blr_state_max(void) { return STATE_MAX; }
EMSCRIPTEN_KEEPALIVE int blr_save_state(void)
{
   if (!loaded || state_size == 0 || state_size > STATE_MAX) return 0;
   memset(state_buf, 0, state_size);
   return retro_serialize(state_buf, state_size) ? (int)state_size : 0;
}
EMSCRIPTEN_KEEPALIVE int blr_load_state(int size)
{
   if (!loaded || size <= 0 || size > STATE_MAX) return 0;
   return retro_unserialize(state_buf, size) ? 1 : 0;
}

/* 상태 요약: 엔진 전체 상태(램·비디오 램·CPU·음원·백업 메모리 등)의 FNV-1a */
EMSCRIPTEN_KEEPALIVE uint32_t blr_hash(void)
{
   uint32_t h = 2166136261u;
   size_t i, n = blr_save_state();
   for (i = 0; i < n; i++) { h ^= state_buf[i]; h *= 16777619u; }
   return h;
}

/* 백업 메모리(2KB) */
EMSCRIPTEN_KEEPALIVE uint8_t *blr_bram_ptr(void) { return (uint8_t *)retro_get_memory_data(RETRO_MEMORY_SAVE_RAM); }
EMSCRIPTEN_KEEPALIVE int blr_bram_size(void) { return (int)retro_get_memory_size(RETRO_MEMORY_SAVE_RAM); }
/* 시험용: 시스템 램(8KB) */
EMSCRIPTEN_KEEPALIVE uint8_t *blr_ram_ptr(void) { return (uint8_t *)retro_get_memory_data(RETRO_MEMORY_SYSTEM_RAM); }

EMSCRIPTEN_KEEPALIVE void blr_reset(void) { retro_reset(); }
