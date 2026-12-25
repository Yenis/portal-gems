/* Pairing: the C side must agree with packages/core/src/pairing.ts to the
 * byte, or a paired phone and laptop derive different codes and never meet.
 *
 * Every literal below is pinned in core's own tests too
 * (src/__tests__/pairing.test.ts), and was cross-checked against a third,
 * independent implementation in Python's hmac/hashlib before being frozen.
 * Change one here and the other two will disagree - which is the point. */
#include <stdio.h>
#include <string.h>

#include "../src/pair.h"
#include "../src/base64.h"

static int failures = 0;
static int checks = 0;

static void check(const char *what, int ok)
{
    checks++;
    if (!ok) failures++;
    printf("%s %s\n", ok ? "ok  " : "FAIL", what);
}

/* The secret core's vectors use: bytes 0x00..0x1f. */
static void vector_secret(unsigned char s[WH_PAIR_SECRET_LEN])
{
    int i;
    for (i = 0; i < WH_PAIR_SECRET_LEN; i++) s[i] = (unsigned char)i;
}

static const char VECTOR_PAYLOAD[] =
    "PGPAIR1:eyJ2IjoxLCJuYW1lIjoiTm9raWEgRTcyIMSNxIfFviIsInNlY3JldCI6IkFB"
    "RUNBd1FGQmdjSUNRb0xEQTBPRHhBUkVoTVVGUllYR0JrYUd4d2RIaDgifQ";

/* The same payload from a device that can read a message handshake. Pinned
 * the same way and for the same reason: core's encodePairingPayload must
 * produce this byte for byte, or the two sides disagree about what a pairing
 * code says. */
static const char VECTOR_PAYLOAD_MSG[] =
    "PGPAIR1:eyJ2IjoxLCJuYW1lIjoiTm9raWEgRTcyIMSNxIfFviIsInNlY3JldCI6Ik"
    "FBRUNBd1FGQmdjSUNRb0xEQTBPRHhBUkVoTVVGUllYR0JrYUd4d2RIaDgiLCJocyI6"
    "Im1zZyJ9";

/* The same again from a device that also announces the longest text it can
 * receive ("mt"), as every PortalGems since rotation does. Pinned in core's
 * pairing.test.ts. */
static const char VECTOR_PAYLOAD_MT[] =
    "PGPAIR1:eyJ2IjoxLCJuYW1lIjoiTm9raWEgRTcyIMSNxIfFviIsInNlY3JldCI6IkFB"
    "RUNBd1FGQmdjSUNRb0xEQTBPRHhBUkVoTVVGUllYR0JrYUd4d2RIaDgiLCJocyI6Im1z"
    "ZyIsIm10IjoyMDAwfQ";

/* "Nokia E72 " followed by c-caron, c-acute, z-caron in UTF-8. */
static const char VECTOR_NAME[] = "Nokia E72 \304\215\304\207\305\276";

