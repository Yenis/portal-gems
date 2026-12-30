#include "chatlog.h"
#include "kdf.h"
#include "net.h"

static unsigned long wh_strlen(const char *s)
{
    unsigned long n = 0;
    while (s[n]) n++;
    return n;
}

static void copy_text(char *dst, const char *src, unsigned long cap)
{
    unsigned long i = 0;
    while (src[i] && i + 1 < cap) { dst[i] = src[i]; i++; }
    dst[i] = '\0';
}

static int same_text(const char *a, const char *b)
{
    while (*a && *a == *b) { a++; b++; }
    return *a == *b;
}

/* --- one message ------------------------------------------------------- */

#define NOT_A_CHARACTER 0xfffdUL

/* The character at `s`, and how many bytes it takes: at least one, so that
 * a loop over text that is not UTF-8 still ends. `s` ends with a NUL, which
 * no continuation byte is, so this never reads past it. */
static unsigned long character(const char *s, int *len)
{
    const unsigned char *b = (const unsigned char *)s;
    unsigned long cp, least;
    int more, i;

    *len = 1;
    if (b[0] < 0x80) return b[0];
    if (b[0] >= 0xc2 && b[0] <= 0xdf) { cp = b[0] & 0x1fUL; more = 1; least = 0x80; }
    else if (b[0] >= 0xe0 && b[0] <= 0xef) { cp = b[0] & 0x0fUL; more = 2; least = 0x800; }
    else if (b[0] >= 0xf0 && b[0] <= 0xf4) { cp = b[0] & 0x07UL; more = 3; least = 0x10000UL; }
    else return NOT_A_CHARACTER;
    for (i = 1; i <= more; i++) {
        if ((b[i] & 0xc0) != 0x80) return NOT_A_CHARACTER;
        cp = (cp << 6) | (b[i] & 0x3fUL);
    }
    *len = more + 1;
    if (cp < least || cp > 0x10ffffUL || (cp >= 0xd800UL && cp <= 0xdfffUL)) return NOT_A_CHARACTER;
    return cp;
}

static int is_blank(unsigned long cp)
{
    return (cp >= 0x09 && cp <= 0x0d) || cp == 0x20 || cp == 0xa0 || cp == 0x1680UL ||
           (cp >= 0x2000UL && cp <= 0x200aUL) || cp == 0x2028UL || cp == 0x2029UL ||
           cp == 0x202fUL || cp == 0x205fUL || cp == 0x3000UL || cp == 0xfeffUL;
}

long wh_chat_clean(const char *in, char *out, unsigned long cap)
{
    unsigned long i = 0, o = 0;

    if (cap == 0) return -1;
    while (in[i]) {
        int len, k;
        unsigned long cp = character(in + i, &len);
        const char *put = in + i;
        int n = len;

        i += (unsigned long)len;
        if (cp == '\r') {
            if (in[i] == '\n') i++;
            put = "\n"; n = 1;
        } else if (cp == 0x85 || cp == 0x2028UL || cp == 0x2029UL) {
            put = "\n"; n = 1;
        } else if (cp == '\t') {
            put = " "; n = 1;
        } else if (cp == NOT_A_CHARACTER) {
            put = "\xef\xbf\xbd"; n = 3;
        } else if (cp != '\n' && (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f))) {
            continue;
        } else if ((cp >= 0x202aUL && cp <= 0x202eUL) || (cp >= 0x2066UL && cp <= 0x2069UL)) {
            continue;
        }
        if (o + (unsigned long)n >= cap) return -1;
        for (k = 0; k < n; k++) out[o++] = put[k];
    }
    out[o] = '\0';
    return (long)o;
}

unsigned long wh_chat_trim(char *text)
{
    unsigned long from = 0, to = 0, i = 0;
    int len;

    while (text[from] && is_blank(character(text + from, &len))) from += (unsigned long)len;
    /* `to`: the end of the last character that is not blank. */
    for (i = to = from; text[i]; i += (unsigned long)len) {
        if (!is_blank(character(text + i, &len))) to = i + (unsigned long)len;
    }
    for (i = 0; from + i < to; i++) text[i] = text[from + i];
    text[i] = '\0';
    return i;
}

unsigned long wh_chat_chars(const char *text)
{
    unsigned long n = 0;
    int len;
    for (; *text; text += len) {
        character(text, &len);
        n++;
    }
    return n;
}

