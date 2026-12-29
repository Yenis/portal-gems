#include "rotate.h"
#include "kdf.h"
#include "sha256.h"

#define LEN WH_ROT_SECRET_LEN

static void copy32(unsigned char *dst, const unsigned char *src)
{
    int i;
    for (i = 0; i < LEN; i++) dst[i] = src[i];
}

static int same32(const unsigned char *a, const unsigned char *b)
{
    int i;
    for (i = 0; i < LEN; i++) {
        if (a[i] != b[i]) return 0;
    }
    return 1;
}

static int same_str(const char *a, const char *b)
{
    unsigned long i = 0;
    while (a[i] && a[i] == b[i]) i++;
    return a[i] == b[i];
}

int wh_rot_look_secrets(const wh_rot_slots *s, unsigned char out[3][LEN])
{
    int n = 0, i;
    const unsigned char *each[3];
    int have[3];

    each[0] = s->base;      have[0] = 1;
    each[1] = s->candidate; have[1] = s->has_candidate;
    each[2] = s->old;       have[2] = s->has_old;

    for (i = 0; i < 3; i++) {
        int k, dup = 0;
        if (!have[i]) continue;
        for (k = 0; k < n; k++) {
            if (same32(out[k], each[i])) dup = 1;
        }
        if (!dup) copy32(out[n++], each[i]);
    }
    return n;
}

int wh_rot_holds(const wh_rot_slots *s, const unsigned char secret[LEN])
{
    return same32(s->base, secret) ||
           (s->has_candidate && same32(s->candidate, secret)) ||
           (s->has_old && same32(s->old, secret));
}

int wh_rot_after_handshake_receive(wh_rot_slots *s, const unsigned char met[LEN],
                                   const unsigned char next[LEN])
{
    /* The receiver knows exactly where the sender is: on `met`, and on
     * `next` if the exchange completes. So that is all it keeps. */
    if (!wh_rot_holds(s, met)) return -1;
    copy32(s->base, met);
    copy32(s->candidate, next);
    s->has_candidate = 1;
    s->has_old = 0;
    return 0;
}

int wh_rot_after_handshake_send(wh_rot_slots *s, const unsigned char met[LEN],
                                const unsigned char next[LEN],
                                const unsigned char peer_base[LEN])
{
    /* The sender knows the receiver holds `met`, but the receiver may still
     * send on something else: an earlier exchange it completed whose
     * acknowledgement never arrived. Its fingerprint named that secret, and
     * the sender keeps it as `old`. Copied before anything is written, since
     * `peer_base` may point into the slots themselves. */
    unsigned char peer[LEN];
    if (!same32(s->base, met)) return -1;
    copy32(peer, peer_base);
    copy32(s->candidate, next);
    s->has_candidate = 1;
    if (same32(peer, met)) {
        s->has_old = 0;
    } else {
        copy32(s->old, peer);
        s->has_old = 1;
    }
    return 0;
}

int wh_rot_after_completion(wh_rot_slots *s, const unsigned char met[LEN],
                            const unsigned char next[LEN])
{
    /* Anything but this exchange's handshake in the slots means another
     * exchange came in between, which callers never allow: leave it. */
    if (!same32(s->base, met) || !s->has_candidate || !same32(s->candidate, next)) return 0;
    copy32(s->old, met);
    s->has_old = 1;
    copy32(s->base, next);
    s->has_candidate = 0;
    return 1;
}

void wh_rot_fingerprint(const unsigned char secret[LEN], char out[WH_ROT_FP_LEN + 1])
{
    static const char LABEL[] = "portalgems-base-v1";
    unsigned char mac[WH_SHA256_LEN];
    wh_hmac_sha256(secret, LEN, (const unsigned char *)LABEL, sizeof(LABEL) - 1, mac);
    wh_hex(mac, WH_ROT_FP_LEN / 2, out);
}

int wh_rot_secret_for_fingerprint(const wh_rot_slots *s, const char *fp,
                                  unsigned char out[LEN])
{
    unsigned char look[3][LEN];
    char each[WH_ROT_FP_LEN + 1];
    int n = wh_rot_look_secrets(s, look), i;

    for (i = 0; i < n; i++) {
        wh_rot_fingerprint(look[i], each);
        if (same_str(each, fp)) {
            copy32(out, look[i]);
            return 0;
        }
    }
    return -1;
}

