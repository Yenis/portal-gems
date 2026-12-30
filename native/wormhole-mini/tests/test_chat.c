/* Chat: the C side must follow packages/core/src - chatcodes.ts, chat.ts,
 * conversation.ts - exactly, or a phone and a laptop never find each other's
 * messages. The codes are core's own vectors (chatcodes.test.ts), which were
 * checked against an independent Python implementation. What needs a server
 * and a second device, src/chat.c's wh_chat_run, is what
 * scripts/chat-smoke.py plays, with this client at either end. */
#include <stdio.h>
#include <string.h>

#include "../src/chat.h"

static int failures = 0;
static int checks = 0;

static void check(const char *what, int ok)
{
    checks++;
    if (!ok) failures++;
    printf("%s %s\n", ok ? "ok  " : "FAIL", what);
}

#define T 1800000000UL

static unsigned char g_secrets[3][WH_ROT_SECRET_LEN];
#define SECRETS ((const unsigned char (*)[WH_ROT_SECRET_LEN])g_secrets)
static wh_chat_memory g_memory;
static wh_chat_slots g_slots;
static wh_chatlog g_log;

/* List the slot of a message from the first device on secret `s`. */
static void list(int s, unsigned long second, int first)
{
    char code[WH_CHAT_CODE_MAX];
    wh_chat_code(g_secrets[s], first, second, code);
    wh_chat_collect(&g_slots, code, 16);
}

static void fresh(void)
{
    memset(&g_memory, 0, sizeof(g_memory));
    g_slots.count = 0;
}

static void test_codes(void)
{
    char code[WH_CHAT_CODE_MAX];
    unsigned long i, second, wait, high, low;
    int ok = 1;

    wh_chat_code(g_secrets[0], 1, T, code);
    check("v1 vector: first", strcmp(code, "1166660715702068-fb228cc070-1973f168bd") == 0);
    wh_chat_code(g_secrets[0], 0, T, code);
    check("v1 vector: second", strcmp(code, "1084644124127661-5f8524cc3b-9b9a785e63") == 0);
    wh_chat_code(g_secrets[0], 1, T + 1, code);
    check("v1 vector: a second later", strcmp(code, "5680909848373048-ea9991ff29-b0c23026c9") == 0);
    wh_chat_code(g_secrets[0], 1, T + 2, code);
    check("v1 vector: a half that needs its zero",
          strcmp(code, "3141550705866330-d59ca141ad-ff3437fd21") == 0);

    for (i = 0; i < 2000; i++) {
        wh_chat_slot(g_secrets[0], 1, T + i, &high, &low);
        if (high < 10000000UL || high > 99999999UL || low > 99999999UL) ok = 0;
    }
    check("slots are always 16 digits", ok);

    fresh();
    check("the first message goes now", wh_chat_next_second(&g_memory, T, &second) == 0 && second == T);
    wait = wh_chat_next_second(&g_memory, T, &second);
    check("a second one in the same second waits", wait == 1000 && second == T + 1);
    wait = wh_chat_next_second(&g_memory, T + 9, &second);
    check("and later there is nothing to wait for", wait == 0 && second == T + 9);
    wait = wh_chat_next_second(&g_memory, T - 100, &second);
    check("a clock set back a little goes on counting", wait == 1000 && second == T + 10);
    wait = wh_chat_next_second(&g_memory, T - 1000, &second);
    check("set back a lot, it starts again", wait == 0 && second == T - 1000);

    check("rotation is due on the first message", wh_chat_rotation_due(&g_memory, T));
    g_memory.rotated_at = T;
    check("not a minute later", !wh_chat_rotation_due(&g_memory, T + 60));
    check("a day later it is", wh_chat_rotation_due(&g_memory, T + 86400UL));
    check("and when the clock was set back", wh_chat_rotation_due(&g_memory, T - 1));
}

static int newest(int secrets, unsigned long now, wh_chat_found *found)
{
    return wh_chat_newest(SECRETS, secrets, 1, now, &g_slots, &g_memory, found);
}

