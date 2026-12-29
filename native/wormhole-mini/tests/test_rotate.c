/* Rotation: the C side must follow packages/core/src/rotation.ts exactly, or
 * a phone and a laptop that both rotate drift onto different secrets and
 * never meet again.
 *
 * The cases are the named ones in core's rotation.test.ts, which are the
 * design's vectors for this implementation (docs/PAIRING-ROTATION-DESIGN.md,
 * section 16), and the exchange steps of pairedexchange.test.ts. The model
 * that verified the rules plays them in core; this checks that the C rules
 * are the same rules. The hex literals are pinned in core and in the engine
 * too, and were cross-checked against Python's hmac/hashlib. */
#include <stdio.h>
#include <string.h>

#include "../src/rotate.h"
#include "../src/kdf.h"

static int failures = 0;
static int checks = 0;

static void check(const char *what, int ok)
{
    checks++;
    if (!ok) failures++;
    printf("%s %s\n", ok ? "ok  " : "FAIL", what);
}

/* S(k): a stand-in secret, 32 bytes of k. Core's cases use 'S0', 'S1', ... */
static const unsigned char *S(int k)
{
    static unsigned char pool[16][WH_ROT_SECRET_LEN];
    memset(pool[k], 0xa0 + k, WH_ROT_SECRET_LEN);
    return pool[k];
}

static wh_rot_slots slots(int base, int candidate, int old)
{
    wh_rot_slots s;
    memset(&s, 0, sizeof(s));
    memcpy(s.base, S(base), WH_ROT_SECRET_LEN);
    if (candidate >= 0) {
        memcpy(s.candidate, S(candidate), WH_ROT_SECRET_LEN);
        s.has_candidate = 1;
    }
    if (old >= 0) {
        memcpy(s.old, S(old), WH_ROT_SECRET_LEN);
        s.has_old = 1;
    }
    return s;
}

/* The same secrets in the same slots: core's toEqual. */
static int is(const wh_rot_slots *s, int base, int candidate, int old)
{
    if (memcmp(s->base, S(base), WH_ROT_SECRET_LEN) != 0) return 0;
    if ((candidate >= 0) != (s->has_candidate != 0)) return 0;
    if (candidate >= 0 && memcmp(s->candidate, S(candidate), WH_ROT_SECRET_LEN) != 0) return 0;
    if ((old >= 0) != (s->has_old != 0)) return 0;
    if (old >= 0 && memcmp(s->old, S(old), WH_ROT_SECRET_LEN) != 0) return 0;
    return 1;
}

static int same(const wh_rot_slots *a, const wh_rot_slots *b)
{
    if (memcmp(a->base, b->base, WH_ROT_SECRET_LEN) != 0) return 0;
    if ((a->has_candidate != 0) != (b->has_candidate != 0)) return 0;
    if (a->has_candidate && memcmp(a->candidate, b->candidate, WH_ROT_SECRET_LEN) != 0) return 0;
    if ((a->has_old != 0) != (b->has_old != 0)) return 0;
    if (a->has_old && memcmp(a->old, b->old, WH_ROT_SECRET_LEN) != 0) return 0;
    return 1;
}

/* core's meets(): the receiver looks for the secret the sender sends on. */
static int meets(const wh_rot_slots *sender, const wh_rot_slots *receiver)
{
    return wh_rot_holds(receiver, sender->base);
}

/* core's handshake(): both devices store the handshake of a send from
 * `sender` on its base, the sender finding the receiver's secret from the
 * receiver's (real) fingerprint. */
static void handshake(wh_rot_slots *sender, wh_rot_slots *receiver, int next)
{
    unsigned char met[WH_ROT_SECRET_LEN], peer[WH_ROT_SECRET_LEN];
    char fp[WH_ROT_FP_LEN + 1];
    int found;

    memcpy(met, sender->base, WH_ROT_SECRET_LEN);
    wh_rot_fingerprint(receiver->base, fp);
    found = wh_rot_secret_for_fingerprint(sender, fp, peer) == 0;
    if (!found || wh_rot_after_handshake_send(sender, met, S(next), peer) != 0) {
        check("handshake helper: the sender stores", 0);
    }
    if (wh_rot_after_handshake_receive(receiver, met, S(next)) != 0) {
        check("handshake helper: the receiver stores", 0);
    }
}

static void hex_of(const unsigned char *in, unsigned long n, char *out)
{
    wh_hex(in, n, out);
}

