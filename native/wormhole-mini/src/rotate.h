/* Rotating the pairing secret, the C side (docs/PAIRING-ROTATION-DESIGN.md,
 * section 16).
 *
 * A counterpart of packages/core/src/rotation.ts, which holds the rules the
 * model verified, and of the exchange steps in pairedexchange.ts. Every
 * function here does what its namesake there does, on 32-byte secrets
 * instead of base64url strings; tests/test_rotate.c plays the named cases
 * of core's rotation.test.ts and pins the same vectors.
 *
 * A pairing holds up to three secrets. A device sends on `base` and looks
 * for the other device on all three; every completed paired transfer moves
 * both devices to a new secret derived from that transfer's session key.
 * What the caller must do around these functions, as in core:
 *
 * - One paired exchange per pairing at a time.
 * - Store what wh_rot_begin_send / wh_rot_begin_receive leave in the slots
 *   before the payload moves (sender) or before acknowledging (receiver),
 *   and what wh_rot_finish leaves once the transfer has completed.
 * - Store nothing for an exchange that does not rotate.
 *
 * Nothing here touches storage or the network. */
#ifndef WH_ROTATE_H
#define WH_ROTATE_H

#ifdef __cplusplus
extern "C" {
#endif

#define WH_ROT_SECRET_LEN 32
/* A fingerprint: 16 lower-case hex digits. */
#define WH_ROT_FP_LEN 16

/* What a side that stops a paired connection tells the other, as the
 * transfer protocol's {"error": ...}: CLOSED_REASON in
 * native/wormhole-core/src/paired.rs, which packages/core recognises. */
#define WH_ROT_CLOSED_REASON "the paired connection was closed"

/* A pairing's secrets. `candidate` and `old` count only when their flag is
 * set; a pairing made before rotation is one with only a base. */
typedef struct {
    unsigned char base[WH_ROT_SECRET_LEN];
    unsigned char candidate[WH_ROT_SECRET_LEN];
    unsigned char old[WH_ROT_SECRET_LEN];
    int has_candidate;
    int has_old;
} wh_rot_slots;

/* What a device says about rotation in a paired connection's version
 * record: "portalgems-rotation": {"v":1,"wants":...,"base":"..."}. */
typedef struct {
    int wants;                        /* asks for a rotation in this exchange */
    char base[WH_ROT_FP_LEN + 1];     /* fingerprint of the secret it sends on */
} wh_rot_hello;

/* What both sides learn once the key exchange and the version records are
 * done: the engine's PairedHandshake. */
typedef struct {
    int peer_has_hello;               /* zero: the peer does not know rotation */
    wh_rot_hello peer;
    unsigned char value[WH_ROT_SECRET_LEN];   /* the rotation value */
} wh_rot_meeting;

/* A rotating exchange in progress: core's Rotation. */
typedef struct {
    int rotates;
    unsigned char met[WH_ROT_SECRET_LEN];
    unsigned char next[WH_ROT_SECRET_LEN];
} wh_rot_exchange;

/* --- the rules (rotation.ts) ------------------------------------------- */

/* The secrets to look for the other device on, in order - base, candidate,
 * old - none twice, copied into `out`. Returns how many (1 to 3). */
int wh_rot_look_secrets(const wh_rot_slots *s,
                        unsigned char out[3][WH_ROT_SECRET_LEN]);

/* Whether `secret` is one of the slots' secrets. */
int wh_rot_holds(const wh_rot_slots *s, const unsigned char secret[WH_ROT_SECRET_LEN]);

/* afterHandshake for the receiving side: base the secret they met on,
 * candidate the next one, no old. Returns 0, or -1 (and changes nothing) if
 * `met` is not one of the slots' secrets. */
int wh_rot_after_handshake_receive(wh_rot_slots *s,
                                   const unsigned char met[WH_ROT_SECRET_LEN],
                                   const unsigned char next[WH_ROT_SECRET_LEN]);

/* afterHandshake for the sending side: old the receiver's secret (none if it
 * is the one they met on), base the secret they met on, candidate the next
 * one. Returns 0, or -1 (and changes nothing) if `met` is not the base. */
int wh_rot_after_handshake_send(wh_rot_slots *s,
                                const unsigned char met[WH_ROT_SECRET_LEN],
                                const unsigned char next[WH_ROT_SECRET_LEN],
                                const unsigned char peer_base[WH_ROT_SECRET_LEN]);

/* afterCompletion: base the candidate, old the secret they met on, no
 * candidate - only if base and candidate are still this exchange's. Returns
 * 1 if the slots moved, 0 if they were left alone. */
int wh_rot_after_completion(wh_rot_slots *s,
                            const unsigned char met[WH_ROT_SECRET_LEN],
                            const unsigned char next[WH_ROT_SECRET_LEN]);

/* baseFingerprint: the first 8 bytes of HMAC-SHA256(secret,
 * "portalgems-base-v1") as 16 lower-case hex digits and a NUL. */
void wh_rot_fingerprint(const unsigned char secret[WH_ROT_SECRET_LEN],
                        char out[WH_ROT_FP_LEN + 1]);

/* secretForFingerprint: which of the slots' secrets `fp` names, copied into
 * `out`. Returns 0, or -1 if none does. */
int wh_rot_secret_for_fingerprint(const wh_rot_slots *s, const char *fp,
                                  unsigned char out[WH_ROT_SECRET_LEN]);

/* senderFingerprintMatches: a sender sends on its base, so its fingerprint
 * must name the secret the two met on. */
int wh_rot_sender_matches(const unsigned char met[WH_ROT_SECRET_LEN], const char *fp);

/* helloFor: this device's hello, from the secret it sends on. */
void wh_rot_hello_for(const unsigned char base[WH_ROT_SECRET_LEN], int wants,
                      wh_rot_hello *out);

/* rotationAgreed: the peer sent a hello, and at least one side asked. */
int wh_rot_agreed(const wh_rot_hello *ours, const wh_rot_meeting *meeting);

/* The rotation value: HKDF-SHA256 of the session key (the wormhole key the
 * PAKE gave), no salt, info "portalgems-rotate-value-v1", 32 bytes. Both
 * sides derive it; nobody else can. */
void wh_rot_value(const unsigned char session_key[WH_ROT_SECRET_LEN],
                  unsigned char out[WH_ROT_SECRET_LEN]);

/* nextSecret: HMAC-SHA256(met, "portalgems-rotate-v1" || value). */
void wh_rot_next_secret(const unsigned char met[WH_ROT_SECRET_LEN],
                        const unsigned char value[WH_ROT_SECRET_LEN],
                        unsigned char out[WH_ROT_SECRET_LEN]);

/* --- an exchange (pairedexchange.ts) ----------------------------------- */

/* Return codes of the two begin functions. */
#define WH_ROT_OK            0
/* PAIRED_OUT_OF_STEP: the receiver named a secret this device does not
 * hold. Stop the exchange - closing it with WH_ROT_CLOSED_REASON - and
 * store nothing. */
#define WH_ROT_OUT_OF_STEP  -1
/* PAIRED_WRONG_FINGERPRINT: the sender is not on the secret the two met on.
 * The same. */
#define WH_ROT_WRONG_FP     -2

/* Sender, once the paired connection is open on a code from the slots'
 * base: beginPairedSend. If the two rotate, the slots now hold the
 * handshake - store them before sending - and `x` the exchange to finish.
 * If not, `x->rotates` is zero and the slots are unchanged. */
int wh_rot_begin_send(wh_rot_slots *s, const wh_rot_meeting *meeting,
                      wh_rot_exchange *x);

/* Receiver, once the paired connection is open on a code from `met`, one of
 * the slots' secrets: beginPairedReceive. The same, stored before
 * acknowledging. */
int wh_rot_begin_receive(wh_rot_slots *s,
                         const unsigned char met[WH_ROT_SECRET_LEN],
                         const wh_rot_meeting *meeting, wh_rot_exchange *x);

/* Either side, once the transfer has completed: the completion to store, if
 * the exchange rotated. Returns 1 if the slots changed. */
int wh_rot_finish(wh_rot_slots *s, const wh_rot_exchange *x);

/* pairingSecret: the secret a new pairing is stored with, from the exchange
 * that completed it, in `out`. The pairing secret itself if the other side
 * does not rotate; the next secret if both do, so a photo of the pairing
 * code is spent. Returns WH_ROT_OK, or WH_ROT_WRONG_FP if the other side's
 * fingerprint does not name `initial`. */
int wh_rot_pairing_secret(const unsigned char initial[WH_ROT_SECRET_LEN],
                          const wh_rot_meeting *meeting,
                          unsigned char out[WH_ROT_SECRET_LEN]);

/* What to send in a transfer's version record: transferHello, which always
 * asks to rotate. A pairing sends the same, made from the pairing secret. */
#define wh_rot_transfer_hello(slots, out) wh_rot_hello_for((slots)->base, 1, (out))

/* Paired transfers in a row that never met before the failure message
 * suggests pairing again: PAIR_AGAIN_AFTER_MISSES. */
#define WH_ROT_PAIR_AGAIN_AFTER_MISSES 3

#ifdef __cplusplus
}
#endif
#endif /* WH_ROTATE_H */