static void test_looking(void)
{
    static const long AT[] = { -420, -1, 0, 300 };
    wh_chat_found found;
    int i, ok = 1;

    fresh();
    wh_chat_collect(&g_slots, "7", 1);
    wh_chat_collect(&g_slots, "12345678", 8);
    wh_chat_collect(&g_slots, "123456781234567x", 16);
    check("only 16 digits are a chat", g_slots.count == 0);
    check("an empty list has nothing", !newest(3, T, &found));

    for (i = 0; i < 4; i++) {
        fresh();
        list(1, T + (unsigned long)AT[i], 1);
        if (!newest(3, T, &found) || found.secret != 1 ||
            found.second != T + (unsigned long)AT[i]) ok = 0;
    }
    check("two minutes back and five either way", ok);
    fresh();
    list(0, T - 421, 1);
    list(0, T + 301, 1);
    check("and no further", !newest(3, T, &found));

    fresh();
    list(0, T, 0);
    check("not its own messages", !newest(3, T, &found));

    fresh();
    list(1, T - 60, 1);
    list(2, T - 10, 1);
    list(0, T - 30, 1);
    check("the newest, whichever secret it is on",
          newest(3, T, &found) && found.secret == 2 && found.second == T - 10);
    check("not on a secret it does not hold", newest(2, T, &found) && found.secret == 0);

    newest(3, T, &found);
    wh_chat_mark_tried(&g_memory, &found);
    check("one that was joined is not found again",
          newest(3, T, &found) && found.second == T - 30);
    wh_chat_mark_tried(&g_memory, &found);
    newest(3, T, &found);
    wh_chat_mark_tried(&g_memory, &found);
    check("until none is left", !newest(3, T, &found));

    fresh();
    for (i = 0; i < 2 * WH_CHAT_SLOTS_MAX; i++) wh_chat_collect(&g_slots, "1234567812345678", 16);
    check("a list longer than there is room for", g_slots.count == WH_CHAT_SLOTS_MAX);

    check("easing: a quick answer", wh_chat_next_easing(4, 1, 3000) == 1);
    check("easing: a slow one", wh_chat_next_easing(1, 1, 3001) == 2);
    check("easing: none, and no further than six", wh_chat_next_easing(4, 0, 0) == 6);
    check("pauses", wh_chat_poll_pause(1, 1) == 10000 && wh_chat_poll_pause(1, 0) == 30000 &&
                        wh_chat_poll_pause(2, 0) == 60000 && wh_chat_poll_pause(6, 0) == 60000);
}

static int cleans(const char *raw, const char *clean)
{
    char out[256];
    return wh_chat_clean(raw, out, sizeof(out)) == (long)strlen(clean) && strcmp(out, clean) == 0;
}

