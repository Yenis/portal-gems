/* The platform layer. Everything above this line is portable; everything
 * below it is per-platform (port/posix.c today, port/symbian.cpp at S5).
 *
 * The shape is deliberately blocking. On Symbian this becomes RSocket driven
 * by a nested active scheduler wait, which presents the same synchronous
 * face to the protocol code. */
#ifndef WH_NET_H
#define WH_NET_H

#ifdef __cplusplus
extern "C" {
#endif

typedef struct wh_conn wh_conn;

/* Connect to host:port. Returns 0, or -1. */
int wh_net_connect(wh_conn **out, const char *host, unsigned int port);

/* The same, but giving up after `timeout_ms`.
 *
 * Direct transit hints are guesses: a peer advertises every address it has,
 * most of which are unreachable from here - a private range on another
 * network, an interface that is down, a firewall. Each has to fail quickly
 * so the next one, and ultimately the relay, gets its turn. A default
 * connect would sit through the operating system's own retry schedule,
 * which is measured in tens of seconds. */
int wh_net_connect_timeout(wh_conn **out, const char *host, unsigned int port,
                           unsigned long timeout_ms);

/* Write everything or fail. Returns 0, or -1. */
int wh_net_write(wh_conn *c, const unsigned char *buf, unsigned long len);

/* Read up to `cap` bytes. Returns the count, 0 on a clean close, -1 on
 * error or timeout. */
long wh_net_read(wh_conn *c, unsigned char *buf, unsigned long cap);

void wh_net_close(wh_conn *c);

/* Waiting on two connections at once, which is what a chat does: a message
 * of ours waits to be picked up on one while the other asks for messages for
 * us (src/chat.h). */
#define WH_NET_WAIT_MAX 2
typedef struct {
    wh_conn *conn;
    unsigned char *buf;      /* where arriving bytes go */
    unsigned long cap;       /* at least 1 */
    long got;                /* out: bytes, 0 for none yet, -1 once it is gone */
} wh_net_pending;

/* Wait until something arrives on any of them, one of them goes, `ms` pass
 * (0: only look), or the wait is woken from outside - which is platform
 * business, as cancelling is. `got` is set for every entry. Returns 0, or -1
 * if the job was cancelled. */
int wh_net_wait(wh_net_pending *p, int n, unsigned long ms);

/* Milliseconds since some moment, going round after 49 days: for measuring
 * how long things take, whatever is done to the clock meanwhile. */
unsigned int wh_net_ms(void);

/* The network this device was on may be gone: let go of it, so that the next
 * connection starts afresh - on the same access point, without asking the
 * user again. Only with no connection open. */
void wh_net_restart(void);

/* Release whatever the platform set up on first use. A no-op on the host;
 * on Symbian it closes the socket server session and the RConnection, which
 * are opened once and shared by the mailbox and transit sockets. Call it
 * when the program is done with the network, not between transfers. */
void wh_net_shutdown(void);

/* Cryptographically strong bytes. Also what TweetNaCl's randombytes uses. */
void wh_net_random(unsigned char *buf, unsigned long len);

/* Seconds since 1970-01-01 UTC. Paired devices derive their codes from the
 * time, so this has to be UTC however the device's clock is presented to its
 * user - and it has to be roughly right: two clocks more than about five
 * minutes apart derive codes that never meet. */
unsigned long wh_net_unix_time(void);

/* The longest a single read or write may wait, in milliseconds, for those
 * started after the call; 0 restores the platform default. A paired receiver polling
 * candidate codes shortens it while it waits for a handshake, so a nameplate
 * still held by a sender that died costs seconds rather than minutes. */
void wh_net_set_read_timeout(unsigned long ms);

/* Where a connection attempt failed, and what the platform said about it.
 * "Could not connect" on a phone is six different problems wearing the same
 * coat - no access point, capability refused, DNS, firewall, wrong port -
 * and on a device with no debugger the only way to tell them apart is to
 * carry the reason back up. */
#define WH_NET_STAGE_NONE       0
#define WH_NET_STAGE_SOCKETSERV 1  /* RSocketServ::Connect */
#define WH_NET_STAGE_CONNOPEN   2  /* RConnection::Open */
#define WH_NET_STAGE_CONNSTART  3  /* RConnection::Start - the access point */
#define WH_NET_STAGE_RESOLVE    4  /* name resolution */
#define WH_NET_STAGE_SOCKOPEN   5  /* RSocket::Open */
#define WH_NET_STAGE_CONNECT    6  /* RSocket::Connect - the TCP handshake */
#define WH_NET_STAGE_NOSLOT     7  /* connection pool exhausted */

int wh_net_last_stage(void);
long wh_net_last_error(void);

/* Non-zero when sockets are going through an access point the platform
 * explicitly started, zero when they fall back to the system's implicit
 * connection. Diagnostic only. */
int wh_net_have_connection(void);

/* Cancellation.
 *
 * The protocol code is synchronous, so a transfer spends nearly all its time
 * blocked inside a read - which cannot poll a flag. `arm` prepares the
 * mechanism at the start of a job; the platform layer then waits on the
 * cancel signal alongside the socket, and a cancelled read returns an error
 * the way any other failure does. `wh_net_cancelled` distinguishes "the user
 * stopped this" from "something went wrong", which the two deserve to be.
 *
 * How the signal is raised is platform business: on Symbian the UI thread
 * completes a request in the worker; on the host it does not arise. */
void wh_net_cancel_arm(void);
int wh_net_cancelled(void);

#ifdef __cplusplus
}
#endif
#endif /* WH_NET_H */