int wh_chat_check_typed(const char *typed, unsigned long peer_max,
                        char *out, unsigned long cap)
{
    unsigned long n;

    if (wh_chat_clean(typed, out, cap) < 0) return WH_CHAT_TYPED_TOO_LONG;
    n = wh_chat_trim(out);
    if (n == 0) return WH_CHAT_TYPED_EMPTY;
    if (wh_chat_chars(out) > WH_CHAT_MAX_CHARS) return WH_CHAT_TYPED_TOO_LONG;
    if (n + WH_CHAT_HEAD_LEN > peer_max || n + WH_CHAT_HEAD_LEN > WH_TEXT_MAX) {
        return WH_CHAT_TYPED_TOO_BIG;
    }
    return WH_CHAT_TYPED_OK;
}

static const char MARKER[] = "PGCHAT1:";
#define MARKER_LEN (sizeof(MARKER) - 1)

long wh_chat_encode(const char *id, int rotates, const char *text,
                    char *out, unsigned long cap)
{
    unsigned long n = wh_strlen(text), o = 0, i;

    if (wh_strlen(id) != WH_CHAT_ID_LEN || WH_CHAT_HEAD_LEN + n >= cap) return -1;
    for (i = 0; i < MARKER_LEN; i++) out[o++] = MARKER[i];
    for (i = 0; i < WH_CHAT_ID_LEN; i++) out[o++] = id[i];
    out[o++] = ':';
    out[o++] = rotates ? 'r' : 'n';
    out[o++] = ':';
    for (i = 0; i < n; i++) out[o++] = text[i];
    out[o] = '\0';
    return (long)o;
}

int wh_chat_parse(const char *raw, char id[WH_CHAT_ID_LEN + 1], int *rotates,
                  char *text)
{
    unsigned long i;
    int len;

    if (wh_strlen(raw) > WH_TEXT_MAX || wh_strlen(raw) < WH_CHAT_HEAD_LEN) return -1;
    for (i = 0; i < MARKER_LEN; i++) {
        if (raw[i] != MARKER[i]) return -1;
    }
    raw += MARKER_LEN;
    for (i = 0; i < WH_CHAT_ID_LEN; i++) {
        char c = raw[i];
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return -1;
        id[i] = c;
    }
    id[i] = '\0';
    raw += WH_CHAT_ID_LEN;
    if (raw[0] != ':' || (raw[1] != 'r' && raw[1] != 'n') || raw[2] != ':') return -1;
    *rotates = raw[1] == 'r';
    if (wh_chat_clean(raw + 3, text, WH_TEXT_MAX + 1) < 0) return -1;
    for (i = 0; text[i]; i += (unsigned long)len) {
        if (!is_blank(character(text + i, &len))) return 0;
    }
    return -1;     /* nothing in it to show */
}

void wh_chat_new_id(char id[WH_CHAT_ID_LEN + 1])
{
    unsigned char b[WH_CHAT_ID_LEN / 2];
    wh_net_random(b, sizeof(b));
    wh_hex(b, sizeof(b), id);
}

/* --- a conversation ---------------------------------------------------- */

void wh_chatlog_clear(wh_chatlog *c)
{
    c->count = 0;
    c->dropped_older = 0;
    c->seen_count = 0;
    c->seen_next = 0;
    c->version++;
}

static int on_its_way(const wh_chat_entry *e)
{
    return e->status == WH_CHAT_QUEUED || e->status == WH_CHAT_SENDING;
}

static int find(const wh_chatlog *c, const char *id)
{
    int i;
    for (i = 0; i < c->count; i++) {
        if (c->e[i].status != WH_CHAT_THEIRS && same_text(c->e[i].id, id)) return i;
    }
    return -1;
}

static void take_out(wh_chatlog *c, int at)
{
    int i;
    for (i = at; i + 1 < c->count; i++) c->e[i] = c->e[i + 1];
    c->count--;
}

/* A free place at the end: the oldest message goes if there is none, but
 * none that is still to be sent. NULL if all of them are. */
static wh_chat_entry *place(wh_chatlog *c)
{
    int i;
    if (c->count >= WH_CHATLOG_KEEPS) {
        for (i = 0; i < c->count && on_its_way(&c->e[i]); i++) { }
        if (i == c->count) return 0;
        take_out(c, i);
        c->dropped_older = 1;
    }
    return &c->e[c->count++];
}

