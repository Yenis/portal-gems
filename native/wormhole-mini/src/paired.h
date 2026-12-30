/* Meeting a paired device on a derived code.
 *
 * Both sides of a paired transfer - and the handshake that finishes pairing -
 * open an ordinary wormhole, just on a code neither of them typed: the one
 * wh_pair_derive_code gives for the current five-minute bucket. The sender
 * claims it outright; the receiver polls the buckets either side of its own
 * clock, because two clocks rarely agree to the second. These mirror
 * completePairingAsScanner / waitForPairingAsDisplayer and the paired flows
 * in the apps, including their timeouts. */
#ifndef WH_PAIRED_H
#define WH_PAIRED_H

#include "mailbox.h"
#include "pair.h"
#include "rotate.h"

#ifdef __cplusplus
extern "C" {
#endif

/* PAIRED_SEND_TIMEOUT_MS and PAIRED_RECEIVE_TIMEOUT_MS in
 * packages/core/src/pairing.ts, and SILENCE_LIMIT in
 * native/wormhole-core/src/paired.rs. */
#define WH_PAIRED_SEND_TIMEOUT_MS    45000UL
#define WH_PAIRED_RECEIVE_TIMEOUT_S  60UL
#define WH_PAIRED_ATTEMPT_TIMEOUT_MS 10000UL

typedef struct {
    const char *host;
    unsigned int port;
    const char *path;
    const char *appid;
} wh_paired_server;

/* Sender: connect, claim the current bucket's code for `attempt`, and
 * complete the handshake with whoever joins it. `code` receives the code
 * used. `attempt` is 0 unless an earlier send in this bucket was left
 * unfinished - see wh_pair_next_attempt.
 *
 * `hello` is what this device says about rotation in its version record
 * (wh_rot_transfer_hello), or NULL to say nothing, as a client without
 * rotation does. `meeting`, if not NULL, gets what the peer said and the
 * rotation value of this session, for wh_rot_begin_send.
 *
 * Returns 0 with `m` ready for transfer messages; -1 on a network or protocol
 * failure; -2 if the key did not match (the peer holds a different secret);
 * -3 if nobody joined within WH_PAIRED_SEND_TIMEOUT_MS. */
int wh_paired_open_sender(wh_mailbox *m, const wh_paired_server *srv,
                          const unsigned char secret[WH_PAIR_SECRET_LEN],
                          unsigned int attempt, char code[WH_PAIR_CODE_MAX],
                          const wh_rot_hello *hello, wh_rot_meeting *meeting);

/* The most secrets a receiver looks on: a pairing's base, candidate and
 * old (wh_rot_look_secrets). */
#define WH_PAIRED_MAX_SECRETS 3

/* Receiver: look for a sender on the codes of each of `count` secrets, in
 * the order given (`secrets` holds them back to back, 32 bytes each) - for
 * each, the current bucket's codes and those of the buckets either side of
 * it, every attempt of each, as core's codesToLookFor - until one turns up
 * or WH_PAIRED_RECEIVE_TIMEOUT_S passes. `met` gets the index of the secret
 * whose code the two met on.
 *
 * A nameplate is only claimed once the server lists it, so polling never
 * creates one; the list is asked for once per pass over all the codes. Each
 * attempt on a listed nameplate is bounded by WH_PAIRED_ATTEMPT_TIMEOUT_MS,
 * because a sender that died while waiting leaves its nameplate listed and
 * would otherwise hold the attempt open.
 *
 * `hello` and `meeting` as for the sender. With a hello, a sender whose
 * fingerprint does not name the secret met on, or that sends none, is told the
 * connection is closed (WH_ROT_CLOSED_REASON) and left, and the search goes
 * on: wh_rot_begin_receive would refuse it anyway.
 *
 * Returns 0 with `m` ready for transfer messages; -1 on a failure that is not
 * worth retrying; -3 if no sender appeared in time. */
int wh_paired_open_receiver(wh_mailbox *m, const wh_paired_server *srv,
                            const unsigned char *secrets, int count,
                            char code[WH_PAIR_CODE_MAX], int *met,
                            const wh_rot_hello *hello, wh_rot_meeting *meeting);

/* Stop a paired connection that has met, telling the other side why
 * (WH_ROT_CLOSED_REASON), so it does not wait for its own timeout. What an
 * exchange that stops out of step ends with. */
void wh_paired_close_refused(wh_mailbox *m);

#ifdef __cplusplus
}
#endif
#endif /* WH_PAIRED_H */
