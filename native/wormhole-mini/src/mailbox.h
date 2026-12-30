/* The wormhole rendezvous (mailbox) client: everything from opening the
 * WebSocket to holding a confirmed shared key.
 *
 * Message schema in native/magic-wormhole/src/core/server_messages.rs, key
 * handling in core/key.rs. The one asymmetry worth remembering is that the
 * `pake` phase body is PLAINTEXT JSON (it carries the PAKE message itself),
 * while every later phase body is secretbox-encrypted under a phase key. */
#ifndef WH_MAILBOX_H
#define WH_MAILBOX_H

#include "ws.h"
#include "spake2.h"
#include "box.h"
#include "rotate.h"

#ifdef __cplusplus
extern "C" {
#endif

/* Largest phase plaintext this client handles. Transfer v1 phase messages -
 * transit hints, offer, answer - run to a few hundred bytes; 2 KB is
 * generous. */
#define WH_PHASE_MAX 2048

/* Longest message taken from the server. */
#define WH_MESSAGE_MAX 32768

/* Every buffer the mailbox layer needs, in one block the caller declares
 * statically. Nothing here goes on the stack: Symbian gives a thread 8 KB by
 * default, and a single phase message with its hex encoding is most of that.
 * Roughly 85 KB in total, most of it for the server's list of nameplates:
 * every chat and transfer waiting there is on it, a chat at 28 bytes, so this
 * is room for some 1,100 of them. */
typedef struct {
    unsigned char rx[WH_MESSAGE_MAX];   /* websocket receive */
    char msg[WH_MESSAGE_MAX];    /* one inbound message */
    char out[8192];              /* one outbound message */
    unsigned char work[2 * (WH_PHASE_MAX + 32)];
    unsigned char wire[WH_PHASE_MAX + WH_NONCE_LEN + WH_TAG_LEN];
    char hex[2 * (WH_PHASE_MAX + WH_NONCE_LEN + WH_TAG_LEN) + 1];
} wh_mailbox_bufs;

typedef struct {
    wh_ws ws;
    char side[11];             /* ours: 5 random bytes, hex */
    char their_side[32];       /* learned from the first peer message */
    char nameplate[32];
    char mailbox[64];
    unsigned char key[32];     /* the wormhole key, once PAKE completes */
    int have_key;
    int have_their_side;
    unsigned long tx_phase;    /* next numeric phase we will send */
    unsigned long rx_phase;    /* next numeric phase we expect from them */
    wh_spake2 pake;

    /* Caller-owned buffers. Nothing here allocates. */
    wh_mailbox_bufs *b;

    /* Set when the server sends an error message; useful for diagnostics. */
    int server_error;

    /* How long to try for a connection, in milliseconds. */
    unsigned long connect_ms;
} wh_mailbox;

/* Wire up the buffers before anything else. */
void wh_mailbox_init(wh_mailbox *m, wh_mailbox_bufs *bufs);

/* Connect, wait for the welcome, and bind to the app id. Returns 0. */
int wh_mailbox_connect(wh_mailbox *m, const char *host, unsigned int port,
                       const char *path, const char *appid);

/* Claim the nameplate at the front of `code` and open the mailbox it names. */
int wh_mailbox_claim(wh_mailbox *m, const char *code);

/* Is this code's nameplate currently claimed by someone? Asks the server for
 * its list rather than claiming, because claiming a nameplate that does not
 * exist creates it - and a paired receiver polling three candidate codes
 * would then sit in empty mailboxes of its own making. This is what the Rust
 * client does before joining with `allocate = false`.
 *
 * Returns 1 if listed, 0 if not, -1 on a failure - including a list too long
 * for one message, which a busy public server could send; callers treat that
 * as "not there yet" and move on. */
int wh_mailbox_nameplate_listed(wh_mailbox *m, const char *code);

/* The same question for many codes at once, on one list: `listed[i]` is set
 * to 1 if the nameplate of `codes[i]` is claimed, 0 if not. Returns 0, or -1
 * on a failure, as above. */
int wh_mailbox_nameplates_listed(wh_mailbox *m, const char *const *codes,
                                 int count, unsigned char *listed);

/* Ask the server for a fresh nameplate, build a full code from it with two
 * words from the PGP list, claim it and open the mailbox. The code is what
 * the user reads out or types into the other device. */
int wh_mailbox_allocate(wh_mailbox *m, char *code_out, unsigned long cap);

/* Run the PAKE: send our message, wait for theirs, derive the shared key.
 * A wrong code is not detected here - it produces a different key, which
 * only shows up when the version phase fails to decrypt. */
int wh_mailbox_pake(wh_mailbox *m, const char *appid, const char *code);

/* Exchange version phases. Success here is what confirms the code was
 * right: their version body only decrypts if both sides derived the same
 * key. Returns 0 on success, -2 specifically on a decryption failure. */
int wh_mailbox_version(wh_mailbox *m);

/* The same for a paired connection: our version record carries `ours` as
 * its "portalgems-rotation" field (NULL: none, as wh_mailbox_version), and
 * `meeting` gets the peer's hello - `peer_has_hello` zero if its record has
 * none this client understands - and the rotation value of this session.
 * The field's form is the engine's (native/wormhole-core/src/paired.rs). */
int wh_mailbox_version_paired(wh_mailbox *m, const wh_rot_hello *ours,
                              wh_rot_meeting *meeting);

/* Send `plaintext` in the next numeric phase, encrypted. */
int wh_mailbox_send_phase(wh_mailbox *m, const char *plaintext,
                          unsigned long len);

/* Wait for the peer's next numeric-phase message and decrypt it into `out`.
 * Returns the plaintext length, or -1. */
long wh_mailbox_recv_phase(wh_mailbox *m, char *out, unsigned long cap);

/* Close the mailbox with a mood, then drop the connection. Returns 0 if the
 * server confirmed it, which says that all we sent has reached it too. */
int wh_mailbox_close(wh_mailbox *m, const char *mood);

/* --- the same, without waiting -----------------------------------------
 *
 * For a chat, which has two connections going at once (src/chat.h). Each
 * wait above is one of these in a loop: the `_take` functions look at what
 * has arrived so far, and return WH_MAILBOX_NOT_YET if that is not enough.
 * wh_ws_wait then waits for more, on both. */
#define WH_MAILBOX_NOT_YET (-10)

/* wh_mailbox_pake: post our message; take theirs. */
int wh_mailbox_pake_send(wh_mailbox *m, const char *appid, const char *code);
int wh_mailbox_pake_take(wh_mailbox *m);

/* wh_mailbox_version_paired: the same. */
int wh_mailbox_version_send(wh_mailbox *m, const wh_rot_hello *ours);
int wh_mailbox_version_take(wh_mailbox *m, wh_rot_meeting *meeting);

/* wh_mailbox_recv_phase. */
long wh_mailbox_take_phase(wh_mailbox *m, char *out, unsigned long cap);

/* The server's list: ask for it, then have `each` called with every
 * nameplate on it. A list cut off partway ends there. Returns 0. */
int wh_mailbox_list_send(wh_mailbox *m);
int wh_mailbox_list_take(wh_mailbox *m,
                         void (*each)(void *ctx, const char *nameplate, unsigned long len),
                         void *ctx);

/* On a connection nothing is expected on: answer the server's pings. Returns
 * 0, or -1 if the connection has ended. */
int wh_mailbox_idle(wh_mailbox *m);

#ifdef __cplusplus
}
#endif
#endif /* WH_MAILBOX_H */
