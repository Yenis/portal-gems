#include "mailbox.h"
#include "json.h"
#include "kdf.h"
#include "box.h"
#include "net.h"
#include "wordlist.h"

static unsigned long wh_strlen(const char *s)
{
    unsigned long n = 0;
    while (s[n]) n++;
    return n;
}

void wh_mailbox_init(wh_mailbox *m, wh_mailbox_bufs *bufs)
{
    m->b = bufs;
    m->ws.conn = 0;
    m->connect_ms = 30000;
    m->side[0] = '\0';
    m->their_side[0] = '\0';
    m->nameplate[0] = '\0';
    m->mailbox[0] = '\0';
    m->have_key = 0;
    m->have_their_side = 0;
    m->tx_phase = 0;
    m->rx_phase = 0;
    m->server_error = 0;
}

static int send_out(wh_mailbox *m)
{
    return wh_ws_send_text(&m->ws, m->b->out, wh_strlen(m->b->out));
}

/* The functions below come in two kinds that differ only here: with `wait`
 * they block until there is a message, without it they return
 * WH_MAILBOX_NOT_YET once what has arrived is used up. */

/* Read until a message of the wanted type arrives. `ack` and anything else
 * uninteresting is skipped. A server `error` aborts. */
static long read_type(wh_mailbox *m, const char *want, int wait)
{
    for (;;) {
        wh_json_val v;
        long n = wait ? wh_ws_recv_text(&m->ws, m->b->msg, sizeof(m->b->msg))
                      : wh_ws_take_text(&m->ws, m->b->msg, sizeof(m->b->msg));
        if (!wait && n == WH_WS_NOT_YET) return WH_MAILBOX_NOT_YET;
        if (n < 0) return -1;
        if (wh_json_get(m->b->msg, (unsigned long)n, "type", &v) != 0) continue;
        if (wh_json_streq(&v, "error")) {
            m->server_error = 1;
            return -1;
        }
        if (wh_json_streq(&v, want)) return n;
    }
}

static long wait_type(wh_mailbox *m, const char *want)
{
    return read_type(m, want, 1);
}

int wh_mailbox_connect(wh_mailbox *m, const char *host, unsigned int port,
                       const char *path, const char *appid)
{
    unsigned char b[5];
    wh_jw w;

    wh_net_random(b, sizeof(b));
    wh_hex(b, sizeof(b), m->side);

    if (wh_ws_connect_timeout(&m->ws, host, port, path, m->b->rx, sizeof(m->b->rx),
                              m->connect_ms) != 0) return -1;
    if (wait_type(m, "welcome") < 0) return -1;

    wh_jw_init(&w, m->b->out, sizeof(m->b->out));
    wh_jw_obj_open(&w);
    wh_jw_str(&w, "type", "bind");
    wh_jw_str(&w, "appid", appid);
    wh_jw_str(&w, "side", m->side);
    wh_jw_obj_close(&w);
    if (wh_jw_done(&w) != 0) return -1;
    return send_out(m);
}

/* Claim m->nameplate and open the mailbox the server names for it. */
static int claim_and_open(wh_mailbox *m)
{
    wh_jw w;
    wh_json_val v;

    wh_jw_init(&w, m->b->out, sizeof(m->b->out));
    wh_jw_obj_open(&w);
    wh_jw_str(&w, "type", "claim");
    wh_jw_str(&w, "nameplate", m->nameplate);
    wh_jw_obj_close(&w);
    if (wh_jw_done(&w) != 0 || send_out(m) != 0) return -1;

    if (wait_type(m, "claimed") < 0) return -1;
    if (wh_json_get(m->b->msg, wh_strlen(m->b->msg), "mailbox", &v) != 0) return -1;
    if (wh_json_str(&v, m->mailbox, sizeof(m->mailbox)) < 0) return -1;

    wh_jw_init(&w, m->b->out, sizeof(m->b->out));
    wh_jw_obj_open(&w);
    wh_jw_str(&w, "type", "open");
    wh_jw_str(&w, "mailbox", m->mailbox);
    wh_jw_obj_close(&w);
    if (wh_jw_done(&w) != 0) return -1;
    return send_out(m);
}

int wh_mailbox_claim(wh_mailbox *m, const char *code)
{
    unsigned long i = 0;

    /* The nameplate is everything before the first '-'. */
    while (code[i] && code[i] != '-' && i + 1 < sizeof(m->nameplate)) {
        m->nameplate[i] = code[i];
        i++;
    }
    m->nameplate[i] = '\0';
    if (i == 0) return -1;

    return claim_and_open(m);
}

