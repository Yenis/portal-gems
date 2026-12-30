#include "chat.h"
#include "kdf.h"
#include "net.h"
#include "sha256.h"
#include "xfer.h"

/* A connection that takes longer than this to make, or a claim that is not
 * answered, is given up. */
#define ROUND_TRIP_MS     10000UL
/* SILENCE_LIMIT in native/wormhole-core/src/paired.rs: how long the other
 * device may say nothing before the message. */
#define SILENCE_MS        10000U
/* CHAT_ANSWER_MS: how long it has to answer a message. */
#define ANSWER_MS         30000U
/* A message whose meeting broke off before it was handed over goes out again
 * on a new code this many times by itself, while its two minutes last. */
#define TRIES_AGAIN       2

#define POLL_ACTIVE_MS    10000UL    /* CHAT_POLL_ACTIVE_MS */
#define POLL_IDLE_MS      30000UL    /* CHAT_POLL_IDLE_MS */
#define POLL_MAX_MS       60000UL    /* CHAT_POLL_MAX_MS */
#define POLL_SLOW_MS      3000UL     /* CHAT_POLL_SLOW_MS */
#define ACTIVE_FOR_MS     60000U     /* CHAT_ACTIVE_FOR_MS */
#define ROTATION_EVERY_S  86400UL    /* CHAT_ROTATION_INTERVAL_MS */

/* CHAT_BURST_PAUSES_MS: the first pauses after a message has come. */
static const unsigned int BURST_PAUSES[] = { 0, 1000, 2000 };
#define BURST_LEN 3

/* What the other device is told when its message is refused: REFUSED_REASON
 * in native/wormhole-core/src/paired.rs. */
#define REFUSED_REASON "the message was refused"

/* --- codes --------------------------------------------------------------- */

static void chat_mac(const unsigned char secret[WH_ROT_SECRET_LEN], int first,
                     unsigned long second, unsigned char mac[WH_SHA256_LEN])
{
    static const char LABEL[] = "portalgems-chat-v1:";
    const char *role = first ? "first:" : "second:";
    char msg[sizeof(LABEL) + 8 + 24];
    char digits[24];
    unsigned long n = 0;
    int i, d = 0;

    for (i = 0; LABEL[i]; i++) msg[n++] = LABEL[i];
    for (i = 0; role[i]; i++) msg[n++] = role[i];
    do {
        digits[d++] = (char)('0' + second % 10);
        second /= 10;
    } while (second > 0);
    while (d > 0) msg[n++] = digits[--d];
    wh_hmac_sha256(secret, WH_ROT_SECRET_LEN, (const unsigned char *)msg, n, mac);
}

static unsigned long u32(const unsigned char *b)
{
    return ((unsigned long)b[0] << 24) | ((unsigned long)b[1] << 16) |
           ((unsigned long)b[2] << 8) | (unsigned long)b[3];
}

static void slot_of(const unsigned char mac[WH_SHA256_LEN], unsigned long *high,
                    unsigned long *low)
{
    *high = 10000000UL + u32(mac) % 90000000UL;
    *low = u32(mac + 4) % 100000000UL;
}

void wh_chat_slot(const unsigned char secret[WH_ROT_SECRET_LEN], int first,
                  unsigned long second, unsigned long *high, unsigned long *low)
{
    unsigned char mac[WH_SHA256_LEN];
    chat_mac(secret, first, second, mac);
    slot_of(mac, high, low);
}

static void put_eight(unsigned long v, char *out)
{
    int i;
    for (i = 7; i >= 0; i--) { out[i] = (char)('0' + v % 10); v /= 10; }
}

void wh_chat_code(const unsigned char secret[WH_ROT_SECRET_LEN], int first,
                  unsigned long second, char out[WH_CHAT_CODE_MAX])
{
    unsigned char mac[WH_SHA256_LEN];
    unsigned long high, low;

    chat_mac(secret, first, second, mac);
    slot_of(mac, &high, &low);
    put_eight(high, out);
    put_eight(low, out + 8);
    out[16] = '-';
    wh_hex(mac + 8, 5, out + 17);
    out[27] = '-';
    wh_hex(mac + 13, 5, out + 28);
}

