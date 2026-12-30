#include "ws.h"
#include "sha1.h"
#include "base64.h"

#define OP_CONT  0x0
#define OP_TEXT  0x1
#define OP_BIN   0x2
#define OP_CLOSE 0x8
#define OP_PING  0x9
#define OP_PONG  0xa

static unsigned long wh_strlen(const char *s)
{
    unsigned long n = 0;
    while (s[n]) n++;
    return n;
}

static void wh_memmove(unsigned char *d, const unsigned char *s, unsigned long n)
{
    unsigned long i;
    if (d < s) {
        for (i = 0; i < n; i++) d[i] = s[i];
    } else {
        for (i = n; i > 0; i--) d[i - 1] = s[i - 1];
    }
}

static char lower(char c)
{
    return (c >= 'A' && c <= 'Z') ? (char)(c - 'A' + 'a') : c;
}

/* Are at least `n` bytes buffered? 0 if so. */
static long ws_have(const wh_ws *ws, unsigned long n)
{
    if (n > ws->rx_cap) return WH_WS_ERROR;
    if (ws->rx_len >= n) return 0;
    return ws->gone ? WH_WS_CLOSED : WH_WS_NOT_YET;
}

static void ws_consume(wh_ws *ws, unsigned long n)
{
    if (n >= ws->rx_len) {
        ws->rx_len = 0;
        return;
    }
    wh_memmove(ws->rx, ws->rx + n, ws->rx_len - n);
    ws->rx_len -= n;
}

/* Write one frame with the given opcode. Client frames are always masked;
 * the payload is masked in small chunks so no large transmit buffer is
 * needed. */
static int ws_send_frame(wh_ws *ws, int opcode, const unsigned char *payload,
                         unsigned long len)
{
    unsigned char hdr[14];
    unsigned char mask[4];
    unsigned char chunk[256];
    unsigned long hn = 0, off = 0;
    unsigned long i;

    if (ws->gone) return WH_WS_ERROR;
    wh_net_random(mask, 4);

    hdr[hn++] = (unsigned char)(0x80 | opcode); /* FIN */
    if (len < 126) {
        hdr[hn++] = (unsigned char)(0x80 | len);
    } else if (len < 0x10000) {
        hdr[hn++] = (unsigned char)(0x80 | 126);
        hdr[hn++] = (unsigned char)((len >> 8) & 0xff);
        hdr[hn++] = (unsigned char)(len & 0xff);
    } else {
        hdr[hn++] = (unsigned char)(0x80 | 127);
        hdr[hn++] = 0; hdr[hn++] = 0; hdr[hn++] = 0; hdr[hn++] = 0;
        hdr[hn++] = (unsigned char)((len >> 24) & 0xff);
        hdr[hn++] = (unsigned char)((len >> 16) & 0xff);
        hdr[hn++] = (unsigned char)((len >> 8) & 0xff);
        hdr[hn++] = (unsigned char)(len & 0xff);
    }
    for (i = 0; i < 4; i++) hdr[hn++] = mask[i];

    if (wh_net_write(ws->conn, hdr, hn) != 0) return WH_WS_ERROR;

    while (off < len) {
        unsigned long n = len - off;
        if (n > sizeof(chunk)) n = sizeof(chunk);
        for (i = 0; i < n; i++) {
            chunk[i] = (unsigned char)(payload[off + i] ^ mask[(off + i) & 3]);
        }
        if (wh_net_write(ws->conn, chunk, n) != 0) return WH_WS_ERROR;
        off += n;
    }
    return 0;
}

int wh_ws_send_text(wh_ws *ws, const char *text, unsigned long len)
{
    return ws_send_frame(ws, OP_TEXT, (const unsigned char *)text, len);
}

int wh_ws_connect(wh_ws *ws, const char *host, unsigned int port,
                  const char *path, unsigned char *rxbuf, unsigned long rxcap)
{
    return wh_ws_connect_timeout(ws, host, port, path, rxbuf, rxcap, 30000);
}