/* Is this list entry the nameplate at the front of `code`? */
static int is_nameplate_of(const char *nameplate, unsigned long len, const char *code)
{
    unsigned long i;
    for (i = 0; i < len; i++) {
        if (code[i] == '\0' || code[i] == '-' || code[i] != nameplate[i]) return 0;
    }
    return len > 0 && (code[len] == '\0' || code[len] == '-');
}

int wh_mailbox_list_send(wh_mailbox *m)
{
    wh_jw w;
    wh_jw_init(&w, m->b->out, sizeof(m->b->out));
    wh_jw_obj_open(&w);
    wh_jw_str(&w, "type", "list");
    wh_jw_obj_close(&w);
    if (wh_jw_done(&w) != 0) return -1;
    return send_out(m);
}

static int read_list(wh_mailbox *m,
                     void (*each)(void *ctx, const char *nameplate, unsigned long len),
                     void *ctx, int wait)
{
    wh_json_val list, el, id;
    wh_json_iter it;
    int rc;
    long n = read_type(m, "nameplates", wait);

    if (n < 0) return (int)n;
    if (wh_json_get(m->b->msg, (unsigned long)n, "nameplates", &list) != 0) return -1;
    if (list.type != WH_JSON_ARRAY) return -1;

    rc = wh_json_array_first(&list, &it, &el);
    while (rc == 0) {
        if (wh_json_get(el.p, el.len, "id", &id) == 0 && id.type == WH_JSON_STRING) {
            each(ctx, id.p, id.len);
        }
        rc = wh_json_array_next(&list, &it, &el);
    }
    /* A list that turns malformed partway reads as "not there" past that
     * point, as it always has: the next pass asks again. */
    return 0;
}

int wh_mailbox_list_take(wh_mailbox *m,
                         void (*each)(void *ctx, const char *nameplate, unsigned long len),
                         void *ctx)
{
    return read_list(m, each, ctx, 0);
}

int wh_mailbox_idle(wh_mailbox *m)
{
    return read_type(m, "", 0) == WH_MAILBOX_NOT_YET ? 0 : -1;
}

/* The codes asked about, and which of them have turned up. */
typedef struct {
    const char *const *codes;
    int count;
    unsigned char *listed;
} asked_codes;

static void mark_listed(void *ctx, const char *nameplate, unsigned long len)
{
    asked_codes *a = (asked_codes *)ctx;
    int i;
    for (i = 0; i < a->count; i++) {
        if (!a->listed[i] && is_nameplate_of(nameplate, len, a->codes[i])) a->listed[i] = 1;
    }
}

int wh_mailbox_nameplates_listed(wh_mailbox *m, const char *const *codes,
                                 int count, unsigned char *listed)
{
    asked_codes asked;
    int i;

    for (i = 0; i < count; i++) {
        listed[i] = 0;
        if (codes[i][0] == '\0' || codes[i][0] == '-') return -1;
    }
    asked.codes = codes;
    asked.count = count;
    asked.listed = listed;
    if (wh_mailbox_list_send(m) != 0) return -1;
    return read_list(m, mark_listed, &asked, 1);
}

int wh_mailbox_nameplate_listed(wh_mailbox *m, const char *code)
{
    unsigned char listed;
    if (wh_mailbox_nameplates_listed(m, &code, 1, &listed) != 0) return -1;
    return listed;
}

int wh_mailbox_allocate(wh_mailbox *m, char *code_out, unsigned long cap)
{
    wh_jw w;
    wh_json_val v;

    wh_jw_init(&w, m->b->out, sizeof(m->b->out));
    wh_jw_obj_open(&w);
    wh_jw_str(&w, "type", "allocate");
    wh_jw_obj_close(&w);
    if (wh_jw_done(&w) != 0 || send_out(m) != 0) return -1;

    if (wait_type(m, "allocated") < 0) return -1;
    if (wh_json_get(m->b->msg, wh_strlen(m->b->msg), "nameplate", &v) != 0) return -1;
    if (wh_json_str(&v, m->nameplate, sizeof(m->nameplate)) < 0) return -1;

    if (wh_make_code(m->nameplate, code_out, cap) != 0) return -1;
    return claim_and_open(m);
}