unsigned long wh_chat_next_second(wh_chat_memory *memory, unsigned long now,
                                  unsigned long *second)
{
    unsigned long last = memory->last_second, wait = 0;

    /* A clock set back by a little goes on counting from the last one, which
     * the tolerance covers. Set back by more, it starts again from the clock:
     * the other device would never look as far ahead. */
    if (last == 0 || now > last || last - now >= WH_CHAT_CLOCK_TOLERANCE_S) {
        *second = now;
    } else {
        *second = last + 1;
        wait = 1000;
    }
    memory->last_second = *second;
    return wait;
}

int wh_chat_rotation_due(const wh_chat_memory *memory, unsigned long now)
{
    if (memory->rotated_at == 0 || memory->rotated_at > now) return 1;
    return now - memory->rotated_at >= ROTATION_EVERY_S;
}

void wh_chat_collect(void *slots, const char *nameplate, unsigned long len)
{
    wh_chat_slots *s = (wh_chat_slots *)slots;
    unsigned long half[2];
    int i;

    /* A transfer's number has 8 digits, one typed by a person fewer. */
    if (len != 16 || s->count >= WH_CHAT_SLOTS_MAX) return;
    half[0] = half[1] = 0;
    for (i = 0; i < 16; i++) {
        if (nameplate[i] < '0' || nameplate[i] > '9') return;
        half[i / 8] = half[i / 8] * 10 + (unsigned long)(nameplate[i] - '0');
    }
    s->high[s->count] = half[0];
    s->low[s->count] = half[1];
    s->count++;
}

static int is_tried(const wh_chat_memory *memory, unsigned long high, unsigned long low)
{
    int i;
    for (i = 0; i < memory->tried_count; i++) {
        if (memory->tried_low[i] == low && memory->tried_high[i] == high) return 1;
    }
    return 0;
}

int wh_chat_newest(const unsigned char secrets[3][WH_ROT_SECRET_LEN], int count,
                   int first, unsigned long now, const wh_chat_slots *listed,
                   const wh_chat_memory *memory, wh_chat_found *found)
{
    unsigned long from = now - WH_CHAT_WAIT_S - WH_CHAT_CLOCK_TOLERANCE_S;
    unsigned long second, high, low;
    int s, i, have = 0;

    /* What most lists say: nobody is waiting in a chat at all. The up to
     * 2,163 codes below are worked out only when somebody is. */
    for (i = 0; i < listed->count; i++) {
        if (!is_tried(memory, listed->high[i], listed->low[i])) break;
    }
    if (i == listed->count) return 0;

    for (s = 0; s < count; s++) {
        /* From the newest down, and no further than the best so far. */
        for (second = now + WH_CHAT_CLOCK_TOLERANCE_S; second >= from; second--) {
            if (have && second <= found->second) break;
            wh_chat_slot(secrets[s], first, second, &high, &low);
            for (i = 0; i < listed->count; i++) {
                if (listed->low[i] == low && listed->high[i] == high) break;
            }
            if (i == listed->count || is_tried(memory, high, low)) continue;
            found->secret = s;
            found->second = second;
            found->high = high;
            found->low = low;
            have = 1;
            break;
        }
    }
    return have;
}

void wh_chat_mark_tried(wh_chat_memory *memory, const wh_chat_found *found)
{
    memory->tried_high[memory->tried_next] = found->high;
    memory->tried_low[memory->tried_next] = found->low;
    memory->tried_next = (memory->tried_next + 1) % WH_CHAT_TRIED;
    if (memory->tried_count < WH_CHAT_TRIED) memory->tried_count++;
}

/* --- when to ask --------------------------------------------------------- */

int wh_chat_next_easing(int easing, int answered, unsigned long reply_ms)
{
    int most = (int)(POLL_MAX_MS / POLL_ACTIVE_MS);
    if (answered && reply_ms <= POLL_SLOW_MS) return 1;
    return easing * 2 < most ? easing * 2 : most;
}

unsigned long wh_chat_poll_pause(int easing, int active)
{
    unsigned long ms = (active ? POLL_ACTIVE_MS : POLL_IDLE_MS) * (unsigned long)easing;
    return ms < POLL_MAX_MS ? ms : POLL_MAX_MS;
}

/* --- a chat --------------------------------------------------------------- */

enum { TURN_FREE = 0, TURN_OUT, TURN_IN };

/* Where the message on its way has got to. */
enum {
    OUT_NONE = 0,
    OUT_SOON,       /* its second has not come */
    OUT_WAITS,      /* on the server, for the other device to turn up */
    OUT_MEETS,      /* it has; for its version record */
    OUT_SENT        /* handed over; for the acknowledgement */
};