int wh_ws_connect_timeout(wh_ws *ws, const char *host, unsigned int port,
                          const char *path, unsigned char *rxbuf,
                          unsigned long rxcap, unsigned long timeout_ms)
{
    static const char GUID[] = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    unsigned char nonce[16];
    unsigned char accept_src[64];
    unsigned char digest[WH_SHA1_LEN];
    char key_b64[32];
    char expect_b64[32];
    char req[512];
    unsigned long n = 0, i, hdr_end = 0;
    long rc;

    ws->conn = 0;
    ws->rx = rxbuf;
    ws->rx_cap = rxcap;
    ws->rx_len = 0;
    ws->part = 0;
    ws->gone = 0;

    if (wh_net_connect_timeout(&ws->conn, host, port, timeout_ms) != 0) return WH_WS_ERROR;

    wh_net_random(nonce, sizeof(nonce));
    if (wh_base64_encode(nonce, sizeof(nonce), key_b64, sizeof(key_b64)) < 0) {
        wh_ws_close(ws);
        return WH_WS_ERROR;
    }

    /* Hand-built so there is no printf dependency in the core. */
    {
        const char *parts[9];
        char portbuf[16];
        unsigned long p = port, d = 0;
        char tmp[16];

        if (p == 0) { portbuf[0] = '0'; portbuf[1] = '\0'; }
        else {
            while (p > 0) { tmp[d++] = (char)('0' + (p % 10)); p /= 10; }
            for (i = 0; i < d; i++) portbuf[i] = tmp[d - 1 - i];
            portbuf[d] = '\0';
        }

        parts[0] = "GET "; parts[1] = path;
        parts[2] = " HTTP/1.1\r\nHost: "; parts[3] = host;
        parts[4] = ":"; parts[5] = portbuf;
        parts[6] = "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                   "Sec-WebSocket-Key: ";
        parts[7] = key_b64;
        parts[8] = "\r\nSec-WebSocket-Version: 13\r\n\r\n";

        for (i = 0; i < 9; i++) {
            unsigned long k, m = wh_strlen(parts[i]);
            if (n + m >= sizeof(req)) { wh_ws_close(ws); return WH_WS_ERROR; }
            for (k = 0; k < m; k++) req[n++] = parts[i][k];
        }
    }

    if (wh_net_write(ws->conn, (const unsigned char *)req, n) != 0) {
        wh_ws_close(ws);
        return WH_WS_ERROR;
    }

    /* Read until the header terminator. Anything after it is the start of
     * the frame stream and must be kept - the server may pipeline its
     * welcome message immediately behind the handshake. */
    for (;;) {
        long got;
        if (ws->rx_len >= 4) {
            for (i = 0; i + 3 < ws->rx_len; i++) {
                if (ws->rx[i] == '\r' && ws->rx[i + 1] == '\n' &&
                    ws->rx[i + 2] == '\r' && ws->rx[i + 3] == '\n') {
                    hdr_end = i + 4;
                    break;
                }
            }
            if (hdr_end) break;
        }
        if (ws->rx_len >= ws->rx_cap) { wh_ws_close(ws); return WH_WS_ERROR; }
        got = wh_net_read(ws->conn, ws->rx + ws->rx_len, ws->rx_cap - ws->rx_len);
        if (got <= 0) { wh_ws_close(ws); return WH_WS_ERROR; }
        ws->rx_len += (unsigned long)got;
    }

    /* Status must be 101. */
    if (hdr_end < 12 || ws->rx[9] != '1' || ws->rx[10] != '0' || ws->rx[11] != '1') {
        wh_ws_close(ws);
        return WH_WS_ERROR;
    }

    /* Sec-WebSocket-Accept must be base64(sha1(key + GUID)). */
    {
        unsigned long klen = wh_strlen(key_b64);
        unsigned long glen = wh_strlen(GUID);
        unsigned long found = 0;
        static const char NAME[] = "sec-websocket-accept:";
        unsigned long nlen = sizeof(NAME) - 1;

        if (klen + glen > sizeof(accept_src)) { wh_ws_close(ws); return WH_WS_ERROR; }
        for (i = 0; i < klen; i++) accept_src[i] = (unsigned char)key_b64[i];
        for (i = 0; i < glen; i++) accept_src[klen + i] = (unsigned char)GUID[i];
        wh_sha1(accept_src, klen + glen, digest);
        if (wh_base64_encode(digest, WH_SHA1_LEN, expect_b64, sizeof(expect_b64)) < 0) {
            wh_ws_close(ws);
            return WH_WS_ERROR;
        }

        for (i = 0; i + nlen < hdr_end; i++) {
            unsigned long k;
            int match = 1;
            for (k = 0; k < nlen; k++) {
                if (lower((char)ws->rx[i + k]) != NAME[k]) { match = 0; break; }
            }
            if (!match) continue;
            k = i + nlen;
            while (k < hdr_end && (ws->rx[k] == ' ' || ws->rx[k] == '\t')) k++;
            {
                unsigned long e = wh_strlen(expect_b64);
                unsigned long j;
                if (k + e > hdr_end) break;
                found = 1;
                for (j = 0; j < e; j++) {
                    if (ws->rx[k + j] != (unsigned char)expect_b64[j]) { found = 0; break; }
                }
            }
            break;
        }
        if (!found) { wh_ws_close(ws); return WH_WS_ERROR; }
    }

    ws_consume(ws, hdr_end);
    rc = 0;
    return (int)rc;
}