static void test_messages(void)
{
    static const char ID[] = "0123456789abcdef";
    static char big[2 * WH_TEXT_MAX];
    static char out[2 * WH_TEXT_MAX];
    static char text[WH_TEXT_MAX + 1];
    char id[WH_CHAT_ID_LEN + 1];
    int rotates, i;

    check("clean: line breaks", cleans("a\r\nb\rc\xe2\x80\xa8" "d\xc2\x85" "e", "a\nb\nc\nd\ne"));
    check("clean: a tab, and control characters", cleans("a\tb\x01\x7f\xc2\x9f" "c", "a bc"));
    check("clean: what turns text around goes",
          cleans("a\xe2\x80\xae" "b\xe2\x81\xa6" "c\xe2\x80\xad", "abc"));
    check("clean: the plain direction marks stay", cleans("\xe2\x80\x8f" "a", "\xe2\x80\x8f" "a"));
    check("clean: letters of every length", cleans("\xc4\x87\xe6\x97\xa5\xf0\x9f\x98\x80", "\xc4\x87\xe6\x97\xa5\xf0\x9f\x98\x80"));
    check("clean: what is not UTF-8",
          cleans("a\xff" "b\xe6\x97" "c\xc0\xaf", "a\xef\xbf\xbd" "b\xef\xbf\xbd\xef\xbf\xbd" "c\xef\xbf\xbd\xef\xbf\xbd"));
    check("clean: cut off in the middle", cleans("a\xf0\x9f\x98", "a\xef\xbf\xbd\xef\xbf\xbd\xef\xbf\xbd"));
    check("clean: half a surrogate pair", cleans("\xed\xa0\xbd" "x", "\xef\xbf\xbd" "x"));
    check("clean: too long says so", wh_chat_clean("abcd", out, 4) == -1);

    check("encode", wh_chat_encode(ID, 1, "hi", out, sizeof(out)) == WH_CHAT_HEAD_LEN + 2 &&
                        strcmp(out, "PGCHAT1:0123456789abcdef:r:hi") == 0);
    check("parse", wh_chat_parse(out, id, &rotates, text) == 0 && strcmp(id, ID) == 0 &&
                       rotates && strcmp(text, "hi") == 0);
    check("parse: not rotating, and cleaned",
          wh_chat_parse("PGCHAT1:0123456789abcdef:n:a\xe2\x80\xae" "b\r\nc", id, &rotates, text) == 0 &&
              !rotates && strcmp(text, "ab\nc") == 0);
    check("parse: refuses an ordinary text", wh_chat_parse("hello there, how are you today?", id, &rotates, text) != 0);
    check("parse: refuses another version",
          wh_chat_parse("PGCHAT2:0123456789abcdef:n:a", id, &rotates, text) != 0);
    check("parse: refuses a capital digit",
          wh_chat_parse("PGCHAT1:0123456789abcdeF:n:a", id, &rotates, text) != 0);
    check("parse: refuses another mark",
          wh_chat_parse("PGCHAT1:0123456789abcdef:x:a", id, &rotates, text) != 0);
    check("parse: refuses nothing to show",
          wh_chat_parse("PGCHAT1:0123456789abcdef:n: \n\xc2\xa0", id, &rotates, text) != 0 &&
              wh_chat_parse("PGCHAT1:0123456789abcdef:n:", id, &rotates, text) != 0);

    memset(big, 'a', sizeof(big));
    memcpy(big, "PGCHAT1:0123456789abcdef:n:", WH_CHAT_HEAD_LEN);
    big[WH_TEXT_MAX] = '\0';
    check("parse: as long as the phone takes", wh_chat_parse(big, id, &rotates, text) == 0);
    big[WH_TEXT_MAX] = 'a';
    big[WH_TEXT_MAX + 1] = '\0';
    check("parse: and not a byte more", wh_chat_parse(big, id, &rotates, text) != 0);

    check("typed: blanks come off", wh_chat_check_typed(" \n hi there\xe3\x80\x80 ", 1000, out, sizeof(out)) == 0 &&
                                        strcmp(out, "hi there") == 0);
    check("typed: nothing", wh_chat_check_typed(" \n", 1000, out, sizeof(out)) == WH_CHAT_TYPED_EMPTY);
    memset(big, 'x', 401);
    big[400] = '\0';
    check("typed: 400 characters", wh_chat_check_typed(big, 1000, out, sizeof(out)) == 0);
    big[400] = 'x';
    big[401] = '\0';
    check("typed: 401", wh_chat_check_typed(big, 1000, out, sizeof(out)) == WH_CHAT_TYPED_TOO_LONG);
    for (i = 0; i < 400; i++) memcpy(big + 3 * i, "\xe6\x97\xa5", 3);
    big[1200] = '\0';
    check("typed: 400 that take three bytes each",
          wh_chat_check_typed(big, 100000, out, sizeof(out)) == WH_CHAT_TYPED_TOO_BIG);
    big[3 * 324] = '\0';
    check("typed: as many as fit", wh_chat_check_typed(big, 100000, out, sizeof(out)) == 0);
    check("typed: the other device takes less",
          wh_chat_check_typed("0123456789", WH_CHAT_HEAD_LEN + 9, out, sizeof(out)) == WH_CHAT_TYPED_TOO_BIG);

    wh_chat_new_id(id);
    check("a new identity is one", wh_chat_encode(id, 0, "x", out, sizeof(out)) > 0 &&
                                       wh_chat_parse(out, id, &rotates, text) == 0);
}

static const wh_chat_entry *entry(int i) { return &g_log.e[i]; }