/* And the side that looks for messages. */
enum {
    IN_PAUSES = 0,
    IN_ASKS,        /* for the server's list */
    IN_JOINS,       /* a message, whose sender should answer */
    IN_MEETS,       /* it has; for its version record */
    IN_READS        /* for the message */
};

/* Whether `due` has come. The clock goes round, so only the distance counts. */
static int is_past(unsigned int due)
{
    return wh_net_ms() - due < 0x80000000U;
}

static int same_bytes(const unsigned char *a, const unsigned char *b)
{
    int i;
    for (i = 0; i < WH_ROT_SECRET_LEN; i++) if (a[i] != b[i]) return 0;
    return 1;
}

/* sameSlots in chatrotation.ts. */
static int same_slots(const wh_rot_slots *a, const wh_rot_slots *b)
{
    if (!same_bytes(a->base, b->base)) return 0;
    if ((a->has_candidate != 0) != (b->has_candidate != 0)) return 0;
    if (a->has_candidate && !same_bytes(a->candidate, b->candidate)) return 0;
    if ((a->has_old != 0) != (b->has_old != 0)) return 0;
    return !a->has_old || same_bytes(a->old, b->old);
}

static void tell_trouble(wh_chat *c, int on)
{
    if (c->trouble == on) return;
    c->trouble = on;
    c->hooks->server_trouble(c->hooks->ctx, on);
}

static void tell_step(wh_chat *c, int lost)
{
    if (c->step_lost == lost) return;
    c->step_lost = lost;
    c->hooks->out_of_step(c->hooks->ctx, lost);
}

static void note_message(wh_chat *c)
{
    c->has_last_message = 1;
    c->last_message = wh_net_ms();
}

/* A connection of the chat's own, bounded like everything it waits for. */
static int connect_to_server(wh_chat *c, wh_mailbox *m)
{
    wh_mailbox_init(m, m->b);
    m->connect_ms = ROUND_TRIP_MS;
    if (wh_mailbox_connect(m, c->server->host, c->server->port, c->server->path,
                           c->server->appid) == 0) return 0;
    wh_ws_close(&m->ws);
    /* The network may have changed under us. This does nothing while the
     * other side of the chat has a connection. */
    wh_net_restart();
    return -1;
}

/* The exchange is acknowledged: on to the next secret, if it rotated. If
 * this fails the pairing stands as after an acknowledgement that was lost,
 * which the rotation is built for. */
static void finish_rotation(wh_chat *c, const wh_rot_exchange *x)
{
    wh_rot_slots now;
    if (!x->rotates) return;
    c->secrets_moved = 1;
    if (c->hooks->load(c->hooks->ctx, &now) != 0) return;
    if (wh_rot_finish(&now, x) && c->hooks->store(c->hooks->ctx, &now) == 0) {
        c->memory->rotated_at = wh_net_unix_time();
    }
}

/* --- sending */

/* On to the next message. The connection has been closed. */
static void out_done(wh_chat *c)
{
    if (c->turn == TURN_OUT) c->turn = TURN_FREE;
    c->out.state = OUT_NONE;
}

static void out_failed(wh_chat *c, int failure)
{
    out_done(c);
    c->hooks->failed(c->hooks->ctx, c->out.message.id, failure);
}

/* On a new code, from its own second. */
static void out_plan(wh_chat *c)
{
    unsigned long second, wait;
    if (c->turn == TURN_OUT) c->turn = TURN_FREE;
    wait = wh_chat_next_second(c->memory, wh_net_unix_time(), &second);
    c->out.due = wh_net_ms() + (unsigned int)wait;
    c->out.state = OUT_SOON;
}

/* The two did not get as far as the message, or the server was not there. */
static void out_again(wh_chat *c)
{
    if (c->out.tries >= TRIES_AGAIN || is_past(c->out.deadline)) {
        out_failed(c, WH_CHAT_ERROR);
        return;
    }
    c->out.tries++;
    out_plan(c);
}