long wh_ws_take_text(wh_ws *ws, char *out, unsigned long cap)
{
    for (;;) {
        unsigned long need, plen, hdr;
        int opcode, fin, masked;
        long rc;

        rc = ws_have(ws, 2);
        if (rc < 0) return rc;

        fin = (ws->rx[0] & 0x80) ? 1 : 0;
        opcode = ws->rx[0] & 0x0f;
        masked = (ws->rx[1] & 0x80) ? 1 : 0;
        plen = (unsigned long)(ws->rx[1] & 0x7f);
        hdr = 2;

        /* A server must never mask. */
        if (masked) return WH_WS_ERROR;

        if (plen == 126) {
            rc = ws_have(ws, 4);
            if (rc < 0) return rc;
            plen = ((unsigned long)ws->rx[2] << 8) | (unsigned long)ws->rx[3];
            hdr = 4;
        } else if (plen == 127) {
            rc = ws_have(ws, 10);
            if (rc < 0) return rc;
            /* The mailbox never sends anything remotely this large; reject
             * rather than pretend to support 64-bit lengths on a phone. */
            if (ws->rx[2] || ws->rx[3] || ws->rx[4] || ws->rx[5]) return WH_WS_ERROR;
            plen = ((unsigned long)ws->rx[6] << 24) | ((unsigned long)ws->rx[7] << 16) |
                   ((unsigned long)ws->rx[8] << 8) | (unsigned long)ws->rx[9];
            hdr = 10;
        }

        /* Compared this way round because `hdr + plen` wraps where long is
         * 32 bits - the phone - and a wrapped sum passes any size check: a
         * length of 0xfffffff8 became a "need" of two bytes, after which a
         * ping was echoed from four gigabytes past the buffer and a
         * continuation was copied over whatever followed the caller's. */
        if (hdr > ws->rx_cap || plen > ws->rx_cap - hdr) return WH_WS_ERROR;
        need = hdr + plen;
        rc = ws_have(ws, need);
        if (rc < 0) return rc;

        switch (opcode) {
        case OP_PING:
            if (ws_send_frame(ws, OP_PONG, ws->rx + hdr, plen) != 0) return WH_WS_ERROR;
            ws_consume(ws, need);
            continue;
        case OP_PONG:
            ws_consume(ws, need);
            continue;
        case OP_CLOSE:
            ws_consume(ws, need);
            return WH_WS_CLOSED;
        case OP_BIN:
            /* Not part of this protocol. Skip it rather than fail. */
            ws_consume(ws, need);
            continue;
        case OP_TEXT:
        case OP_CONT: {
            unsigned long i;
            unsigned long total = ws->part;
            /* `total < cap` always holds here, so this cannot wrap; the
             * sum `total + plen` could. */
            if (total >= cap || plen >= cap - total) return WH_WS_ERROR;
            for (i = 0; i < plen; i++) out[total + i] = (char)ws->rx[hdr + i];
            total += plen;
            ws_consume(ws, need);
            ws->part = fin ? 0 : total;
            if (fin) {
                out[total] = '\0';
                return (long)total;
            }
            continue;
        }
        default:
            return WH_WS_ERROR;
        }
    }
}

long wh_ws_recv_text(wh_ws *ws, char *out, unsigned long cap)
{
    for (;;) {
        long n = wh_ws_take_text(ws, out, cap);
        if (n != WH_WS_NOT_YET) return n;
        n = wh_net_read(ws->conn, ws->rx + ws->rx_len, ws->rx_cap - ws->rx_len);
        if (n == 0) return WH_WS_CLOSED;
        if (n < 0) return WH_WS_ERROR;
        ws->rx_len += (unsigned long)n;
    }
}

int wh_ws_wait(wh_ws *const *ws, int n, unsigned long ms)
{
    wh_net_pending p[WH_NET_WAIT_MAX];
    wh_ws *of[WH_NET_WAIT_MAX];
    int count = 0, i, rc;

    for (i = 0; i < n && count < WH_NET_WAIT_MAX; i++) {
        if (!ws[i] || !ws[i]->conn) continue;
        /* Full, or over: there is something to deal with first. */
        if (ws[i]->gone || ws[i]->rx_len >= ws[i]->rx_cap) return 0;
        p[count].conn = ws[i]->conn;
        p[count].buf = ws[i]->rx + ws[i]->rx_len;
        p[count].cap = ws[i]->rx_cap - ws[i]->rx_len;
        p[count].got = 0;
        of[count++] = ws[i];
    }
    rc = wh_net_wait(p, count, ms);
    for (i = 0; i < count; i++) {
        if (p[i].got > 0) of[i]->rx_len += (unsigned long)p[i].got;
        else if (p[i].got < 0) of[i]->gone = 1;
    }
    return rc;
}

void wh_ws_close(wh_ws *ws)
{
    if (ws->conn) {
        /* 1000 "normal closure", big-endian, as the frame payload. A failure
         * here is not worth reporting: we are closing regardless. */
        unsigned char reason[2];
        reason[0] = 0x03;
        reason[1] = 0xe8;
        ws_send_frame(ws, OP_CLOSE, reason, sizeof(reason));

        wh_net_close(ws->conn);
        ws->conn = 0;
    }
}
