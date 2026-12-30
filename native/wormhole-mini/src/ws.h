/* A minimal RFC 6455 WebSocket client - only what the mailbox protocol
 * needs: an opening handshake, masked text frames out, text frames in, and
 * correct handling of ping, pong, close and fragmentation.
 *
 * No TLS. The Symbian side cannot do modern TLS at all, so the phone talks
 * to a cleartext ws:// listener on the PortalGems server; see docs/SYMBIAN.md
 * for why that is safe for a PAKE. */
#ifndef WH_WS_H
#define WH_WS_H

#include "net.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    wh_conn *conn;
    unsigned char *rx;     /* caller-owned receive buffer */
    unsigned long rx_cap;
    unsigned long rx_len;  /* bytes currently buffered */
    unsigned long part;    /* of a message whose last fragment is not in yet */
    int gone;              /* the connection has ended; rx may hold a rest */
} wh_ws;

#define WH_WS_ERROR (-1)
#define WH_WS_CLOSED (-2)
#define WH_WS_NOT_YET (-3)

/* Connect and perform the opening handshake. Returns 0 or WH_WS_ERROR. */
int wh_ws_connect(wh_ws *ws, const char *host, unsigned int port,
                  const char *path, unsigned char *rxbuf, unsigned long rxcap);

/* The same, giving up on the connection itself after `timeout_ms`. */
int wh_ws_connect_timeout(wh_ws *ws, const char *host, unsigned int port,
                          const char *path, unsigned char *rxbuf,
                          unsigned long rxcap, unsigned long timeout_ms);

/* Send one masked text frame. Returns 0 or WH_WS_ERROR. */
int wh_ws_send_text(wh_ws *ws, const char *text, unsigned long len);

/* Receive one complete text message, reassembling fragments and answering
 * pings along the way. Returns the byte length written to `out`, or
 * WH_WS_ERROR / WH_WS_CLOSED. */
long wh_ws_recv_text(wh_ws *ws, char *out, unsigned long cap);

/* The same from what has already arrived, without waiting: WH_WS_NOT_YET if
 * that is not a whole message. Fragments are gathered in `out`, so it must be
 * the same buffer from call to call. */
long wh_ws_take_text(wh_ws *ws, char *out, unsigned long cap);

/* Wait for more to arrive on any of these, as wh_net_wait does. A null
 * pointer, or one that is not connected, is passed over. A connection that
 * ended says so at its next wh_ws_take_text. Returns 0, or -1 if the job was
 * cancelled. */
int wh_ws_wait(wh_ws *const *ws, int n, unsigned long ms);

/* Send a Close frame, then drop the connection. RFC 6455 asks for this, and
 * a peer that is waiting for the channel to end needs it: dropping the TCP
 * socket without it leaves the other side waiting for a close that never
 * arrives. */
void wh_ws_close(wh_ws *ws);

#ifdef __cplusplus
}
#endif
#endif /* WH_WS_H */