static void out_claim(wh_chat *c)
{
    wh_mailbox *m = &c->out.m;
    wh_rot_hello hello;
    char code[WH_CHAT_CODE_MAX];

    if (c->hooks->load(c->hooks->ctx, &c->out.claimed) != 0) {
        out_failed(c, WH_CHAT_ERROR);
        return;
    }
    c->secrets_moved = 0;
    c->out.rotation_due = wh_chat_rotation_due(c->memory, wh_net_unix_time());
    wh_rot_hello_for(c->out.claimed.base, c->out.rotation_due, &hello);
    wh_chat_code(c->out.claimed.base, c->first, c->memory->last_second, code);

    if (connect_to_server(c, m) != 0) {
        out_again(c);
        return;
    }
    if (wh_mailbox_claim(m, code) != 0 ||
        wh_mailbox_pake_send(m, c->server->appid, code) != 0) {
        wh_mailbox_close(m, "errory");
        out_again(c);
        return;
    }
    c->out.state = OUT_WAITS;
}

/* Whether transfers or messages have moved the secrets on so far that neither
 * device looks for the one this code came from: chatCodeIsSpent. */
static int out_code_is_spent(wh_chat *c)
{
    wh_rot_slots now;
    if (!c->secrets_moved) return 0;
    c->secrets_moved = 0;
    if (c->hooks->load(c->hooks->ctx, &now) != 0) return 0;
    return !wh_rot_holds(&now, c->out.claimed.base);
}

/* The two have met: beginChatSend, then the message. */
static void out_hand_over(wh_chat *c)
{
    wh_mailbox *m = &c->out.m;
    wh_rot_slots now;
    unsigned char peer_base[WH_ROT_SECRET_LEN];
    int known, unchanged;

    if (c->hooks->load(c->hooks->ctx, &now) != 0) {
        wh_mailbox_close(m, "errory");
        out_failed(c, WH_CHAT_ERROR);
        return;
    }
    unchanged = same_slots(&c->out.claimed, &now);
    known = c->out.meeting.peer_has_hello &&
            wh_rot_secret_for_fingerprint(&now, c->out.meeting.peer.base, peer_base) == 0;
    if (!c->out.meeting.peer_has_hello || (!known && unchanged)) {
        /* It says nothing of its secret, which no device in a chat leaves
         * out, or names one we do not hold: chatSendStep's 'out-of-step'. If
         * the secrets moved while the message waited, that may only be one
         * this device has dropped since. */
        wh_paired_close_refused(m);
        tell_step(c, 1);
        out_failed(c, WH_CHAT_OUT_OF_STEP);
        return;
    }
    c->out.exchange.rotates = 0;
    if (known && unchanged && c->out.rotation_due && c->out.meeting.peer.wants &&
        c->turn == TURN_FREE) {
        c->turn = TURN_OUT;
        if (wh_rot_begin_send(&now, &c->out.meeting, &c->out.exchange) != WH_ROT_OK ||
            c->hooks->store(c->hooks->ctx, &now) != 0) {
            wh_mailbox_close(m, "errory");
            out_failed(c, WH_CHAT_ERROR);
            return;
        }
        c->secrets_moved = 1;
    }
    if (wh_chat_encode(c->out.message.id, c->out.exchange.rotates, c->out.message.text,
                       c->raw, sizeof(c->raw)) < 0) {
        wh_mailbox_close(m, "errory");
        out_failed(c, WH_CHAT_ERROR);
        return;
    }
    if (wh_xfer_offer_text(m, c->raw) != 0) {
        wh_mailbox_close(m, "errory");
        out_again(c);
        return;
    }
    c->out.state = OUT_SENT;
    c->out.due = wh_net_ms() + ANSWER_MS;
}