int wh_rot_sender_matches(const unsigned char met[LEN], const char *fp)
{
    char mine[WH_ROT_FP_LEN + 1];
    wh_rot_fingerprint(met, mine);
    return same_str(mine, fp);
}

void wh_rot_hello_for(const unsigned char base[LEN], int wants, wh_rot_hello *out)
{
    out->wants = wants ? 1 : 0;
    wh_rot_fingerprint(base, out->base);
}

int wh_rot_agreed(const wh_rot_hello *ours, const wh_rot_meeting *meeting)
{
    return meeting->peer_has_hello && (ours->wants || meeting->peer.wants);
}

void wh_rot_value(const unsigned char session_key[LEN], unsigned char out[LEN])
{
    wh_derive_key_str(session_key, "portalgems-rotate-value-v1", out);
}

void wh_rot_next_secret(const unsigned char met[LEN], const unsigned char value[LEN],
                        unsigned char out[LEN])
{
    static const char LABEL[] = "portalgems-rotate-v1";
    unsigned char msg[sizeof(LABEL) - 1 + LEN];
    unsigned long i;
    for (i = 0; i < sizeof(LABEL) - 1; i++) msg[i] = (unsigned char)LABEL[i];
    for (i = 0; i < LEN; i++) msg[sizeof(LABEL) - 1 + i] = value[i];
    wh_hmac_sha256(met, LEN, msg, sizeof(msg), out);
}

int wh_rot_begin_send(wh_rot_slots *s, const wh_rot_meeting *meeting, wh_rot_exchange *x)
{
    wh_rot_hello ours;
    unsigned char peer_base[LEN];
    wh_rot_slots after;

    x->rotates = 0;
    wh_rot_transfer_hello(s, &ours);
    if (!wh_rot_agreed(&ours, meeting)) return WH_ROT_OK;
    if (wh_rot_secret_for_fingerprint(s, meeting->peer.base, peer_base) != 0) {
        return WH_ROT_OUT_OF_STEP;
    }
    copy32(x->met, s->base);
    wh_rot_next_secret(x->met, meeting->value, x->next);
    after = *s;
    if (wh_rot_after_handshake_send(&after, x->met, x->next, peer_base) != 0) {
        return WH_ROT_OUT_OF_STEP;
    }
    *s = after;
    x->rotates = 1;
    return WH_ROT_OK;
}

int wh_rot_begin_receive(wh_rot_slots *s, const unsigned char met[LEN],
                         const wh_rot_meeting *meeting, wh_rot_exchange *x)
{
    wh_rot_hello ours;
    wh_rot_slots after;

    x->rotates = 0;
    wh_rot_transfer_hello(s, &ours);
    if (!wh_rot_agreed(&ours, meeting)) return WH_ROT_OK;
    if (!wh_rot_sender_matches(met, meeting->peer.base)) return WH_ROT_WRONG_FP;
    copy32(x->met, met);
    wh_rot_next_secret(x->met, meeting->value, x->next);
    after = *s;
    if (wh_rot_after_handshake_receive(&after, x->met, x->next) != 0) {
        return WH_ROT_WRONG_FP;
    }
    *s = after;
    x->rotates = 1;
    return WH_ROT_OK;
}

int wh_rot_finish(wh_rot_slots *s, const wh_rot_exchange *x)
{
    if (!x->rotates) return 0;
    return wh_rot_after_completion(s, x->met, x->next);
}

int wh_rot_pairing_secret(const unsigned char initial[LEN], const wh_rot_meeting *meeting,
                          unsigned char out[LEN])
{
    wh_rot_hello ours;
    wh_rot_hello_for(initial, 1, &ours);
    if (!wh_rot_agreed(&ours, meeting)) {
        copy32(out, initial);
        return WH_ROT_OK;
    }
    if (!same_str(meeting->peer.base, ours.base)) return WH_ROT_WRONG_FP;
    wh_rot_next_secret(initial, meeting->value, out);
    return WH_ROT_OK;
}