int main(void)
{
    unsigned char secret[WH_PAIR_SECRET_LEN];
    char code[WH_PAIR_CODE_MAX];
    char buf[WH_PAIR_PAYLOAD_MAX];
    wh_pair_payload p, back;
    long n;

    vector_secret(secret);

    /* base64url */
    n = wh_base64url_encode(secret, WH_PAIR_SECRET_LEN, buf, sizeof(buf));
    check("secret encodes to the pinned base64url",
          n == 43 && strcmp(buf, "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8") == 0);
    {
        unsigned char out[40];
        check("and decodes back to 32 bytes",
              wh_base64url_decode(buf, (unsigned long)n, out, sizeof(out)) == 32 &&
              memcmp(out, secret, 32) == 0);
        check("padding is tolerated",
              wh_base64url_decode("AQID==", 6, out, sizeof(out)) == 3 &&
              out[0] == 1 && out[1] == 2 && out[2] == 3);
        check("a character outside the alphabet is refused",
              wh_base64url_decode("AB+C", 4, out, sizeof(out)) == -1);
        check("an impossible length is refused",
              wh_base64url_decode("ABCDE", 5, out, sizeof(out)) == -1);
    }

    /* Code derivation, pinned. */
    wh_pair_derive_code(secret, 5900000UL, code);
    check("bucket 5900000", strcmp(code, "78847104-4b2c920e11-127666f43e") == 0);
    wh_pair_derive_code(secret, 0UL, code);
    check("bucket 0", strcmp(code, "84198084-a64125dc4c-c6ce0273f7") == 0);
    wh_pair_derive_code(secret, 1UL, code);
    check("bucket 1", strcmp(code, "86751495-84d8487eb6-1858ba58a6") == 0);
    wh_pair_derive_code(secret, 42UL, code);
    check("bucket 42", strcmp(code, "93636662-ffcccbd531-9d38f615c1") == 0);
    wh_pair_derive_code(secret, 5866666UL, code);
    check("bucket 5866666", strcmp(code, "10150805-bcac0279fb-c1ae797f75") == 0);

    /* The later codes a bucket holds, pinned to core's "frozen vector for
     * the later attempts". Attempt 0 must be the code above, to the byte. */
    wh_pair_derive_attempt(secret, 5900000UL, 0, code);
    check("attempt 0 is the code every release derived",
          strcmp(code, "78847104-4b2c920e11-127666f43e") == 0);
    wh_pair_derive_attempt(secret, 0UL, 0, code);
    check("attempt 0, bucket 0", strcmp(code, "84198084-a64125dc4c-c6ce0273f7") == 0);
    wh_pair_derive_attempt(secret, 5900000UL, 1, code);
    check("attempt 1", strcmp(code, "40195543-473b0563ba-339609eb11") == 0);
    wh_pair_derive_attempt(secret, 5900000UL, 2, code);
    check("attempt 2", strcmp(code, "48285071-b26659425e-40472610d4") == 0);
    {
        char next[WH_PAIR_CODE_MAX];
        wh_pair_derive_attempt(secret, 42UL, 1, code);
        wh_pair_derive_code(secret, 43UL, next);
        check("a later attempt is not the next bucket under another name",
              strcmp(code, next) != 0);
    }

    /* Which attempt a send uses, as core's nextSendAttempt. */
    {
        wh_pair_send_marker mk;
        mk.pending = 0; mk.bucket = 5900000UL; mk.attempt = 0;
        check("nothing in flight: attempt 0",
              wh_pair_next_attempt(&mk, 5900000UL) == 0 &&
              wh_pair_next_attempt((const wh_pair_send_marker *)0, 5900000UL) == 0);
        mk.pending = 1;
        check("steps past a send that was never seen through",
              wh_pair_next_attempt(&mk, 5900000UL) == 1);
        mk.attempt = 1;
        check("and past the next", wh_pair_next_attempt(&mk, 5900000UL) == 2);
        mk.attempt = WH_PAIR_CODE_ATTEMPTS - 1;
        check("stops at the last attempt rather than inventing codes",
              wh_pair_next_attempt(&mk, 5900000UL) == WH_PAIR_CODE_ATTEMPTS - 1);
        mk.attempt = 1;
        check("a marker from an older bucket says nothing about this one",
              wh_pair_next_attempt(&mk, 5900001UL) == 0);
    }

    check("buckets are five minutes, as core's currentBucket",
          wh_pair_bucket(1760000000UL) == 5866666UL &&
          wh_pair_bucket(1760000299UL) == 5866667UL &&
          wh_pair_bucket(1760000100UL) == 5866667UL);

    /* Payload encoding, pinned - including a name that is not ASCII. */
    memcpy(p.secret, secret, WH_PAIR_SECRET_LEN);
    strcpy(p.name, VECTOR_NAME);
    p.wants_message = 0;
    p.max_text = 0;
    n = wh_pair_encode(&p, buf, sizeof(buf));
    check("payload encodes exactly as core does", n > 0 && strcmp(buf, VECTOR_PAYLOAD) == 0);

    /* The handshake capability: written only when asked for, so the bytes
     * above are what a device that does not know about it still produces. */
    p.wants_message = 1;
    n = wh_pair_encode(&p, buf, sizeof(buf));
    check("a payload asking for a message handshake matches core",
          n > 0 && strcmp(buf, VECTOR_PAYLOAD_MSG) == 0);

    memset(&back, 0, sizeof(back));
    check("  and decodes with the capability set",
          wh_pair_decode(VECTOR_PAYLOAD_MSG, strlen(VECTOR_PAYLOAD_MSG), &back) == 0 &&
          back.wants_message == 1 &&
          strcmp(back.name, VECTOR_NAME) == 0 &&
          memcmp(back.secret, secret, 32) == 0);

    memset(&back, 0, sizeof(back));
    check("a payload announcing a text ceiling decodes with it",
          wh_pair_decode(VECTOR_PAYLOAD_MT, strlen(VECTOR_PAYLOAD_MT), &back) == 0 &&
          back.wants_message == 1 && back.max_text == 2000 &&
          strcmp(back.name, VECTOR_NAME) == 0 &&
          memcmp(back.secret, secret, 32) == 0);

    p.max_text = 2000;
    n = wh_pair_encode(&p, buf, sizeof(buf));
    check("  and encodes exactly as core does",
          n > 0 && strcmp(buf, VECTOR_PAYLOAD_MT) == 0);
    p.max_text = 0;

    memset(&back, 0, sizeof(back));
    back.max_text = 99;
    check("a payload without either asks for a file and announces no ceiling",
          wh_pair_decode(VECTOR_PAYLOAD, strlen(VECTOR_PAYLOAD), &back) == 0 &&
          back.wants_message == 0 && back.max_text == 0);

    {
        /* As core's readMaxText: a positive whole number, or nothing. */
        static const char *const BAD[] = { "0", "-5", "1.5", "\"lots\"", "true", "null",
                                           "99999999999" };
        char json[160], text[WH_PAIR_PAYLOAD_MAX];
        int i, all = 1;
        for (i = 0; i < (int)(sizeof(BAD) / sizeof(BAD[0])); i++) {
            sprintf(json, "{\"v\":1,\"name\":\"x\",\"secret\":"
                          "\"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8\",\"mt\":%s}", BAD[i]);
            strcpy(text, "PGPAIR1:");
            wh_base64url_encode((const unsigned char *)json, strlen(json), text + 8,
                                sizeof(text) - 8);
            memset(&back, 0, sizeof(back));
            back.max_text = 99;
            if (wh_pair_decode(text, strlen(text), &back) != 0 || back.max_text != 0) all = 0;
        }
        sprintf(json, "{\"v\":1,\"name\":\"x\",\"secret\":"
                      "\"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8\",\"mt\":1000}");
        strcpy(text, "PGPAIR1:");
        wh_base64url_encode((const unsigned char *)json, strlen(json), text + 8,
                            sizeof(text) - 8);
        check("a ceiling that is not a positive whole number reads as none",
              all && wh_pair_decode(text, strlen(text), &back) == 0 && back.max_text == 1000);
    }

    {
        /* hs:"carrier-pigeon" - a form this build cannot send. */
        static const char FUTURE[] =
            "PGPAIR1:eyJ2IjoxLCJuYW1lIjoieCIsInNlY3JldCI6IkFBRUNBd1FGQmdjSUNRb0"
            "xEQTBPRHhBUkVoTVVGUllYR0JrYUd4d2RIaDgiLCJocyI6ImNhcnJpZXItcGlnZW9u"
            "In0";
        memset(&back, 0, sizeof(back));
        check("an unknown capability is not a reason to refuse a pairing",
              wh_pair_decode(FUTURE, strlen(FUTURE), &back) == 0 &&
              back.wants_message == 0 && strcmp(back.name, "x") == 0);
    }

    memset(&back, 0, sizeof(back));
    check("core's payload decodes",
          wh_pair_decode(VECTOR_PAYLOAD, strlen(VECTOR_PAYLOAD), &back) == 0);
    check("  to the same name, UTF-8 intact", strcmp(back.name, VECTOR_NAME) == 0);
    check("  and the same secret", memcmp(back.secret, secret, 32) == 0);

    {
        char padded[WH_PAIR_PAYLOAD_MAX + 8];
        sprintf(padded, "  %s\r\n", VECTOR_PAYLOAD);
        check("surrounding whitespace is tolerated",
              wh_pair_decode(padded, strlen(padded), &back) == 0);
    }

    /* What parsePairingPayload rejects, this rejects. */
    check("not a payload", wh_pair_decode("hello", 5, &back) == -1);
    check("wrong prefix", wh_pair_decode("PGPAIR2:abcd", 12, &back) == -1);
    check("a typed wormhole code is not a payload",
          wh_pair_decode("7-crossover-clockwork", 21, &back) == -1);
    {
        /* {"v":1,"name":"x","secret":"dG9vc2hvcnQ"} - a nine-byte secret. */
        static const char SHORT[] =
            "PGPAIR1:eyJ2IjoxLCJuYW1lIjoieCIsInNlY3JldCI6ImRHOXZjMmh2Y25RIn0";
        check("a short secret is refused", wh_pair_decode(SHORT, strlen(SHORT), &back) == -1);
    }
    {
        /* {"v":2,...} */
        static const char V2[] =
            "PGPAIR1:eyJ2IjoyLCJuYW1lIjoieCIsInNlY3JldCI6IkFBRUNBd1FGQmdjSUNRb0xEQTBPRHhBUkVoTVVGUllYR0JrYUd4d2RIaDgifQ";
        check("another version is refused", wh_pair_decode(V2, strlen(V2), &back) == -1);
    }

    /* A payload that went through the text-message path arrives as exactly
     * the string that was sent, so a round trip here is the whole contract. */
    strcpy(p.name, "E72 \"quoted\" \\ back");
    p.wants_message = 0;
    n = wh_pair_encode(&p, buf, sizeof(buf));
    check("names with quotes and backslashes round-trip",
          n > 0 && wh_pair_decode(buf, (unsigned long)n, &back) == 0 &&
          strcmp(back.name, p.name) == 0);

    /* Handshake: what the joining device sends back over the derived code. */
    n = wh_pair_handshake_encode("Nokia E72", 0, buf, sizeof(buf));
    check("handshake matches JSON.stringify({v:1,name})",
          n > 0 && strcmp(buf, "{\"v\":1,\"name\":\"Nokia E72\"}") == 0);
    n = wh_pair_handshake_encode("Nokia E72", 1000, buf, sizeof(buf));
    check("  and with a ceiling, as core's encodeHandshake orders it",
          n > 0 && strcmp(buf, "{\"v\":1,\"name\":\"Nokia E72\",\"mt\":1000}") == 0);
    {
        char name[WH_PAIR_NAME_MAX];
        static const char FROM_CORE[] = "{\"v\":1,\"name\":\"xollow\"}";
        check("core's handshake decodes",
              wh_pair_handshake_decode(FROM_CORE, strlen(FROM_CORE), name, sizeof(name),
                                       NULL) == 0 &&
              strcmp(name, "xollow") == 0);
        {
            unsigned long mt = 99;
            check("  and announces no ceiling",
                  wh_pair_handshake_decode(FROM_CORE, strlen(FROM_CORE), name, sizeof(name),
                                           &mt) == 0 && mt == 0);
            check("a handshake announcing a text ceiling decodes with it",
                  wh_pair_handshake_decode("{\"v\":1,\"name\":\"xollow\",\"mt\":2000}", 33,
                                           name, sizeof(name), &mt) == 0 &&
                  strcmp(name, "xollow") == 0 && mt == 2000);
            check("  and one that is not a number reads as none",
                  wh_pair_handshake_decode("{\"v\":1,\"name\":\"Odd\",\"mt\":\"lots\"}", 32,
                                           name, sizeof(name), &mt) == 0 &&
                  strcmp(name, "Odd") == 0 && mt == 0);
        }
        check("a handshake of another version is refused",
              wh_pair_handshake_decode("{\"v\":2,\"name\":\"x\"}", 19, name, sizeof(name),
                                       NULL) == -1);
    }

    /* Names: the same cases as core's sanitizeDeviceName tests, because a
     * name cleaned differently on each side reads differently in each list. */
    {
        char name[WH_PAIR_NAME_MAX];
        char want[WH_PAIR_NAME_MAX];
        int i;

        strcpy(name, "  Nokia E72  ");
        wh_pair_clean_name(name);
        check("name: surrounding blanks go", strcmp(name, "Nokia E72") == 0);
        strcpy(name, "Nokia\nE72");
        wh_pair_clean_name(name);
        check("name: a line break becomes a space", strcmp(name, "Nokia E72") == 0);
        strcpy(name, "Nokia\tE72\x7f");
        wh_pair_clean_name(name);
        check("name: a tab and DEL become spaces", strcmp(name, "Nokia E72") == 0);
        strcpy(name, "   ");
        wh_pair_clean_name(name);
        check("name: only blanks is empty", name[0] == '\0');

        memset(name, 'a', 100);
        name[100] = '\0';
        wh_pair_clean_name(name);
        check("name: capped in bytes", strlen(name) == WH_PAIR_NAME_KEEP);

        /* Two bytes each, so thirty survive. */
        for (i = 0; i < 50; i++) { name[2 * i] = (char)0xc5; name[2 * i + 1] = (char)0xbe; }
        name[100] = '\0';
        wh_pair_clean_name(name);
        check("name: a two-byte letter is never halved",
              strlen(name) == WH_PAIR_NAME_KEEP &&
              (unsigned char)name[WH_PAIR_NAME_KEEP - 2] == 0xc5);

        /* An emoji is four bytes: after 58 bytes of x it does not fit. */
        memset(name, 'x', WH_PAIR_NAME_KEEP - 2);
        strcpy(name + WH_PAIR_NAME_KEEP - 2, "\xf0\x9f\x99\x82");
        wh_pair_clean_name(name);
        memset(want, 'x', WH_PAIR_NAME_KEEP - 2);
        want[WH_PAIR_NAME_KEEP - 2] = '\0';
        check("name: a character that does not fit is left out whole",
              strcmp(name, want) == 0);
        memset(name, 'x', WH_PAIR_NAME_KEEP - 4);
        strcpy(name + WH_PAIR_NAME_KEEP - 4, "\xf0\x9f\x99\x82");
        wh_pair_clean_name(name);
        check("name: one that fits is kept",
              strlen(name) == WH_PAIR_NAME_KEEP &&
              strcmp(name + WH_PAIR_NAME_KEEP - 4, "\xf0\x9f\x99\x82") == 0);

        /* And on the way in: what the other device sent is cleaned. */
        {
            static const char HS[] = "{\"v\":1,\"name\":\"Pixel\\r\\n6a \"}";
            static const char BLANK[] = "{\"v\":1,\"name\":\"  \"}";
            check("name: a received handshake is cleaned",
                  wh_pair_handshake_decode(HS, strlen(HS), name, sizeof(name), NULL) == 0 &&
                  strcmp(name, "Pixel  6a") == 0);
            check("name: a blank one gets the stand-in",
                  wh_pair_handshake_decode(BLANK, strlen(BLANK), name, sizeof(name), NULL) == 0 &&
                  strcmp(name, WH_PAIR_UNNAMED) == 0);
        }
        strcpy(p.name, "Nokia\tE72");
        p.wants_message = 0;
        n = wh_pair_encode(&p, buf, sizeof(buf));
        check("name: a received invitation is cleaned",
              n > 0 && wh_pair_decode(buf, (unsigned long)n, &back) == 0 &&
              strcmp(back.name, "Nokia E72") == 0);
    }

    printf("\n%d checks, %d failures\n", checks, failures);
    return failures == 0 ? 0 : 1;
}