/* Move the outgoing side on. Returns 0 if it is waiting for something. */
static int out_step(wh_chat *c)
{
    wh_mailbox *m = &c->out.m;
    const wh_chat_hooks *h = c->hooks;
    int rc;

    if (c->out.state == OUT_NONE) {
        if (!h->next(h->ctx, &c->out.message)) return 0;
        c->out.deadline = wh_net_ms() + (unsigned int)(WH_CHAT_WAIT_S * 1000UL);
        c->out.tries = 0;
        out_plan(c);
        return 1;
    }

    if (c->out.state == OUT_SOON) {
        if (!h->sending(h->ctx, c->out.message.id)) { out_done(c); return 1; }
        if (!is_past(c->out.due)) return 0;
        out_claim(c);
        return 1;
    }

    rc = c->out.state == OUT_WAITS ? wh_mailbox_pake_take(m)
       : c->out.state == OUT_MEETS ? wh_mailbox_version_take(m, &c->out.meeting)
                                   : wh_xfer_take_text_answer(m);

    if (rc == WH_MAILBOX_NOT_YET) {
        if (!h->sending(h->ctx, c->out.message.id)) {
            /* Cancelled, or the chat is being left. */
            wh_mailbox_close(m, "errory");
            out_done(c);
            return 1;
        }
        if (c->out.state == OUT_WAITS) {
            if (is_past(c->out.deadline)) {
                wh_mailbox_close(m, "lonely");
                out_failed(c, WH_CHAT_UNANSWERED);
                return 1;
            }
            if (out_code_is_spent(c)) {
                wh_mailbox_close(m, "errory");
                out_plan(c);
                return 1;
            }
            return 0;
        }
        if (!is_past(c->out.due)) return 0;
        wh_mailbox_close(m, "errory");
        /* Handed over and not answered: it may have arrived, so whether to
         * send it again is for the user to say. */
        if (c->out.state == OUT_SENT) out_failed(c, WH_CHAT_ERROR);
        else out_again(c);
        return 1;
    }

    if (c->out.state == OUT_WAITS) {
        wh_rot_hello hello;
        wh_rot_hello_for(c->out.claimed.base, c->out.rotation_due, &hello);
        if (rc != 0 || wh_mailbox_version_send(m, &hello) != 0) {
            wh_mailbox_close(m, "errory");
            out_again(c);
            return 1;
        }
        c->out.state = OUT_MEETS;
        c->out.due = wh_net_ms() + SILENCE_MS;
        return 1;
    }

    if (c->out.state == OUT_MEETS) {
        if (rc == 0) {
            out_hand_over(c);
        } else {
            wh_mailbox_close(m, rc == -2 ? "scary" : "errory");
            out_again(c);
        }
        return 1;
    }

    if (rc != 0) {
        wh_mailbox_close(m, "errory");
        if (rc == WH_XFER_CLOSED) tell_step(c, 1);
        out_failed(c, rc == WH_XFER_CLOSED ? WH_CHAT_OUT_OF_STEP : WH_CHAT_ERROR);
        return 1;
    }
    finish_rotation(c, &c->out.exchange);
    note_message(c);
    h->sent(h->ctx, c->out.message.id);
    tell_step(c, 0);
    wh_mailbox_close(m, "happy");
    out_done(c);
    /* Someone is there: look for an answer now rather than at the next poll. */
    if (c->in.state == IN_PAUSES) c->in.due = wh_net_ms();
    return 1;
}

/* --- receiving */

static void in_pause(wh_chat *c, int received)
{
    unsigned int ms;
    int active = c->has_last_message && wh_net_ms() - c->last_message < ACTIVE_FOR_MS;

    /* Of several messages in a row, only the first waits for a poll. A server
     * that is slow already is asked no more than once extra. */
    if (received) c->in.burst = c->in.easing == 1 ? BURST_LEN : 1;
    if (c->in.burst > 0) {
        ms = c->in.easing == 1 ? BURST_PAUSES[BURST_LEN - c->in.burst] : 0;
        c->in.burst--;
    } else {
        ms = (unsigned int)wh_chat_poll_pause(c->in.easing, active);
    }
    c->in.due = wh_net_ms() + ms;
    c->in.state = IN_PAUSES;
}

/* The connection is closed. */
static void in_no_answer(wh_chat *c)
{
    c->in.easing = wh_chat_next_easing(c->in.easing, 0, 0);
    tell_trouble(c, 1);
    in_pause(c, 0);
}

/* The message is dealt with, or will not come, and its connection closed. */
static void in_done(wh_chat *c, int received)
{
    if (c->turn == TURN_IN) c->turn = TURN_FREE;
    in_pause(c, received);
}

static void in_ask(wh_chat *c)
{
    wh_mailbox *m = &c->in.m;

    c->in.fresh = !m->ws.conn;
    if (c->in.fresh && connect_to_server(c, m) != 0) {
        in_no_answer(c);
        return;
    }
    c->slots.count = 0;
    c->in.asked = wh_net_ms();
    c->in.due = c->in.asked + (unsigned int)ROUND_TRIP_MS;
    c->in.state = IN_ASKS;
    /* If it fails, reading the answer will too, and is dealt with there. */
    if (wh_mailbox_list_send(m) != 0) m->ws.gone = 1;
}

