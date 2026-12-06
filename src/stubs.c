/* CD 음악(Ogg Vorbis) 읽기는 휴카드 게임에 필요 없다 → 항상 실패하는 빈 함수로 대신한다 */
#include <stddef.h>
typedef struct { int dummy; } OggVorbis_File_stub;
int ov_open_callbacks(void *ds, void *vf, const char *initial, long ibytes, ...) { return -1; }
int ov_clear(void *vf) { return 0; }
long long ov_pcm_total(void *vf, int i) { return 0; }
int ov_pcm_seek(void *vf, long long pos) { return -1; }
long ov_read(void *vf, char *buffer, int length, int *bitstream) { return 0; }