static void test_conversation(void)
{
    wh_chat_entry next;
    char id[WH_CHAT_ID_LEN + 1];
    unsigned int before;
    int i;

    memset(&g_log, 0, sizeof(g_log));
    check("nothing to send at first", !wh_chatlog_next(&g_log, &next));
    wh_chatlog_typed(&g_log, "a", "one", T);
    wh_chatlog_typed(&g_log, "b", "two", T);
    wh_chatlog_typed(&g_log, "c", "three", T);
    check("the oldest goes first", wh_chatlog_next(&g_log, &next) && strcmp(next.id, "a") == 0 &&
                                       wh_chatlog_sending(&g_log, "a"));
    check("one at a time", !wh_chatlog_next(&g_log, &next));
    wh_chatlog_sent(&g_log, "a", T + 5);
    check("sent", entry(0)->status == WH_CHAT_SENT && entry(0)->at == T + 5);
    wh_chatlog_next(&g_log, &next);
    wh_chatlog_failed(&g_log, "b", WH_CHAT_UNANSWERED);
    check("the queue fails with the one before it",
          entry(1)->failure == WH_CHAT_UNANSWERED && entry(2)->failure == WH_CHAT_UNANSWERED &&
              entry(0)->status == WH_CHAT_SENT);
    before = g_log.version;
    wh_chatlog_failed(&g_log, "b", WH_CHAT_ERROR);
    check("a failure of one that is not on its way is none", g_log.version == before);

    wh_chatlog_retry(&g_log, "b", T + 9);
    check("a retry moves to the end, as the same message",
          strcmp(entry(1)->id, "c") == 0 && strcmp(entry(2)->id, "b") == 0 &&
              strcmp(entry(2)->text, "two") == 0 && entry(2)->status == WH_CHAT_QUEUED &&
              entry(2)->failure == WH_CHAT_NO_FAILURE && entry(2)->at == T + 9);
    wh_chatlog_typed(&g_log, "d", "four", T);
    wh_chatlog_cancel(&g_log, "d");
    check("a queued one is cancelled alone",
          entry(3)->failure == WH_CHAT_CANCELLED && entry(2)->status == WH_CHAT_QUEUED);
    wh_chatlog_typed(&g_log, "e", "five", T);
    wh_chatlog_next(&g_log, &next);
    wh_chatlog_cancel(&g_log, "b");
    check("one on its way takes the queue with it",
          entry(2)->failure == WH_CHAT_CANCELLED && entry(4)->failure == WH_CHAT_CANCELLED &&
              !wh_chatlog_sending(&g_log, "b"));
    wh_chatlog_sent(&g_log, "b", T);
    check("cancelled just as it arrived, it did arrive",
          entry(2)->status == WH_CHAT_SENT && entry(2)->failure == WH_CHAT_NO_FAILURE);

    check("received", wh_chatlog_received(&g_log, "a", "hello", T) == 1 &&
                          entry(5)->status == WH_CHAT_THEIRS);
    check("their identity is not taken for one of ours",
          (wh_chatlog_failed(&g_log, "a", WH_CHAT_ERROR), entry(5)->status == WH_CHAT_THEIRS));
    before = g_log.version;
    check("a repeat changes nothing", wh_chatlog_received(&g_log, "a", "hello", T) == 0 &&
                                          g_log.version == before && g_log.count == 6);

    wh_chatlog_clear(&g_log);
    wh_chatlog_typed(&g_log, "waits", "x", T);
    for (i = 0; i < 250; i++) {
        sprintf(id, "%d", i);
        wh_chatlog_received(&g_log, id, "y", T);
    }
    check("the oldest are dropped, but none still to be sent",
          g_log.count == WH_CHATLOG_KEEPS && g_log.dropped_older &&
              strcmp(entry(0)->id, "waits") == 0 && strcmp(entry(1)->id, "151") == 0 &&
              strcmp(entry(99)->id, "249") == 0);
    check("a repeat is known after its message is gone",
          wh_chatlog_received(&g_log, "60", "y", T) == 0);

    wh_chatlog_clear(&g_log);
    for (i = 0; i < WH_CHATLOG_KEEPS; i++) wh_chatlog_typed(&g_log, "q", "z", T);
    check("full of messages to send: no more",
          wh_chatlog_typed(&g_log, "q", "z", T) == -1 && wh_chatlog_received(&g_log, "n", "z", T) == -1);
    wh_chatlog_stop(&g_log);
    check("leaving fails them all", entry(0)->failure == WH_CHAT_CANCELLED &&
                                        entry(99)->failure == WH_CHAT_CANCELLED);
    check("and makes room", wh_chatlog_received(&g_log, "n", "z", T) == 1);
}

int main(void)
{
    static const int FROM[3] = { 0, 50, 100 };
    int s, i;
    for (s = 0; s < 3; s++) {
        for (i = 0; i < WH_ROT_SECRET_LEN; i++) g_secrets[s][i] = (unsigned char)(FROM[s] + i);
    }
    test_codes();
    test_looking();
    test_messages();
    test_conversation();
    printf("\n%d checks, %d failures\n", checks, failures);
    return failures ? 1 : 0;
}