/* The list is in: join the newest message on it, if there is one for us. */
static void in_look(wh_chat *c)
{
    wh_mailbox *m = &c->in.m;
    wh_chat_found found;
    wh_rot_slots now;
    char code[WH_CHAT_CODE_MAX];
    int n;

    if (c->slots.count == 0 || c->hooks->load(c->hooks->ctx, &now) != 0) {
        in_pause(c, 0);
        return;
    }
    n = wh_rot_look_secrets(&now, c->look);
    if (!wh_chat_newest((const unsigned char (*)[WH_ROT_SECRET_LEN])c->look, n, !c->first,
                        wh_net_unix_time(), &c->slots, c->memory, &found)) {
        in_pause(c, 0);
        return;
    }
    if (c->turn == TURN_FREE) c->turn = TURN_IN;
    wh_chat_mark_tried(c->memory, &found);
    for (n = 0; n < WH_ROT_SECRET_LEN; n++) c->in.met[n] = c->look[found.secret][n];
    wh_chat_code(c->in.met, !c->first, found.second, code);
    if (wh_mailbox_claim(m, code) != 0 ||
        wh_mailbox_pake_send(m, c->server->appid, code) != 0) {
        wh_mailbox_close(m, "errory");
        in_done(c, 0);
        return;
    }
    c->in.state = IN_JOINS;
    c->in.due = wh_net_ms() + SILENCE_MS;
}

static void in_refuse(wh_chat *c)
{
    wh_xfer_reject(&c->in.m, REFUSED_REASON);
    wh_mailbox_close(&c->in.m, "errory");
    in_done(c, 0);
}

/* c->raw holds the text that came: takeChatMessage, then say so. */
static void in_take(wh_chat *c)
{
    const wh_chat_hooks *h = c->hooks;
    wh_rot_slots now;
    char id[WH_CHAT_ID_LEN + 1];
    int rotates;

    c->in.exchange.rotates = 0;
    if (wh_chat_parse(c->raw, id, &rotates, c->text) != 0 ||
        /* Only a device that said it could is ever asked to rotate. */
        (rotates && c->turn != TURN_IN)) {
        in_refuse(c);
        return;
    }
    if (rotates) {
        if (h->load(h->ctx, &now) != 0 ||
            wh_rot_begin_receive(&now, c->in.met, &c->in.meeting, &c->in.exchange) != WH_ROT_OK ||
            h->store(h->ctx, &now) != 0) {
            in_refuse(c);
            return;
        }
        c->secrets_moved = 1;
    }
    /* Nothing is said to have arrived that nobody will see. */
    if (h->received(h->ctx, id, c->text) < 0) {
        in_refuse(c);
        return;
    }
    note_message(c);
    tell_step(c, 0);
    /* If it is not known that the other device was told, the rotation stays
     * half done: it sends the message again, as the same one. */
    if (wh_xfer_acknowledge_text(&c->in.m) != 0) c->in.exchange.rotates = 0;
    if (wh_mailbox_close(&c->in.m, "happy") != 0) c->in.exchange.rotates = 0;
    finish_rotation(c, &c->in.exchange);
    in_done(c, 1);
}

