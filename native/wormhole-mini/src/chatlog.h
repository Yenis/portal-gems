/* A chat's messages: what may be in one, how it goes over the wire, and the
 * conversation as it is shown and sent from.
 *
 * The C side of packages/core/src/chat.ts and conversation.ts, which hold the
 * rules (docs/MESSAGING-DESIGN-REVISION-3.md, sections 3 and 5). A
 * conversation lives in memory and is never written anywhere.
 *
 * Nothing here allocates or locks. A wh_chatlog is about 110 KB, so the
 * caller puts it on the heap, and guards it if two threads use it. */
#ifndef WH_CHATLOG_H
#define WH_CHATLOG_H

#include "xfer.h"      /* WH_TEXT_MAX */

#ifdef __cplusplus
extern "C" {
#endif

/* CHAT_MAX_CHARS: how long a typed message may be, in characters. */
#define WH_CHAT_MAX_CHARS 400
/* A message's identity: 16 lower-case hex digits. A retry keeps it. */
#define WH_CHAT_ID_LEN 16
/* "PGCHAT1:" + identity + ":r:" */
#define WH_CHAT_HEAD_LEN 27

/* --- one message ------------------------------------------------------- */

/* cleanChatText, on UTF-8: line breaks become '\n', a tab a space; control
 * characters and the ones that turn the direction of text around are left
 * out; what is not a character becomes U+FFFD. Returns the length written, or
 * -1 if it does not fit. `out` may not be `in`. */
long wh_chat_clean(const char *in, char *out, unsigned long cap);

/* Take blanks off both ends, in place. Returns the length left. */
unsigned long wh_chat_trim(char *text);

/* Characters as a person counts them, near enough. */
unsigned long wh_chat_chars(const char *text);

#define WH_CHAT_TYPED_OK         0
#define WH_CHAT_TYPED_EMPTY     -1
#define WH_CHAT_TYPED_TOO_LONG  -2   /* over WH_CHAT_MAX_CHARS */
#define WH_CHAT_TYPED_TOO_BIG   -3   /* within them, too much for the other device */

/* checkTyped: what a person typed, cleaned into `out`. `peer_max` is the
 * longest text the other device takes, in bytes. */
int wh_chat_check_typed(const char *typed, unsigned long peer_max,
                        char *out, unsigned long cap);

/* encodeChatMessage. Returns the length, or -1 if it does not fit. */
long wh_chat_encode(const char *id, int rotates, const char *text,
                    char *out, unsigned long cap);

/* parseChatMessage: 0, or -1 for one to refuse. `text` holds WH_TEXT_MAX + 1
 * bytes. */
int wh_chat_parse(const char *raw, char id[WH_CHAT_ID_LEN + 1], int *rotates,
                  char *text);

void wh_chat_new_id(char id[WH_CHAT_ID_LEN + 1]);

/* --- a conversation ---------------------------------------------------- */

#define WH_CHATLOG_KEEPS 100       /* CHAT_KEEPS is 500 on the other devices */
#define WH_CHATLOG_REMEMBERS 200   /* identities received, to know a repeat */

enum {
    WH_CHAT_THEIRS = 0,
    WH_CHAT_QUEUED,
    WH_CHAT_SENDING,
    WH_CHAT_SENT,
    WH_CHAT_FAILED
};

/* ChatFailure. */
enum {
    WH_CHAT_NO_FAILURE = 0,
    WH_CHAT_UNANSWERED,       /* nobody picked it up */
    WH_CHAT_CANCELLED,
    WH_CHAT_OUT_OF_STEP,      /* the two have to be paired again */
    WH_CHAT_ERROR             /* the network, the server, a refusal */
};

typedef struct {
    char id[WH_CHAT_ID_LEN + 1];
    unsigned char status;
    unsigned char failure;
    unsigned long at;         /* Unix time it was sent, last tried, or came */
    char text[WH_TEXT_MAX + 1];
} wh_chat_entry;

typedef struct {
    wh_chat_entry e[WH_CHATLOG_KEEPS];     /* oldest first */
    int count;
    int dropped_older;
    char seen[WH_CHATLOG_REMEMBERS][WH_CHAT_ID_LEN + 1];
    int seen_count;
    int seen_next;
    unsigned int version;                  /* moves with every change */
} wh_chatlog;

void wh_chatlog_clear(wh_chatlog *c);

/* withTyped. -1 if there is no room, which takes WH_CHATLOG_KEEPS messages
 * all still waiting to be sent. */
int wh_chatlog_typed(wh_chatlog *c, const char *id, const char *text, unsigned long now);

/* nextToSend and withSending in one: the message to send now, marked as on
 * its way and copied out. 0 for none: one is on its way at a time. */
int wh_chatlog_next(wh_chatlog *c, wh_chat_entry *out);

/* Whether it is still on its way: not cancelled, and not forgotten. */
int wh_chatlog_sending(const wh_chatlog *c, const char *id);

void wh_chatlog_sent(wh_chatlog *c, const char *id, unsigned long now);
/* withFailed: everything queued behind it fails with it. */
void wh_chatlog_failed(wh_chatlog *c, const char *id, int failure);
void wh_chatlog_cancel(wh_chatlog *c, const char *id);
/* withSendingStopped: the chat was left. */
void wh_chatlog_stop(wh_chatlog *c);
/* withRetried: with the identity it has, at the end. */
void wh_chatlog_retry(wh_chatlog *c, const char *id, unsigned long now);
/* withReceived. Returns 1 if it is new, 0 for a repeat, which changes
 * nothing, or -1 if there is no room, as above. */
int wh_chatlog_received(wh_chatlog *c, const char *id, const char *text, unsigned long now);

#ifdef __cplusplus
}
#endif
#endif /* WH_CHATLOG_H */
