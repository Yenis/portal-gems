#include "paired.h"
#include "net.h"
#include "xfer.h"

/* The PAKE is where a waiting side blocks: wh_mailbox_pake posts ours and
 * then reads theirs, which only arrives once a peer has joined. The version
 * exchange straight after it is one round trip. Both run under `timeout_ms`,
 * and the platform default is restored whatever happens. */
static int handshake_within(wh_mailbox *m, const char *appid, const char *code,
                            unsigned long timeout_ms, const wh_rot_hello *hello,
                            wh_rot_meeting *meeting)
{
    int rc;

    wh_net_set_read_timeout(timeout_ms);
    rc = wh_mailbox_pake(m, appid, code);
    if (rc == 0) rc = wh_mailbox_version_paired(m, hello, meeting);
    wh_net_set_read_timeout(0);
    return rc;
}

void wh_paired_close_refused(wh_mailbox *m)
{
    wh_xfer_reject(m, WH_ROT_CLOSED_REASON);
    wh_mailbox_close(m, "errory");
}

int wh_paired_open_sender(wh_mailbox *m, const wh_paired_server *srv,
                          const unsigned char secret[WH_PAIR_SECRET_LEN],
                          unsigned int attempt, char code[WH_PAIR_CODE_MAX],
                          const wh_rot_hello *hello, wh_rot_meeting *meeting)
{
    unsigned long started = wh_net_unix_time();
    int rc;

    wh_pair_derive_attempt(secret, wh_pair_bucket(started), attempt, code);

    if (wh_mailbox_connect(m, srv->host, srv->port, srv->path, srv->appid) != 0) return -1;
    /* Claiming creates the nameplate if the receiver has not been by yet;
     * its polling finds it on the next pass. */
    if (wh_mailbox_claim(m, code) != 0) {
        wh_mailbox_close(m, "errory");
        return -1;
    }

    rc = handshake_within(m, srv->appid, code, WH_PAIRED_SEND_TIMEOUT_MS, hello, meeting);
    if (rc == -2) {
        wh_mailbox_close(m, "scary");
        return -2;
    }
    if (rc != 0) {
        /* A read that ran out the whole window means nobody came; anything
         * sooner is a real failure worth reporting as one. */
        int timed_out = wh_net_unix_time() - started >= WH_PAIRED_SEND_TIMEOUT_MS / 1000UL - 1;
        wh_mailbox_close(m, "lonely");
        return timed_out ? -3 : -1;
    }
    return 0;
}

/* Every code a pass looks on: secrets in the order given, then buckets -
 * the current one before its neighbours - then attempts. Static, like the
 * mailbox buffers: 27 codes are most of a kilobyte, and the phone's worker
 * thread may have 8 KB of stack. */
#define MAX_CODES (WH_PAIRED_MAX_SECRETS * 3 * WH_PAIR_CODE_ATTEMPTS)
static char g_codes[MAX_CODES][WH_PAIR_CODE_MAX];
static const char *g_code_ptrs[MAX_CODES];
static unsigned char g_listed[MAX_CODES];

static void copy_code(char *dst, const char *src)
{
    int i = 0;
    while (src[i] && i < WH_PAIR_CODE_MAX - 1) { dst[i] = src[i]; i++; }
    dst[i] = '\0';
}

int wh_paired_open_receiver(wh_mailbox *m, const wh_paired_server *srv,
                            const unsigned char *secrets, int count,
                            char code[WH_PAIR_CODE_MAX], int *met,
                            const wh_rot_hello *hello, wh_rot_meeting *meeting)
{
    unsigned long deadline = wh_net_unix_time() + WH_PAIRED_RECEIVE_TIMEOUT_S;
    wh_mailbox_bufs *bufs = m->b;
    wh_rot_meeting local;
    int connected = 0;
    int list_failures = 0;
    int per_secret = 3 * WH_PAIR_CODE_ATTEMPTS;
    int total;

    if (count < 1 || count > WH_PAIRED_MAX_SECRETS) return -1;
    if (!meeting) meeting = &local;
    total = count * per_secret;

    while (wh_net_unix_time() < deadline) {
        /* Recomputed each pass, so a poll that runs across a bucket boundary
         * follows the clock rather than chasing codes nobody will use again. */
        unsigned long b = wh_pair_bucket(wh_net_unix_time());
        unsigned long buckets[3];
        int i;
        buckets[0] = b;
        buckets[1] = b - 1;
        buckets[2] = b + 1;

        for (i = 0; i < total; i++) {
            int within = i % per_secret;
            wh_pair_derive_attempt(secrets + (i / per_secret) * WH_PAIR_SECRET_LEN,
                                   buckets[within / WH_PAIR_CODE_ATTEMPTS],
                                   (unsigned int)(within % WH_PAIR_CODE_ATTEMPTS),
                                   g_codes[i]);
            g_code_ptrs[i] = g_codes[i];
        }

        if (wh_net_cancelled()) {
            if (connected) wh_mailbox_close(m, "errory");
            return -1;
        }

        /* One connection serves the "what is there?" question; a claim uses
         * it up, and a fresh one is made for the next. */
        if (!connected) {
            wh_mailbox_init(m, bufs);
            if (wh_mailbox_connect(m, srv->host, srv->port, srv->path, srv->appid) != 0) {
                return -1;
            }
            connected = 1;
        }

        if (wh_mailbox_nameplates_listed(m, g_code_ptrs, total, g_listed) != 0) {
            /* The connection may be what failed; start over with a fresh one
             * rather than trusting it for the next question. If fresh ones
             * fail too - a server whose list will not fit one message, say -
             * polling harder will not help. */
            wh_mailbox_close(m, "errory");
            connected = 0;
            if (++list_failures >= 3) return -1;
            continue;
        }
        list_failures = 0;

        for (i = 0; i < total; i++) {
            const unsigned char *secret;
            int rc;

            if (!g_listed[i]) continue;
            if (wh_net_cancelled()) {
                if (connected) wh_mailbox_close(m, "errory");
                return -1;
            }
            if (!connected) {
                wh_mailbox_init(m, bufs);
                if (wh_mailbox_connect(m, srv->host, srv->port, srv->path,
                                       srv->appid) != 0) {
                    return -1;
                }
            }
            connected = 0;   /* whatever happens next uses this one up */

            if (wh_mailbox_claim(m, g_codes[i]) != 0) {
                /* Claimed by two others already, or gone in between: either
                 * way, not our transfer. */
                wh_mailbox_close(m, "errory");
                continue;
            }
            rc = handshake_within(m, srv->appid, g_codes[i], WH_PAIRED_ATTEMPT_TIMEOUT_MS,
                                  hello, meeting);
            if (rc != 0) {
                /* A stale nameplate from a sender that died, or a peer
                 * holding a different secret. Leave it and keep looking. */
                wh_mailbox_close(m, rc == -2 ? "scary" : "errory");
                continue;
            }

            secret = secrets + (i / per_secret) * WH_PAIR_SECRET_LEN;
            if (hello && (!meeting->peer_has_hello ||
                          !wh_rot_sender_matches(secret, meeting->peer.base))) {
                /* Someone who holds this secret but does not send on it, or
                 * does not say - a copy, or a bug. Not the device we are
                 * waiting for. */
                wh_paired_close_refused(m);
                continue;
            }
            copy_code(code, g_codes[i]);
            *met = i / per_secret;
            return 0;
        }
    }

    if (connected) wh_mailbox_close(m, "lonely");
    return -3;
}
