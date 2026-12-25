#include "pair.h"
#include "base64.h"
#include "json.h"
#include "kdf.h"
#include "sha256.h"

static const char PREFIX[] = "PGPAIR1:";
#define PREFIX_LEN (sizeof(PREFIX) - 1)

static unsigned long pair_strlen(const char *s)
{
    unsigned long n = 0;
    while (s[n]) n++;
    return n;
}

/* Decimal, most significant digit first. Returns the digit count. */
static int put_decimal(unsigned long v, char *out)
{
    char tmp[24];
    int n = 0, i;
    do {
        tmp[n++] = (char)('0' + (v % 10));
        v /= 10;
    } while (v > 0 && n < (int)sizeof(tmp));
    for (i = 0; i < n; i++) out[i] = tmp[n - 1 - i];
    return n;
}

unsigned long wh_pair_bucket(unsigned long unix_seconds)
{
    return unix_seconds / WH_PAIR_BUCKET_SECONDS;
}

void wh_pair_derive_code(const unsigned char secret[WH_PAIR_SECRET_LEN],
                         unsigned long bucket, char out[WH_PAIR_CODE_MAX])
{
    wh_pair_derive_attempt(secret, bucket, 0, out);
}

unsigned int wh_pair_next_attempt(const wh_pair_send_marker *marker,
                                  unsigned long bucket)
{
    if (!marker || !marker->pending || marker->bucket != bucket) return 0;
    if (marker->attempt + 1 >= WH_PAIR_CODE_ATTEMPTS) return WH_PAIR_CODE_ATTEMPTS - 1;
    return marker->attempt + 1;
}

void wh_pair_derive_attempt(const unsigned char secret[WH_PAIR_SECRET_LEN],
                            unsigned long bucket, unsigned int attempt,
                            char out[WH_PAIR_CODE_MAX])
{
    static const char LABEL[] = "portalgems-code-v1:";
    /* Two decimal numbers of up to 24 digits each, and the colon. */
    char msg[sizeof(LABEL) + 24 + 1 + 24];
    unsigned char mac[WH_SHA256_LEN];
    char hex[21];
    unsigned long n = sizeof(LABEL) - 1;
    unsigned long u32;
    int i, o;

    for (i = 0; i < (int)(sizeof(LABEL) - 1); i++) msg[i] = LABEL[i];
    n += (unsigned long)put_decimal(bucket, msg + n);
    /* Attempt 0 adds nothing, so it stays the code every release derived. */
    if (attempt != 0) {
        msg[n++] = ':';
        n += (unsigned long)put_decimal((unsigned long)attempt, msg + n);
    }

    wh_hmac_sha256(secret, WH_PAIR_SECRET_LEN, (const unsigned char *)msg, n, mac);

    /* Big-endian, then into the 8-digit range 10000000..99999999 - a
     * nameplate that can never collide with the short ones a server hands
     * out, and whose length never varies. */
    u32 = ((unsigned long)mac[0] << 24) | ((unsigned long)mac[1] << 16) |
          ((unsigned long)mac[2] << 8) | (unsigned long)mac[3];
    u32 &= 0xffffffffUL;
    o = put_decimal(10000000UL + (u32 % 90000000UL), out);

    wh_hex(mac + 4, 10, hex);
    out[o++] = '-';
    for (i = 0; i < 10; i++) out[o++] = hex[i];
    out[o++] = '-';
    for (i = 10; i < 20; i++) out[o++] = hex[i];
    out[o] = '\0';
}

long wh_pair_encode(const wh_pair_payload *p, char *out, unsigned long cap)
{
    char json[WH_PAIR_JSON_MAX];
    char secret_b64[48];
    wh_jw w;
    long n;

    if (wh_base64url_encode(p->secret, WH_PAIR_SECRET_LEN,
                            secret_b64, sizeof(secret_b64)) < 0) return -1;

    /* Key order and the absence of whitespace match JSON.stringify, so the
     * same payload encodes to the same string on every platform. */
    wh_jw_init(&w, json, sizeof(json));
    wh_jw_obj_open(&w);
    wh_jw_u32(&w, "v", 1);
    wh_jw_str(&w, "name", p->name);
    wh_jw_str(&w, "secret", secret_b64);
    /* Written only when set: a payload without it has to encode to exactly
     * the bytes every earlier version produced, or two builds stop agreeing
     * on what a pairing code says. */
    if (p->wants_message) wh_jw_str(&w, "hs", "msg");
    if (p->max_text) wh_jw_u32(&w, "mt", p->max_text);
    wh_jw_obj_close(&w);
    if (wh_jw_done(&w) != 0) return -1;

    if (cap < PREFIX_LEN + 1) return -1;
    {
        unsigned long i;
        for (i = 0; i < PREFIX_LEN; i++) out[i] = PREFIX[i];
    }
    n = wh_base64url_encode((const unsigned char *)json, pair_strlen(json),
                            out + PREFIX_LEN, cap - PREFIX_LEN);
    if (n < 0) return -1;
    return (long)PREFIX_LEN + n;
}

static int is_space(char c)
{
    return c == ' ' || c == '\t' || c == '\r' || c == '\n';
}

static int pair_streq(const char *a, const char *b)
{
    unsigned long i = 0;
    while (a[i] && a[i] == b[i]) i++;
    return a[i] == '\0' && b[i] == '\0';
}