/* Move the incoming side on. Returns 0 if it is waiting for something. */
static int in_step(wh_chat *c)
{
    wh_mailbox *m = &c->in.m;
    long rc;

    if (c->in.state == IN_PAUSES) {
        if (m->ws.conn && (m->ws.rx_len > 0 || m->ws.gone) && wh_mailbox_idle(m) != 0) {
            wh_ws_close(&m->ws);
        }
        if (!is_past(c->in.due)) return 0;
        in_ask(c);
        return 1;
    }

    rc = c->in.state == IN_ASKS  ? wh_mailbox_list_take(m, wh_chat_collect, &c->slots)
       : c->in.state == IN_JOINS ? wh_mailbox_pake_take(m)
       : c->in.state == IN_MEETS ? wh_mailbox_version_take(m, &c->in.meeting)
                                 : wh_xfer_take_text(m, c->raw, sizeof(c->raw));

    if (rc == WH_MAILBOX_NOT_YET) {
        if (!is_past(c->in.due)) return 0;
        if (c->in.state == IN_ASKS) {
            wh_ws_close(&m->ws);
            in_no_answer(c);
        } else {
            /* Left behind by a device that crashed, or one that is gone. */
            wh_mailbox_close(m, "errory");
            in_done(c, 0);
        }
        return 1;
    }

    switch (c->in.state) {
    case IN_ASKS: {
        unsigned int took = wh_net_ms() - c->in.asked;
        if (rc < 0) {
            wh_ws_close(&m->ws);
            /* A connection that had been open may just be gone: the phone
             * changed networks. Try a new one now - unless the server was
             * only too slow, and would be pushed over by that. */
            if (!c->in.fresh && took <= POLL_SLOW_MS) in_ask(c);
            else in_no_answer(c);
            return 1;
        }
        c->in.easing = wh_chat_next_easing(c->in.easing, 1, took);
        tell_trouble(c, 0);
        in_look(c);
        return 1;
    }
    case IN_JOINS: {
        wh_rot_hello hello;
        wh_rot_slots now;
        if (rc != 0 || c->hooks->load(c->hooks->ctx, &now) != 0) break;
        /* In a chat this says that we hold our turn, and can rotate. */
        wh_rot_hello_for(now.base, c->turn == TURN_IN, &hello);
        if (wh_mailbox_version_send(m, &hello) != 0) break;
        c->in.state = IN_MEETS;
        c->in.due = wh_net_ms() + SILENCE_MS;
        return 1;
    }
    case IN_MEETS:
        if (rc != 0) break;
        if (!c->in.meeting.peer_has_hello ||
            !wh_rot_sender_matches(c->in.met, c->in.meeting.peer.base)) {
            wh_paired_close_refused(m);
            tell_step(c, 1);
            in_done(c, 0);
            return 1;
        }
        if (!c->in.meeting.peer.wants && c->turn == TURN_IN) c->turn = TURN_FREE;
        c->in.state = IN_READS;
        c->in.due = wh_net_ms() + SILENCE_MS;
        return 1;
    default:
        if (rc == WH_XFER_CLOSED) tell_step(c, 1);
        if (rc < 0) break;
        in_take(c);
        return 1;
    }
    wh_mailbox_close(m, rc == -2 && c->in.state == IN_MEETS ? "scary" : "errory");
    in_done(c, 0);
    return 1;
}

/* --- both */

static unsigned long until(unsigned int due, unsigned long ms)
{
    unsigned int left;
    if (is_past(due)) return 0;
    left = due - wh_net_ms();
    return (unsigned long)left < ms ? (unsigned long)left : ms;
}

void wh_chat_run(wh_chat *c, const wh_paired_server *server, int first,
                 wh_chat_memory *memory, const wh_chat_hooks *hooks,
                 wh_mailbox_bufs *out_bufs, wh_mailbox_bufs *in_bufs)
{
    wh_ws *both[2];

    c->server = server;
    c->hooks = hooks;
    c->memory = memory;
    c->first = first;
    c->turn = TURN_FREE;
    c->secrets_moved = 0;
    c->has_last_message = 0;
    c->last_message = 0;
    c->trouble = 0;
    c->step_lost = 0;
    c->out.state = OUT_NONE;
    c->in.state = IN_PAUSES;
    c->in.due = wh_net_ms();
    c->in.easing = 1;
    c->in.burst = 0;
    wh_mailbox_init(&c->out.m, out_bufs);
    wh_mailbox_init(&c->in.m, in_bufs);
    both[0] = &c->out.m.ws;
    both[1] = &c->in.m.ws;
    wh_net_set_read_timeout(ROUND_TRIP_MS);

    while (!wh_net_cancelled() && hooks->open(hooks->ctx)) {
        unsigned long ms = POLL_MAX_MS;
        int moved = out_step(c);
        if (in_step(c)) moved = 1;
        if (moved) continue;

        ms = until(c->in.due, ms);
        if (c->out.state == OUT_WAITS) ms = until(c->out.deadline, ms);
        else if (c->out.state != OUT_NONE) ms = until(c->out.due, ms);
        if (ms > 0) wh_ws_wait(both, 2, ms);
    }

    /* Give back what is claimed, so that the other device does not go
     * after it. */
    if (c->out.state >= OUT_WAITS) wh_mailbox_close(&c->out.m, "errory");
    if (c->in.state >= IN_JOINS) wh_mailbox_close(&c->in.m, "errory");
    else wh_ws_close(&c->in.m.ws);
    wh_net_set_read_timeout(0);
}