/* Two devices, a fake connection between them: what the engine's handshake
 * would hand each side, made from their slots and a rotation value. */
static void meeting_from(const wh_rot_slots *peer, int peer_rotates, int value,
                         wh_rot_meeting *out)
{
    memset(out, 0, sizeof(*out));
    out->peer_has_hello = peer_rotates;
    if (peer_rotates) wh_rot_transfer_hello(peer, &out->peer);
    memset(out->value, 0x30 + value, WH_ROT_SECRET_LEN);
}

int main(void)
{
    char hex[2 * WH_ROT_SECRET_LEN + 1];
    unsigned char vec[WH_ROT_SECRET_LEN], value[WH_ROT_SECRET_LEN], out[WH_ROT_SECRET_LEN];
    char fp[WH_ROT_FP_LEN + 1];
    int i;

    for (i = 0; i < WH_ROT_SECRET_LEN; i++) vec[i] = (unsigned char)i;

    /* --- the vectors ---------------------------------------------------- */

    wh_rot_fingerprint(vec, fp);
    check("baseFingerprint matches the frozen v1 vector", strcmp(fp, "b0e7b947de041978") == 0);

    wh_rot_value(vec, out);
    hex_of(out, WH_ROT_SECRET_LEN, hex);
    check("the rotation value matches the engine's frozen v1 vector",
          strcmp(hex, "2362ec6a7f208ca9cecd46b7a9060c52e8155953df05436a92cde7541a4fd141") == 0);

    for (i = 0; i < WH_ROT_SECRET_LEN; i++) value[i] = (unsigned char)(255 - i);
    wh_rot_next_secret(vec, value, out);
    hex_of(out, WH_ROT_SECRET_LEN, hex);
    check("nextSecret matches core's frozen v1 vector",
          strcmp(hex, "69c6eae88bd8ae00fbb47bb78ad6219a371beb8c3a88f5bb1dc1692ba0bba665") == 0);

    /* --- a transfer that completes -------------------------------------- */
    {
        wh_rot_slots a = slots(0, -1, -1), b = slots(0, -1, -1);
        handshake(&a, &b, 1);
        check("a transfer: both store base S0, candidate S1",
              is(&a, 0, 1, -1) && is(&b, 0, 1, -1));
        check("  and complete onto S1, keeping S0",
              wh_rot_after_completion(&a, S(0), S(1)) == 1 &&
              wh_rot_after_completion(&b, S(0), S(1)) == 1 &&
              is(&a, 1, -1, 0) && is(&b, 1, -1, 0));
    }

    /* --- an acknowledgement that is lost --------------------------------- */
    {
        wh_rot_slots a = slots(0, -1, -1), b = slots(0, -1, -1);
        handshake(&a, &b, 1);
        wh_rot_after_completion(&b, S(0), S(1));

        check("a lost acknowledgement leaves each device able to reach the other",
              is(&a, 0, 1, -1) && is(&b, 1, -1, 0) && meets(&a, &b) && meets(&b, &a));

        {
            /* The case the draft rules failed: the sender sends again, stores
             * the handshake, and the receiver crashes before storing its own. */
            wh_rot_slots a2 = a, b2 = b;
            handshake(&a2, &b2, 2);
            check("  and survives the next send failing on the receiving side",
                  is(&a2, 0, 2, 1) && meets(&b, &a2) && meets(&a2, &b));
        }
        {
            wh_rot_slots a2 = a, b2 = b, b3 = b, a3 = a;
            handshake(&a2, &b2, 2);
            wh_rot_after_completion(&a2, S(0), S(2));
            wh_rot_after_completion(&b2, S(0), S(2));
            handshake(&b3, &a3, 3);
            wh_rot_after_completion(&b3, S(1), S(3));
            wh_rot_after_completion(&a3, S(1), S(3));
            check("  and is caught up by the next transfer, in either direction",
                  same(&a2, &b2) && same(&b3, &a3));
        }
    }

    /* --- a transfer that stops after the handshake ----------------------- */
    {
        wh_rot_slots a = slots(0, -1, -1), b = slots(0, -1, -1);
        unsigned char look[3][WH_ROT_SECRET_LEN];
        handshake(&a, &b, 1);
        check("a stopped transfer changes nothing either device sends on",
              memcmp(a.base, S(0), 32) == 0 && memcmp(b.base, S(0), 32) == 0 &&
              wh_rot_look_secrets(&a, look) == 2 &&
              memcmp(look[0], S(0), 32) == 0 && memcmp(look[1], S(1), 32) == 0);
        handshake(&a, &b, 2);
        check("  and is replaced by the next handshake", is(&a, 0, 2, -1) && is(&b, 0, 2, -1));
    }

    /* --- the completion guard ------------------------------------------ */
    {
        wh_rot_slots a = slots(0, -1, -1), b = slots(0, -1, -1), moved = slots(1, -1, 0);
        handshake(&a, &b, 1);
        check("a completion whose handshake is no longer the stored one is ignored",
              wh_rot_after_completion(&a, S(0), S(9)) == 0 && is(&a, 0, 1, -1) &&
              wh_rot_after_completion(&moved, S(0), S(1)) == 0 && is(&moved, 1, -1, 0));
    }

    /* --- a restored app folder ------------------------------------------- */
    {
        wh_rot_slots a = slots(0, -1, -1), b = slots(0, -1, -1), restored = slots(0, -1, -1);
        handshake(&a, &b, 1);
        wh_rot_after_completion(&b, S(0), S(1));
        wh_rot_after_completion(&a, S(0), S(1));
        wh_rot_fingerprint(b.base, fp);
        check("a restored folder is out of step after one transfer it did not see",
              same(&a, &b) && meets(&restored, &b) && !meets(&b, &restored) &&
              wh_rot_secret_for_fingerprint(&restored, fp, out) == -1);
    }

    /* --- the rules refuse what the apps must never do -------------------- */
    {
        wh_rot_slots f = slots(0, -1, -1);
        check("a receiver storing a meeting on a secret it does not hold is refused",
              wh_rot_after_handshake_receive(&f, S(7), S(1)) == -1 && is(&f, 0, -1, -1));
        check("a sender storing a meeting off its base is refused",
              wh_rot_after_handshake_send(&f, S(7), S(1), S(0)) == -1 && is(&f, 0, -1, -1));
    }

    /* --- lookSecrets and secretForFingerprint ---------------------------- */
    {
        wh_rot_slots all = slots(1, 2, 3), twice = slots(1, -1, 1), other;
        unsigned char look[3][WH_ROT_SECRET_LEN];
        int n = wh_rot_look_secrets(&all, look);
        check("lookSecrets tries base, then candidate, then old",
              n == 3 && memcmp(look[0], S(1), 32) == 0 && memcmp(look[1], S(2), 32) == 0 &&
              memcmp(look[2], S(3), 32) == 0);
        check("  each once", wh_rot_look_secrets(&twice, look) == 1);

        memset(&other, 0, sizeof(other));
        for (i = 0; i < 32; i++) other.base[i] = (unsigned char)(255 - i);
        memcpy(other.old, vec, 32);
        other.has_old = 1;
        wh_rot_fingerprint(vec, fp);
        check("a fingerprint finds the secret it names among a pairing's secrets",
              wh_rot_secret_for_fingerprint(&other, fp, out) == 0 && memcmp(out, vec, 32) == 0);
        other.has_old = 0;
        check("  and nothing when none matches",
              wh_rot_secret_for_fingerprint(&other, fp, out) == -1);
        check("a sender's fingerprint must name the secret met on",
              wh_rot_sender_matches(vec, fp) && !wh_rot_sender_matches(other.base, fp));
    }

    /* --- whole exchanges (pairedexchange.ts) ---------------------------- */
    {
        wh_rot_slots a = slots(0, -1, -1), b = slots(0, -1, -1);
        wh_rot_meeting at_a, at_b;
        wh_rot_exchange xa, xb;
        unsigned char expect[WH_ROT_SECRET_LEN];
        int ra, rb;

        /* A sends to B on A's base; each side's meeting is what the other said. */
        meeting_from(&b, 1, 1, &at_a);
        meeting_from(&a, 1, 1, &at_b);
        ra = wh_rot_begin_send(&a, &at_a, &xa);
        rb = wh_rot_begin_receive(&b, S(0), &at_b, &xb);
        wh_rot_next_secret(S(0), at_a.value, expect);
        check("an exchange: both sides rotate onto the same next secret",
              ra == WH_ROT_OK && rb == WH_ROT_OK && xa.rotates && xb.rotates &&
              memcmp(xa.next, expect, 32) == 0 && memcmp(xb.next, expect, 32) == 0 &&
              a.has_candidate && b.has_candidate &&
              memcmp(a.candidate, expect, 32) == 0 && memcmp(b.candidate, expect, 32) == 0);
        check("  and finish in step",
              wh_rot_finish(&a, &xa) == 1 && wh_rot_finish(&b, &xb) == 1 && same(&a, &b) &&
              memcmp(a.base, expect, 32) == 0 && a.has_old && memcmp(a.old, S(0), 32) == 0);

        /* Back the other way, B to A, on the new secret. */
        meeting_from(&a, 1, 2, &at_b);
        meeting_from(&b, 1, 2, &at_a);
        rb = wh_rot_begin_send(&b, &at_b, &xb);
        ra = wh_rot_begin_receive(&a, a.base, &at_a, &xa);
        check("  and the next one, the other way, too",
              ra == WH_ROT_OK && rb == WH_ROT_OK && wh_rot_finish(&b, &xb) == 1 &&
              wh_rot_finish(&a, &xa) == 1 && same(&a, &b));
    }
    {
        wh_rot_slots a = slots(0, -1, -1), before;
        wh_rot_meeting m;
        wh_rot_exchange x;
        meeting_from(&a, 0, 1, &m);
        before = a;
        check("a peer without rotation: nothing to store, nothing rotates",
              wh_rot_begin_send(&a, &m, &x) == WH_ROT_OK && !x.rotates && same(&a, &before) &&
              wh_rot_begin_receive(&a, S(0), &m, &x) == WH_ROT_OK && !x.rotates &&
              same(&a, &before) && wh_rot_finish(&a, &x) == 0);
    }
    {
        /* The peer asks for nothing but knows rotation: transfers always ask,
         * so it still rotates. */
        wh_rot_slots a = slots(0, -1, -1), b = slots(0, -1, -1);
        wh_rot_meeting m;
        wh_rot_exchange x;
        meeting_from(&b, 1, 1, &m);
        m.peer.wants = 0;
        check("a peer that knows rotation but does not ask still rotates a transfer",
              wh_rot_begin_send(&a, &m, &x) == WH_ROT_OK && x.rotates);
    }
    {
        /* The receiver says it sends on a secret the sender never held. */
        wh_rot_slots a = slots(0, -1, -1), stranger = slots(5, -1, -1), before;
        wh_rot_meeting m;
        wh_rot_exchange x;
        meeting_from(&stranger, 1, 1, &m);
        before = a;
        check("a receiver on a secret this device does not hold is out of step",
              wh_rot_begin_send(&a, &m, &x) == WH_ROT_OUT_OF_STEP && !x.rotates &&
              same(&a, &before));
    }
    {
        /* The sender says it sends on something other than the code's secret. */
        wh_rot_slots b = slots(0, 1, -1), sender = slots(1, -1, -1), before;
        wh_rot_meeting m;
        wh_rot_exchange x;
        meeting_from(&sender, 1, 1, &m);
        before = b;
        check("a sender whose fingerprint does not name the secret met on is refused",
              wh_rot_begin_receive(&b, S(0), &m, &x) == WH_ROT_WRONG_FP && !x.rotates &&
              same(&b, &before));
    }

    /* --- pairing (pairingSecret) ---------------------------------------- */
    {
        wh_rot_meeting m;
        wh_rot_slots initial = slots(0, -1, -1), other = slots(5, -1, -1);
        unsigned char expect[WH_ROT_SECRET_LEN];

        meeting_from(&initial, 1, 1, &m);
        wh_rot_next_secret(S(0), m.value, expect);
        check("a pairing where both rotate is stored on the next secret",
              wh_rot_pairing_secret(S(0), &m, out) == WH_ROT_OK && memcmp(out, expect, 32) == 0);

        meeting_from(&initial, 0, 1, &m);
        check("  and on the pairing secret itself with a peer that does not rotate",
              wh_rot_pairing_secret(S(0), &m, out) == WH_ROT_OK && memcmp(out, S(0), 32) == 0);

        meeting_from(&other, 1, 1, &m);
        check("  and not at all when the peer names another secret",
              wh_rot_pairing_secret(S(0), &m, out) == WH_ROT_WRONG_FP);
    }

    printf("\n%d checks, %d failures\n", checks, failures);
    return failures == 0 ? 0 : 1;
}