static void copy_str(char *dst, unsigned long cap, const char *src)
{
    unsigned long i = 0;
    while (src[i] && i + 1 < cap) { dst[i] = src[i]; i++; }
    dst[i] = '\0';
}

static int is_blank(char c)
{
    return c == ' ';
}

void wh_pair_clean_name(char *name)
{
    unsigned long i, start = 0, len;

    for (i = 0; name[i]; i++) {
        unsigned char c = (unsigned char)name[i];
        if (c < 0x20 || c == 0x7f) name[i] = ' ';
    }
    while (is_blank(name[start])) start++;
    len = 0;
    while (name[start + len]) {
        name[len] = name[start + len];
        len++;
    }
    name[len] = '\0';

    if (len > WH_PAIR_NAME_KEEP) {
        /* A byte of the form 10xxxxxx continues the character before it, so
         * a cut there would split that character: back up to where it began,
         * and leave all of it out. */
        unsigned long cut = WH_PAIR_NAME_KEEP;
        while (cut > 0 && ((unsigned char)name[cut] & 0xc0) == 0x80) cut--;
        name[cut] = '\0';
        len = cut;
    }
    while (len > 0 && is_blank(name[len - 1])) name[--len] = '\0';
}

/* An announced text ceiling, as core's readMaxText: a positive whole
 * number, or 0 for anything else, absent included. */
static unsigned long read_max_text(const char *json, unsigned long len)
{
    wh_json_val v;
    unsigned long mt = 0;
    if (wh_json_get(json, len, "mt", &v) != 0 || wh_json_u32(&v, &mt) != 0) return 0;
    return mt;
}

/* A received name: cleaned, and never empty. */
static void clean_received(char *name, unsigned long cap)
{
    wh_pair_clean_name(name);
    if (name[0] == '\0') copy_str(name, cap, WH_PAIR_UNNAMED);
}

int wh_pair_decode(const char *text, unsigned long len, wh_pair_payload *out)
{
    char json[WH_PAIR_JSON_MAX];
    char secret_b64[64];
    unsigned char secret[WH_PAIR_SECRET_LEN + 8];
    wh_json_val v;
    unsigned long start = 0, end = len, i;
    unsigned long version = 0;
    long n;

    while (start < end && is_space(text[start])) start++;
    while (end > start && is_space(text[end - 1])) end--;

    if (end - start < PREFIX_LEN) return -1;
    for (i = 0; i < PREFIX_LEN; i++) {
        if (text[start + i] != PREFIX[i]) return -1;
    }
    start += PREFIX_LEN;

    n = wh_base64url_decode(text + start, end - start,
                            (unsigned char *)json, sizeof(json) - 1);
    if (n <= 0) return -1;
    json[n] = '\0';

    if (wh_json_get(json, (unsigned long)n, "v", &v) != 0) return -1;
    if (wh_json_u32(&v, &version) != 0 || version != 1) return -1;

    if (wh_json_get(json, (unsigned long)n, "secret", &v) != 0) return -1;
    if (wh_json_str(&v, secret_b64, sizeof(secret_b64)) < 0) return -1;
    if (wh_base64url_decode(secret_b64, pair_strlen(secret_b64),
                            secret, sizeof(secret)) != WH_PAIR_SECRET_LEN) return -1;

    if (wh_json_get(json, (unsigned long)n, "name", &v) != 0) return -1;
    if (v.type != WH_JSON_STRING) return -1;
    if (wh_json_str(&v, out->name, sizeof(out->name)) < 0) {
        copy_str(out->name, sizeof(out->name), WH_PAIR_UNNAMED);
    }
    clean_received(out->name, sizeof(out->name));

    /* Absent, or anything this build does not know, reads as "send a file":
     * a form it cannot produce must not stop it pairing the way it can. */
    out->wants_message = 0;
    if (wh_json_get(json, (unsigned long)n, "hs", &v) == 0 &&
        v.type == WH_JSON_STRING) {
        char form[16];
        if (wh_json_str(&v, form, sizeof(form)) >= 0 &&
            pair_streq(form, "msg")) {
            out->wants_message = 1;
        }
    }

    out->max_text = read_max_text(json, (unsigned long)n);

    for (i = 0; i < WH_PAIR_SECRET_LEN; i++) out->secret[i] = secret[i];
    return 0;
}

long wh_pair_handshake_encode(const char *name, unsigned long max_text,
                              char *out, unsigned long cap)
{
    wh_jw w;
    wh_jw_init(&w, out, cap);
    wh_jw_obj_open(&w);
    wh_jw_u32(&w, "v", 1);
    wh_jw_str(&w, "name", name);
    if (max_text) wh_jw_u32(&w, "mt", max_text);
    wh_jw_obj_close(&w);
    if (wh_jw_done(&w) != 0) return -1;
    return (long)pair_strlen(out);
}

int wh_pair_handshake_decode(const char *json, unsigned long len,
                             char *name, unsigned long cap,
                             unsigned long *max_text)
{
    wh_json_val v;
    unsigned long version = 0;

    if (wh_json_get(json, len, "v", &v) != 0) return -1;
    if (wh_json_u32(&v, &version) != 0 || version != 1) return -1;
    if (wh_json_get(json, len, "name", &v) != 0) return -1;
    if (v.type != WH_JSON_STRING) return -1;
    if (wh_json_str(&v, name, cap) < 0) {
        copy_str(name, cap, WH_PAIR_UNNAMED);
    }
    clean_received(name, cap);
    if (max_text) *max_text = read_max_text(json, len);
    return 0;
}
