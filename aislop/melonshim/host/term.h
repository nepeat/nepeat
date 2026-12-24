/* Console byte stream → the local terminal (UTF-8).
 *
 * BlueField UEFI's serial terminal runs in PC-ANSI mode: menus and dialogs
 * are drawn with raw code page 437 bytes (0xDA ┌, 0xC4 ─, 0xB3 │ ...). Linux
 * later writes UTF-8. In auto mode an invalid UTF-8 sequence switches to
 * CP437 and a well-formed 3- or 4-byte UTF-8 sequence switches back (CP437
 * text almost never forms one: it would be a Greek letter followed by two
 * accented Latin letters), as does a 2-byte one led by C2/C3 (° ± µ é: what
 * Linux tools print). Other 2-byte pairs don't switch: UEFI's 0xC4 0xBF (─┐)
 * is also valid UTF-8 (Ŀ).
 */
#ifndef MS_TERM_H
#define MS_TERM_H
#include <stddef.h>
#include <stdint.h>

enum { TERM_AUTO = 0, TERM_UTF8, TERM_CP437 };

typedef struct {
  int charset;      /* what was asked for */
  int mode;         /* TERM_UTF8 or TERM_CP437: how bytes are read now */
  uint8_t pend[4];  /* a UTF-8 sequence still being collected */
  int npend, need;
} term_t;

void term_init(term_t *t, int charset);
/* out must hold 3 * n + 16 bytes. Returns the bytes written. */
size_t term_feed(term_t *t, const uint8_t *in, size_t n, uint8_t *out);
/* No more input for now: emit a held partial sequence. out: 16 bytes. */
size_t term_flush(term_t *t, uint8_t *out);
int term_parse_charset(const char *s); /* -1 when unknown */
#endif
