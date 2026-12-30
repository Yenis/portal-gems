/* A chat with one paired device, for as long as it is open.
 *
 * The C side of packages/core/src/chats.ts and what it stands on - chatcodes,
 * chatrotation, chatexchange - which hold the rules
 * (docs/MESSAGING-DESIGN-REVISION-3.md, sections 3, 4 and 6).
 *
 * Every message is a wormhole of its own, on a code both devices can work out:
 * the sender claims it and waits, up to two minutes, for the other to look at
 * the server's list, find it and join. Both may be sending at once, so each
 * has to go on looking while its own message waits. Two connections, then,
 * and one thread: each side of the chat is a state that moves on when
 * something arrives or its time is up, and only connecting, claiming and
 * closing - single round trips - are waited for.
 *
 * The conversation is not kept here but behind the hooks, which run on the
 * chat's own thread, inside wh_chat_run. */
#ifndef WH_CHAT_H
#define WH_CHAT_H

#include "chatlog.h"
#include "mailbox.h"
#include "paired.h"
#include "rotate.h"

#ifdef __cplusplus
extern "C" {
#endif

/* --- codes (chatcodes.ts) ---------------------------------------------- */

#define WH_CHAT_WAIT_S             120UL   /* CHAT_WAIT_MS */
#define WH_CHAT_CLOCK_TOLERANCE_S  300UL
/* "NNNNNNNNNNNNNNNN-xxxxxxxxxx-xxxxxxxxxx" and a NUL. */
#define WH_CHAT_CODE_MAX 40

/* deriveChatCode: the code of the message that the device in the role
 * `first` (or the second) sends in `second`, Unix time. */
void wh_chat_code(const unsigned char secret[WH_ROT_SECRET_LEN], int first,
                  unsigned long second, char out[WH_CHAT_CODE_MAX]);

/* The two halves of its slot number, eight digits each. */
void wh_chat_slot(const unsigned char secret[WH_ROT_SECRET_LEN], int first,
                  unsigned long second, unsigned long *high, unsigned long *low);

/* What has to outlive a conversation that is forgotten, for as long as the
 * app runs: a second must not be used for two messages, nor a slot be joined
 * twice. One per pairing, zeroed at the start. */
#define WH_CHAT_TRIED 64
typedef struct {
    unsigned long last_second;     /* 0: none yet */
    unsigned long rotated_at;      /* Unix time, 0: not since the app started */
    unsigned long tried_high[WH_CHAT_TRIED];
    unsigned long tried_low[WH_CHAT_TRIED];
    int tried_count;
    int tried_next;
} wh_chat_memory;

/* nextChatSecond: the second the next message is sent in, noted as used.
 * Returns the milliseconds to wait before claiming its code. */
unsigned long wh_chat_next_second(wh_chat_memory *memory, unsigned long now,
                                  unsigned long *second);

/* chatRotationDue. */
int wh_chat_rotation_due(const wh_chat_memory *memory, unsigned long now);

/* The chat slots on the server's list. */
#define WH_CHAT_SLOTS_MAX 1200
typedef struct {
    unsigned long high[WH_CHAT_SLOTS_MAX];
    unsigned long low[WH_CHAT_SLOTS_MAX];
    int count;
} wh_chat_slots;

/* For wh_mailbox_list_take: keeps what is 16 digits. */
void wh_chat_collect(void *slots, const char *nameplate, unsigned long len);

typedef struct {
    int secret;                    /* which of `secrets` */
    unsigned long second;
    unsigned long high, low;
} wh_chat_found;

/* ChatCodes.newest: the newest message from the device in the role `first`
 * among the slots listed, leaving out those tried. Returns 1, or 0. */
int wh_chat_newest(const unsigned char secrets[3][WH_ROT_SECRET_LEN], int count,
                   int first, unsigned long now, const wh_chat_slots *listed,
                   const wh_chat_memory *memory, wh_chat_found *found);

void wh_chat_mark_tried(wh_chat_memory *memory, const wh_chat_found *found);

/* --- when to ask the server (chat.ts) ---------------------------------- */

/* nextEasing; `answered` zero for no answer. */
int wh_chat_next_easing(int easing, int answered, unsigned long reply_ms);
/* chatPollPauseMs; `active`: a message within the last minute. */
unsigned long wh_chat_poll_pause(int easing, int active);

/* --- a chat ------------------------------------------------------------- */

typedef struct {
    void *ctx;

    /* The pairing's secrets as they are stored now, and storing them.
     * Return 0, or -1. The chat is the only one to move them meanwhile. */
    int (*load)(void *ctx, wh_rot_slots *slots);
    int (*store)(void *ctx, const wh_rot_slots *slots);

    /* The next message to send, marked as on its way: 1, or 0 for none. */
    int (*next)(void *ctx, wh_chat_entry *out);
    /* Whether it is still to be sent. */
    int (*sending)(void *ctx, const char *id);
    void (*sent)(void *ctx, const char *id);
    void (*failed)(void *ctx, const char *id, int failure);
    /* A message has come. Negative if nobody will see it: it is then refused
     * rather than acknowledged. */
    int (*received)(void *ctx, const char *id, const char *text);

    /* ChatView's two notices, called when they change. */
    void (*server_trouble)(void *ctx, int on);
    void (*out_of_step)(void *ctx, int on);

    /* Whether the chat is still open. */
    int (*open)(void *ctx);
} wh_chat_hooks;

/* Everything a chat keeps while it runs, the mailbox buffers aside. About
 * 12 KB; declare one statically. */
typedef struct {
    const wh_paired_server *server;
    const wh_chat_hooks *hooks;
    wh_chat_memory *memory;
    int first;                     /* this device's role */

    int turn;                      /* who may move the secrets now */
    int secrets_moved;             /* since the outgoing code was looked at */
    int has_last_message;
    unsigned int last_message;     /* wh_net_ms of it, sent or received */
    int trouble, step_lost;        /* the notices as last told */

    struct {
        wh_mailbox m;
        int state;
        unsigned int due;          /* when the state's time is up */
        unsigned int deadline;     /* for the message to be picked up */
        int tries;
        wh_chat_entry message;
        wh_rot_slots claimed;      /* the secrets its code was made from */
        int rotation_due;
        wh_rot_exchange exchange;
        wh_rot_meeting meeting;
    } out;

    struct {
        wh_mailbox m;
        int state;
        unsigned int due;
        unsigned int asked;        /* when the list was asked for */
        int fresh;                 /* on a connection made for it */
        int easing;
        int burst;                 /* pauses of a burst still to come */
        unsigned char met[WH_ROT_SECRET_LEN];
        wh_rot_exchange exchange;
        wh_rot_meeting meeting;
    } in;

    wh_chat_slots slots;
    char raw[WH_TEXT_MAX + 1];
    char text[WH_TEXT_MAX + 1];
    unsigned char look[3][WH_ROT_SECRET_LEN];
} wh_chat;

/* Run a chat until `hooks->open` says no, or the job is cancelled. `first`:
 * this device showed the pairing code. The two sets of buffers are for the
 * two connections. wh_net_wait's wake makes it look at the hooks at once:
 * wake it after a message was typed or cancelled, and when it is closed. */
void wh_chat_run(wh_chat *c, const wh_paired_server *server, int first,
                 wh_chat_memory *memory, const wh_chat_hooks *hooks,
                 wh_mailbox_bufs *out_bufs, wh_mailbox_bufs *in_bufs);

#ifdef __cplusplus
}
#endif
#endif /* WH_CHAT_H */