/* Post one phase body, already hex-encoded. */
static int add_phase(wh_mailbox *m, const char *phase, const char *body_hex)
{
    wh_jw w;
    wh_jw_init(&w, m->b->out, sizeof(m->b->out));
    wh_jw_obj_open(&w);
    wh_jw_str(&w, "type", "add");
    wh_jw_str(&w, "phase", phase);
    wh_jw_str(&w, "body", body_hex);
    wh_jw_obj_close(&w);
    if (wh_jw_done(&w) != 0) return -1;
    return send_out(m);
}

/* A peer message in `phase`: its body as raw bytes. Messages echoed back
 * from our own side are ignored. */
static long read_phase_body(wh_mailbox *m, const char *phase,
                            unsigned char *out, unsigned long cap, int wait)
{
    for (;;) {
        wh_json_val v;
        long n = read_type(m, "message", wait);
        if (n < 0) return n;

        if (wh_json_get(m->b->msg, (unsigned long)n, "side", &v) != 0) continue;
        if (wh_json_streq(&v, m->side)) continue;  /* our own, echoed back */
        if (!m->have_their_side) {
            if (wh_json_str(&v, m->their_side, sizeof(m->their_side)) < 0) return -1;
            m->have_their_side = 1;
        }

        if (wh_json_get(m->b->msg, (unsigned long)n, "phase", &v) != 0) continue;
        if (!wh_json_streq(&v, phase)) continue;

        if (wh_json_get(m->b->msg, (unsigned long)n, "body", &v) != 0) return -1;
        return wh_unhex(v.p, v.len, out, cap);
    }
}

int wh_mailbox_pake_send(wh_mailbox *m, const char *appid, const char *code)
{
    unsigned char entropy[64];
    unsigned char msg1[WH_SPAKE2_MSG_LEN];
    unsigned char body[256];
    char hex1[WH_SPAKE2_MSG_LEN * 2 + 1];
    char body_hex[512];
    wh_jw w;

    wh_net_random(entropy, sizeof(entropy));
    wh_spake2_start(&m->pake, code, appid, entropy, msg1);
    wh_hex(msg1, sizeof(msg1), hex1);

    /* The pake body is plaintext JSON: {"pake_v1": "<hex>"} */
    wh_jw_init(&w, (char *)body, sizeof(body));
    wh_jw_obj_open(&w);
    wh_jw_str(&w, "pake_v1", hex1);
    wh_jw_obj_close(&w);
    if (wh_jw_done(&w) != 0) return -1;

    wh_hex(body, wh_strlen((const char *)body), body_hex);
    return add_phase(m, "pake", body_hex);
}

static int read_pake(wh_mailbox *m, int wait)
{
    unsigned char theirs[WH_SPAKE2_MSG_LEN];
    unsigned char body[256];
    long n = read_phase_body(m, "pake", body, sizeof(body) - 1, wait);

    if (n == WH_MAILBOX_NOT_YET) return WH_MAILBOX_NOT_YET;
    if (n <= 0) return -1;
    body[n] = '\0';

    {
        wh_json_val v;
        char hex2[WH_SPAKE2_MSG_LEN * 2 + 1];
        if (wh_json_get((const char *)body, (unsigned long)n, "pake_v1", &v) != 0) return -1;
        if (v.len >= sizeof(hex2)) return -1;
        if (wh_json_str(&v, hex2, sizeof(hex2)) < 0) return -1;
        if (wh_unhex(hex2, wh_strlen(hex2), theirs, sizeof(theirs)) != WH_SPAKE2_MSG_LEN) {
            return -1;
        }
    }

    if (wh_spake2_finish(&m->pake, theirs, m->key) != 0) return -1;
    m->have_key = 1;
    return 0;
}

int wh_mailbox_pake_take(wh_mailbox *m)
{
    return read_pake(m, 0);
}

int wh_mailbox_pake(wh_mailbox *m, const char *appid, const char *code)
{
    if (wh_mailbox_pake_send(m, appid, code) != 0) return -1;
    return read_pake(m, 1);
}

/* Encrypt `plaintext` under the phase key for our side and post it. */
static int send_encrypted(wh_mailbox *m, const char *phase,
                          const char *plaintext, unsigned long len)
{
    unsigned char pkey[32];
    unsigned char nonce[WH_NONCE_LEN];
    unsigned long wire_len = 0;

    if (!m->have_key) return -1;
    if (len > WH_PHASE_MAX) return -1;

    wh_derive_phase_key(m->side, m->key, phase, pkey);
    wh_net_random(nonce, sizeof(nonce));
    if (wh_box_seal(pkey, nonce, (const unsigned char *)plaintext, len,
                    m->b->work, sizeof(m->b->work),
                    m->b->wire, sizeof(m->b->wire), &wire_len) != 0) {
        return -1;
    }
    wh_hex(m->b->wire, wire_len, m->b->hex);
    return add_phase(m, phase, m->b->hex);
}