static void write_entry(wh_chat_entry *e, const char *id, int status,
                        const char *text, unsigned long now)
{
    copy_text(e->id, id, sizeof(e->id));
    copy_text(e->text, text, sizeof(e->text));
    e->status = (unsigned char)status;
    e->failure = WH_CHAT_NO_FAILURE;
    e->at = now;
}

int wh_chatlog_typed(wh_chatlog *c, const char *id, const char *text, unsigned long now)
{
    wh_chat_entry *e = place(c);
    if (!e) return -1;
    write_entry(e, id, WH_CHAT_QUEUED, text, now);
    c->version++;
    return 0;
}

int wh_chatlog_next(wh_chatlog *c, wh_chat_entry *out)
{
    int i, next = -1;
    for (i = 0; i < c->count; i++) {
        if (c->e[i].status == WH_CHAT_SENDING) return 0;
        if (c->e[i].status == WH_CHAT_QUEUED && next < 0) next = i;
    }
    if (next < 0) return 0;
    c->e[next].status = WH_CHAT_SENDING;
    c->version++;
    *out = c->e[next];
    return 1;
}

int wh_chatlog_sending(const wh_chatlog *c, const char *id)
{
    int at = find(c, id);
    return at >= 0 && c->e[at].status == WH_CHAT_SENDING;
}

void wh_chatlog_sent(wh_chatlog *c, const char *id, unsigned long now)
{
    /* Whatever became of it here meanwhile: one cancelled just as it arrived
     * did arrive. */
    int at = find(c, id);
    if (at < 0 || c->e[at].status == WH_CHAT_SENT) return;
    c->e[at].status = WH_CHAT_SENT;
    c->e[at].failure = WH_CHAT_NO_FAILURE;
    c->e[at].at = now;
    c->version++;
}

static void fail_all(wh_chatlog *c, int failure)
{
    int i;
    for (i = 0; i < c->count; i++) {
        if (!on_its_way(&c->e[i])) continue;
        c->e[i].status = WH_CHAT_FAILED;
        c->e[i].failure = (unsigned char)failure;
        c->version++;
    }
}

void wh_chatlog_failed(wh_chatlog *c, const char *id, int failure)
{
    if (wh_chatlog_sending(c, id)) fail_all(c, failure);
}

void wh_chatlog_cancel(wh_chatlog *c, const char *id)
{
    int at = find(c, id);
    if (at < 0) return;
    if (c->e[at].status == WH_CHAT_SENDING) {
        fail_all(c, WH_CHAT_CANCELLED);
    } else if (c->e[at].status == WH_CHAT_QUEUED) {
        c->e[at].status = WH_CHAT_FAILED;
        c->e[at].failure = WH_CHAT_CANCELLED;
        c->version++;
    }
}

void wh_chatlog_stop(wh_chatlog *c)
{
    fail_all(c, WH_CHAT_CANCELLED);
}

void wh_chatlog_retry(wh_chatlog *c, const char *id, unsigned long now)
{
    int at = find(c, id);
    int i, k;

    if (at < 0 || c->e[at].status != WH_CHAT_FAILED) return;
    /* To the end, by swapping it past each that follows, a byte at a time:
     * an entry is a kilobyte, too much for a small stack. */
    for (i = at; i + 1 < c->count; i++) {
        char *a = (char *)&c->e[i];
        char *b = (char *)&c->e[i + 1];
        for (k = 0; k < (int)sizeof(wh_chat_entry); k++) {
            char t = a[k];
            a[k] = b[k];
            b[k] = t;
        }
    }
    at = c->count - 1;
    c->e[at].status = WH_CHAT_QUEUED;
    c->e[at].failure = WH_CHAT_NO_FAILURE;
    c->e[at].at = now;
    c->version++;
}

int wh_chatlog_received(wh_chatlog *c, const char *id, const char *text, unsigned long now)
{
    wh_chat_entry *e;
    int i;

    for (i = 0; i < c->seen_count; i++) {
        if (same_text(c->seen[i], id)) return 0;
    }
    e = place(c);
    if (!e) return -1;
    write_entry(e, id, WH_CHAT_THEIRS, text, now);
    copy_text(c->seen[c->seen_next], id, WH_CHAT_ID_LEN + 1);
    c->seen_next = (c->seen_next + 1) % WH_CHATLOG_REMEMBERS;
    if (c->seen_count < WH_CHATLOG_REMEMBERS) c->seen_count++;
    c->version++;
    return 1;
}