/* Receive and decrypt a phase message from the peer. */
static long read_encrypted(wh_mailbox *m, const char *phase,
                           char *out, unsigned long cap, int wait)
{
    unsigned char pkey[32];
    unsigned long plen = 0;
    long n;
    int rc;

    n = read_phase_body(m, phase, m->b->wire, sizeof(m->b->wire), wait);
    if (n == WH_MAILBOX_NOT_YET) return n;
    if (n < 0) return -1;

    wh_derive_phase_key(m->their_side, m->key, phase, pkey);
    rc = wh_box_open(pkey, m->b->wire, (unsigned long)n,
                     m->b->work, sizeof(m->b->work),
                     (unsigned char *)out, cap, &plen);
    if (rc == -2) return -2;   /* authentication failed: wrong code */
    if (rc != 0) return -1;
    return (long)plen;
}

/* Lower-case hex of exactly WH_ROT_FP_LEN digits, as the engine checks. */
static int is_fingerprint(const char *s)
{
    int i;
    for (i = 0; i < WH_ROT_FP_LEN; i++) {
        char c = s[i];
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return 0;
    }
    return s[WH_ROT_FP_LEN] == '\0';
}

/* The peer's hello, from its version message, as the engine's peer_hello:
 * anything missing, another version or malformed reads as a peer that does
 * not rotate. Note that wh_json_get looks only one level down each time. */
static int read_peer_hello(const char *plain, unsigned long n, wh_rot_hello *out)
{
    wh_json_val apps, field, v;
    unsigned long version = 0;

    if (wh_json_get(plain, n, "app_versions", &apps) != 0 || apps.type != WH_JSON_OBJECT) return 0;
    if (wh_json_get(apps.p, apps.len, "portalgems-rotation", &field) != 0 ||
        field.type != WH_JSON_OBJECT) return 0;
    if (wh_json_get(field.p, field.len, "v", &v) != 0 ||
        wh_json_u32(&v, &version) != 0 || version != 1) return 0;
    if (wh_json_get(field.p, field.len, "wants", &v) != 0 || v.type != WH_JSON_BOOL) return 0;
    out->wants = v.p[0] == 't';
    if (wh_json_get(field.p, field.len, "base", &v) != 0 || v.type != WH_JSON_STRING) return 0;
    if (wh_json_str(&v, out->base, sizeof(out->base)) != WH_ROT_FP_LEN) return 0;
    return is_fingerprint(out->base);
}

int wh_mailbox_version_send(wh_mailbox *m, const wh_rot_hello *ours)
{
    /* What the engine advertises (transfer.rs::AppVersion::new): protocol
     * v1 only, no transfer-v2. A paired connection adds the rotation field
     * beside it, which every other client ignores. */
    static const char VERSIONS[] =
        "{\"abilities\":[],\"app_versions\":{\"abilities\":[\"transfer-v1\"]}}";
    char mine[192];
    const char *body = VERSIONS;
    unsigned long len = sizeof(VERSIONS) - 1;

    if (ours) {
        static const char HEAD[] =
            "{\"abilities\":[],\"app_versions\":{\"abilities\":[\"transfer-v1\"],"
            "\"portalgems-rotation\":{\"v\":1,\"wants\":";
        unsigned long at = 0, i;
        const char *wants = ours->wants ? "true" : "false";
        if (!is_fingerprint(ours->base)) return -1;
        for (i = 0; HEAD[i]; i++) mine[at++] = HEAD[i];
        for (i = 0; wants[i]; i++) mine[at++] = wants[i];
        for (i = 0; ",\"base\":\""[i]; i++) mine[at++] = ",\"base\":\""[i];
        for (i = 0; i < WH_ROT_FP_LEN; i++) mine[at++] = ours->base[i];
        for (i = 0; "\"}}}"[i]; i++) mine[at++] = "\"}}}"[i];
        mine[at] = '\0';
        body = mine;
        len = at;
    }

    return send_encrypted(m, "version", body, len);
}

static int read_version(wh_mailbox *m, wh_rot_meeting *meeting, int wait)
{
    char plain[512];
    long n = read_encrypted(m, "version", plain, sizeof(plain), wait);

    if (n == -2 || n == WH_MAILBOX_NOT_YET) return (int)n;
    if (n < 0) return -1;

    if (meeting) {
        meeting->peer_has_hello = read_peer_hello(plain, (unsigned long)n, &meeting->peer);
        wh_rot_value(m->key, meeting->value);
    }
    return 0;
}

int wh_mailbox_version_take(wh_mailbox *m, wh_rot_meeting *meeting)
{
    return read_version(m, meeting, 0);
}

int wh_mailbox_version_paired(wh_mailbox *m, const wh_rot_hello *ours,
                              wh_rot_meeting *meeting)
{
    if (wh_mailbox_version_send(m, ours) != 0) return -1;
    return read_version(m, meeting, 1);
}

int wh_mailbox_version(wh_mailbox *m)
{
    return wh_mailbox_version_paired(m, (const wh_rot_hello *)0, (wh_rot_meeting *)0);
}

int wh_mailbox_send_phase(wh_mailbox *m, const char *plaintext,
                          unsigned long len)
{
    char phase[24];
    unsigned long v = m->tx_phase;
    char tmp[24];
    int d = 0, i;

    if (v == 0) {
        phase[0] = '0';
        phase[1] = '\0';
    } else {
        while (v > 0 && d < (int)sizeof(tmp)) { tmp[d++] = (char)('0' + (v % 10)); v /= 10; }
        for (i = 0; i < d; i++) phase[i] = tmp[d - 1 - i];
        phase[d] = '\0';
    }
    m->tx_phase++;
    return send_encrypted(m, phase, plaintext, len);
}

static long read_phase(wh_mailbox *m, char *out, unsigned long cap, int wait)
{
    /* Numeric phases arrive in order from a given peer; the engine tracks
     * them by counting. We do the same, using a separate counter from the
     * send side because the two directions are independent.
     *
     * This lives in the mailbox, not in a static. As a static it survived
     * from one transfer to the next, which is invisible in a command-line
     * tool that does one transfer per process and fatal in an application
     * that stays open: the second transfer waited for the phase number the
     * first had reached, while the peer dutifully sent phase 0, and both
     * sides waited for each other until something timed out. */
    char phase[24];
    unsigned long v = m->rx_phase;
    char tmp[24];
    int d = 0, i;

    if (v == 0) {
        phase[0] = '0';
        phase[1] = '\0';
    } else {
        while (v > 0 && d < (int)sizeof(tmp)) { tmp[d++] = (char)('0' + (v % 10)); v /= 10; }
        for (i = 0; i < d; i++) phase[i] = tmp[d - 1 - i];
        phase[d] = '\0';
    }
    {
        long n = read_encrypted(m, phase, out, cap, wait);
        if (n != WH_MAILBOX_NOT_YET) m->rx_phase++;
        return n;
    }
}

long wh_mailbox_recv_phase(wh_mailbox *m, char *out, unsigned long cap)
{
    return read_phase(m, out, cap, 1);
}

long wh_mailbox_take_phase(wh_mailbox *m, char *out, unsigned long cap)
{
    return read_phase(m, out, cap, 0);
}

int wh_mailbox_close(wh_mailbox *m, const char *mood)
{
    int confirmed = 0;
    wh_jw w;

    if (m->nameplate[0]) {
        /* Give the nameplate back so the number can be reused, as the
         * reference client does. */
        wh_jw_init(&w, m->b->out, sizeof(m->b->out));
        wh_jw_obj_open(&w);
        wh_jw_str(&w, "type", "release");
        wh_jw_str(&w, "nameplate", m->nameplate);
        wh_jw_obj_close(&w);
        if (wh_jw_done(&w) == 0) send_out(m);
    }

    if (m->mailbox[0]) {
        wh_jw_init(&w, m->b->out, sizeof(m->b->out));
        wh_jw_obj_open(&w);
        wh_jw_str(&w, "type", "close");
        wh_jw_str(&w, "mailbox", m->mailbox);
        wh_jw_str(&w, "mood", mood);
        wh_jw_obj_close(&w);
        if (wh_jw_done(&w) == 0) {
            send_out(m);
            /* Wait for the server to confirm. Without this the socket can be
             * dropped before the close is processed, and the peer sits
             * waiting for a channel that never ends - which looks, from the
             * other side, exactly like a transfer that did not finish. */
            confirmed = wait_type(m, "closed") >= 0;
        }
    }

    wh_ws_close(&m->ws);
    return confirmed ? 0 : -1;
}
