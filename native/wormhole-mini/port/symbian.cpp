/* Platform layer for Symbian OS 9.x / S60 3rd Edition.
 *
 * Implements native/wormhole-mini/src/net.h with RSocket. Everything above
 * this file is portable C and is already tested on the host and on 32-bit
 * ARM; this is the only part that is Symbian-specific.
 *
 * Synchronous style: each operation is issued and then waited on (see
 * WaitUntilDone). That matches the blocking interface the protocol code
 * expects.
 * A GUI build must not call these from the UI thread - it would freeze the
 * display - so the application runs them in a worker thread (see
 * packages/app-symbian).
 *
 * UNVERIFIED until the SDK build runs. */

#include <e32base.h>
#include <e32hal.h>       /* UserHal::TickPeriod */
#include <es_sock.h>
#include <in_sock.h>
#include <random.h>       /* TRandom, from the platform crypto module */
#include <commdbconnpref.h>

extern "C" {
#include "../src/net.h"
}

/* No allocation after startup: connections come from a fixed pool. Two is
 * enough for the whole protocol - one mailbox, one transit. */
#define WH_MAX_CONN 4

struct wh_conn {
    RSocket socket;
    TBool used;
};

static RSocketServ gSocketServ;
static RConnection gConnection;
static TBool gNetStarted = EFalse;
/* Whether gConnection is usable. When it is not we still try: sockets can
 * be opened straight on the socket server, which uses the system's implicit
 * connection. A phone with no SIM can easily have no usable default
 * connection while Wi-Fi works perfectly for anything that asks. */
static TBool gHaveConnection = EFalse;
static wh_conn gConns[WH_MAX_CONN];

/* The access point to start again on, 0 to ask. */
static TUint32 gAgainIap = 0;

static TInt gLastStage = WH_NET_STAGE_NONE;
static TInt gLastError = KErrNone;

/* Cancellation. gCancelReq is owned by the worker thread; the UI thread
 * completes it through RThread::RequestComplete, which is what makes a
 * blocked read return. The flag is separate so the reason survives after
 * RequestComplete has nulled the pointer. */
static TRequestStatus gCancelReq;
static TRequestStatus* gCancelPtr = NULL;
static volatile TInt gCancelled = 0;

extern "C" void wh_net_cancel_arm(void)
{
    gCancelReq = KRequestPending;
    gCancelPtr = &gCancelReq;
    gCancelled = 0;
}

extern "C" int wh_net_cancelled(void)
{
    return gCancelled;
}

/* Called from the UI thread with the worker's handle. Raising the flag and
 * completing the request are both needed: the flag is what the protocol code
 * sees, the completion is what wakes it up to look. */
void WhminiCancelWorker(RThread& aWorker)
{
    gCancelled = 1;
    if (gCancelPtr) aWorker.RequestComplete(gCancelPtr, KErrCancel);
}

/* Waking a wait early, for a chat: the user has typed something, or left.
 * gWakePtr is non-null while gWakeReq waits to be completed. The lock is
 * between the UI thread, which completes it, and the worker, which sets it
 * up again. */
static TRequestStatus gWakeReq;
static TRequestStatus* gWakePtr = NULL;
static RMutex gWakeLock;
static TBool gHaveWakeLock = EFalse;

/* From the UI thread, before the first worker starts. */
TInt WhminiWakeInit()
{
    if (gHaveWakeLock) return KErrNone;
    TInt err = gWakeLock.CreateLocal();
    gHaveWakeLock = (err == KErrNone);
    return err;
}

/* From the worker: from here on it can be woken, and has not been. Its own
 * thread has to do this, because that is who the request belongs to. */
void WhminiWakeArm()
{
    if (!gHaveWakeLock) return;
    gWakeLock.Wait();
    gWakeReq = KRequestPending;
    gWakePtr = &gWakeReq;
    gWakeLock.Signal();
}

/* From the worker, before it ends: nobody may complete it any more. */
void WhminiWakeDisarm()
{
    if (!gHaveWakeLock) return;
    gWakeLock.Wait();
    gWakePtr = NULL;
    gWakeLock.Signal();
}

/* From the UI thread. A second call before the worker has looked does
 * nothing more, which is right: it has not looked yet. */
void WhminiWakeWorker(RThread& aWorker)
{
    if (!gHaveWakeLock) return;
    gWakeLock.Wait();
    if (gWakePtr) aWorker.RequestComplete(gWakePtr, KErrNone);
    gWakePtr = NULL;
    gWakeLock.Signal();
}

static void Fail(TInt aStage, TInt aErr)
{
    gLastStage = aStage;
    gLastError = aErr;
}

extern "C" int wh_net_have_connection(void)
{
    return gHaveConnection ? 1 : 0;
}

extern "C" int wh_net_last_stage(void)
{
    return gLastStage;
}

extern "C" long wh_net_last_error(void)
{
    return (long)gLastError;
}

/* Brings up the socket server and an outbound connection. On S60 this is
 * what triggers the access point prompt, so it happens once and is then
 * shared by the mailbox and transit sockets. */
static TInt StartNetwork()
{
    if (gNetStarted) return KErrNone;

    TInt err = gSocketServ.Connect();
    if (err != KErrNone) {
        Fail(WH_NET_STAGE_SOCKETSERV, err);
        return err;
    }

    /* Three attempts, weakest assumption last. Failing to start a named
     * connection is not a reason to give up on networking: what matters is
     * that a socket can be opened, and the implicit connection can do that
     * on its own. */
    err = gConnection.Open(gSocketServ);
    if (err == KErrNone) {
        /* 1. Ask the user which access point to use - unless this is a
         * chat starting its connection again (wh_net_restart), where the
         * answer is known and a question every half minute is not wanted. */
        TCommDbConnPref pref;
        if (gAgainIap != 0) {
            pref.SetIapId(gAgainIap);
            pref.SetDialogPreference(ECommDbDialogPrefDoNotPrompt);
        } else {
            pref.SetDialogPreference(ECommDbDialogPrefPrompt);
        }
        err = gConnection.Start(pref);

        /* Not back yet. Nothing below is worth trying then: it could ask
         * the user after all, or carry a chat that was begun on Wi-Fi over
         * a mobile connection that costs money. The next attempt is as good
         * as this one. */
        if (err != KErrNone && gAgainIap != 0) {
            Fail(WH_NET_STAGE_CONNSTART, err);
            gConnection.Close();
            gSocketServ.Close();
            return err;
        }

        /* 2. Whatever the phone considers the default. */
        if (err != KErrNone) err = gConnection.Start();

        if (err == KErrNone) {
            gHaveConnection = ETrue;
        } else {
            /* Remember why, in case everything below fails too, then carry
             * on without it. */
            Fail(WH_NET_STAGE_CONNSTART, err);
            gConnection.Close();
        }
    } else {
        Fail(WH_NET_STAGE_CONNOPEN, err);
    }

    /* 3. No usable RConnection - sockets go on the implicit connection. */
    gNetStarted = ETrue;
    return KErrNone;
}

/* Ten seconds is generous for a name lookup and short enough that a broken
 * resolver becomes an error message rather than a hang. */
#define WH_RESOLVE_TIMEOUT_US 10000000

/* How a bounded wait ended. */
#define WH_WAIT_DONE      0
#define WH_WAIT_TIMEOUT   1
#define WH_WAIT_CANCELLED 2

/* Wait until a request is done - at once, if it is already.
 *
 * Every wait in this file looks at the status first and only then waits, and
 * that matters. User::WaitForRequest and User::WaitForNRequest always wait
 * for one signal of the thread's request semaphore before they look, so
 * calling one for a request whose signal an earlier wait has used up blocks
 * until some other request happens to complete. That is what WaitBounded did
 * to its own timer: once the deadline had passed, the thread went on waiting
 * for the very operation it was meant to give up on, and no timeout in this
 * file ever took effect.
 *
 * Looking first can leave a signal over, if the request completed before
 * anyone waited. That is harmless: a loop like this one goes round once more,
 * and the system's own waits count such signals and put them back. */
static void WaitUntilDone(TRequestStatus& aStatus)
{
    while (aStatus == KRequestPending) User::WaitForAnyRequest();
}

/* Wait for one asynchronous request, with a deadline and always with the
 * cancel signal.
 *
 * Every wait in this file goes through here, and that is the point. The
 * previous code created a timer per wait and, if the timer could not be
 * created, fell back to an unbounded wait with no cancel - which is
 * precisely how a transfer sits at 0% forever with a Cancel menu item that
 * does nothing. There is no path here that can wait on the operation
 * alone.
 *
 * The caller still owns cancelling the operation itself, because only it
 * knows whether that means CancelRecv, CancelConnect or Cancel. */
static TInt WaitBounded(TRequestStatus& aStatus, TInt aTimeoutUs)
{
    TRequestStatus timerStatus;
    RTimer timer;
    TBool timed = (aTimeoutUs > 0 && timer.CreateLocal() == KErrNone);

    if (timed) timer.After(timerStatus, aTimeoutUs);

    /* The flag as well as the request: the request is completed once, and
     * may have been before this wait began. */
    while (aStatus == KRequestPending && !gCancelled &&
           !(timed && timerStatus != KRequestPending)) {
        User::WaitForAnyRequest();
    }

    if (timed) {
        timer.Cancel();
        WaitUntilDone(timerStatus);
        timer.Close();
    }

    if (aStatus != KRequestPending) return WH_WAIT_DONE;
    return gCancelled ? WH_WAIT_CANCELLED : WH_WAIT_TIMEOUT;
}

/* Parse "a.b.c.d" ourselves.
 *
 * TInetAddr::Input is supposed to do this, but on the device it did not: a
 * literal 192.168.1.79 fell through to the resolver, which then tried to
 * look it up as a host name and returned KErrDndNameNotFound (-5120). Doing
 * the parse here removes both the guesswork and a dependency on a resolver
 * we have no need of for a numeric address. */
static TBool ParseDottedQuad(const TDesC& aText, TUint32& aOut)
{
    TUint32 addr = 0;
    TInt i = 0;
    TInt part;

    for (part = 0; part < 4; part++) {
        TInt value = 0;
        TInt digits = 0;
        while (i < aText.Length() && aText[i] >= '0' && aText[i] <= '9') {
            value = value * 10 + (aText[i] - '0');
            if (value > 255) return EFalse;
            digits++;
            i++;
        }
        if (digits == 0 || digits > 3) return EFalse;
        addr = (addr << 8) | (TUint32)value;
        if (part < 3) {
            if (i >= aText.Length() || aText[i] != '.') return EFalse;
            i++;
        }
    }
    if (i != aText.Length()) return EFalse;

    aOut = addr;
    return ETrue;
}

/* Accepts a dotted-quad directly and falls back to DNS. Taking the literal
 * path first matters: it keeps a numeric server address working even where
 * name resolution is unavailable - which, with no access point started, is
 * exactly the situation. */
static TInt ResolveHost(const TDesC& aHost, TInetAddr& aAddr)
{
    TUint32 literal;
    if (ParseDottedQuad(aHost, literal)) {
        aAddr.SetAddress(literal);
        return KErrNone;
    }

    /* Still worth a try for IPv6 literals and anything else it handles. */
    if (aAddr.Input(aHost) == KErrNone) return KErrNone;

    RHostResolver resolver;
    TInt err = gHaveConnection
                   ? resolver.Open(gSocketServ, KAfInet, KProtocolInetUdp, gConnection)
                   : resolver.Open(gSocketServ, KAfInet, KProtocolInetUdp);
    if (err != KErrNone) {
        Fail(WH_NET_STAGE_RESOLVE, err);
        return err;
    }

    /* Bounded, like every other wait here. An unbounded name lookup is how
     * a transfer sits at 0% forever: the resolver never answers, nothing
     * times out, and there is nothing on screen to say why. */
    {
        TNameEntry entry;
        TRequestStatus status;
        TInt outcome;

        resolver.GetByName(aHost, entry, status);
        outcome = WaitBounded(status, WH_RESOLVE_TIMEOUT_US);

        if (outcome != WH_WAIT_DONE) {
            resolver.Cancel();
            WaitUntilDone(status);
            resolver.Close();
            Fail(WH_NET_STAGE_RESOLVE,
                 outcome == WH_WAIT_CANCELLED ? KErrCancel : KErrTimedOut);
            return KErrTimedOut;
        }
        resolver.Close();

        if (status.Int() != KErrNone) {
            Fail(WH_NET_STAGE_RESOLVE, status.Int());
            return status.Int();
        }

        aAddr = TInetAddr(entry().iAddr);
        return KErrNone;
    }
}

extern "C" int wh_net_connect_timeout(wh_conn **out, const char *host,
                                      unsigned int port,
                                      unsigned long timeout_ms)
{
    TInt slot = -1;
    for (TInt i = 0; i < WH_MAX_CONN; i++) {
        if (!gConns[i].used) { slot = i; break; }
    }
    if (slot < 0) {
        Fail(WH_NET_STAGE_NOSLOT, KErrNone);
        return -1;
    }

    gLastStage = WH_NET_STAGE_NONE;
    gLastError = KErrNone;

    if (StartNetwork() != KErrNone) return -1;

    /* The protocol layer deals in 8-bit C strings; Symbian wants a
     * descriptor. Host names here are ASCII. */
    TBuf<256> hostBuf;
    TPtrC8 hostPtr((const TUint8 *)host);
    if (hostPtr.Length() >= hostBuf.MaxLength()) return -1;
    hostBuf.Copy(hostPtr);

    TInetAddr addr;
    if (ResolveHost(hostBuf, addr) != KErrNone) return -1;
    addr.SetPort((TUint)port);

    RSocket &sock = gConns[slot].socket;
    TInt err = gHaveConnection
                   ? sock.Open(gSocketServ, KAfInet, KSockStream, KProtocolInetTcp,
                               gConnection)
                   : sock.Open(gSocketServ, KAfInet, KSockStream, KProtocolInetTcp);
    if (err != KErrNone) {
        Fail(WH_NET_STAGE_SOCKOPEN, err);
        return -1;
    }

    {
        TRequestStatus status;
        TInt outcome;

        sock.Connect(addr, status);
        outcome = WaitBounded(status, (TInt)(timeout_ms * 1000));

        if (outcome != WH_WAIT_DONE) {
            sock.CancelConnect();
            WaitUntilDone(status);
            Fail(WH_NET_STAGE_CONNECT,
                 outcome == WH_WAIT_CANCELLED ? KErrCancel : KErrTimedOut);
            sock.Close();
            return -1;
        }

        if (status.Int() != KErrNone) {
            Fail(WH_NET_STAGE_CONNECT, status.Int());
            sock.Close();
            return -1;
        }
    }

    /* Connected. Clear anything StartNetwork recorded on its way through the
     * fallback chain, so a later failure is not blamed on a step that was
     * survivable and survived. */
    gLastStage = WH_NET_STAGE_NONE;
    gLastError = KErrNone;

    gConns[slot].used = ETrue;
    *out = &gConns[slot];
    return 0;
}

extern "C" int wh_net_connect(wh_conn **out, const char *host, unsigned int port)
{
    return wh_net_connect_timeout(out, host, port, 30000);
}

/* Long, because one of these reads is legitimately spent waiting for a
 * person to type a code on the other side of the world. Its job is not to be
 * responsive; it is to make sure a stall eventually becomes a reportable
 * failure instead of an application that hangs until the phone is
 * rebooted - which is exactly what happened before this existed. */
#define WH_READ_TIMEOUT_US 180000000   /* three minutes */
static TInt gReadTimeoutUs = WH_READ_TIMEOUT_US;

extern "C" int wh_net_write(wh_conn *c, const unsigned char *buf, unsigned long len)
{
    /* RSocket::Write completes only when everything has been sent, so there
     * is no partial-write loop to run here - but a peer that stops reading
     * can stall it indefinitely, so it is bounded like everything else. */
    TPtrC8 data(buf, (TInt)len);
    TRequestStatus status;
    TInt outcome;

    if (gCancelled) return -1;

    c->socket.Write(data, status);
    outcome = WaitBounded(status, gReadTimeoutUs);

    if (outcome != WH_WAIT_DONE) {
        c->socket.CancelWrite();
        WaitUntilDone(status);
        if (outcome == WH_WAIT_TIMEOUT) Fail(WH_NET_STAGE_CONNECT, KErrTimedOut);
        return -1;
    }
    return status.Int() == KErrNone ? 0 : -1;
}

extern "C" long wh_net_read(wh_conn *c, unsigned char *buf, unsigned long cap)
{
    /* RecvOneOrMore, not Read: Read waits for the buffer to fill, which
     * would deadlock a protocol that reads until it has one message. */
    TPtr8 data(buf, 0, (TInt)cap);
    TSockXfrLength received;
    TRequestStatus status;
    TInt outcome;

    if (gCancelled) return -1;

    /* Given up only on cancel or on the read timeout - normally three
     * minutes, shorter while a paired receiver is probing a candidate code
     * (see wh_net_set_read_timeout). */
    c->socket.RecvOneOrMore(data, 0, status, received);
    outcome = WaitBounded(status, gReadTimeoutUs);

    if (outcome != WH_WAIT_DONE) {
        c->socket.CancelRecv();
        WaitUntilDone(status);
        if (outcome == WH_WAIT_TIMEOUT) Fail(WH_NET_STAGE_CONNECT, KErrTimedOut);
        return -1;
    }

    if (status.Int() == KErrEof) return 0;      /* clean close */
    if (status.Int() != KErrNone) return -1;
    return (long)received();
}

extern "C" int wh_net_wait(wh_net_pending *p, int n, unsigned long ms)
{
    TRequestStatus status[WH_NET_WAIT_MAX];
    TSockXfrLength received[WH_NET_WAIT_MAX];
    TPtr8 first(NULL, 0);
    TPtr8 second(NULL, 0);
    TPtr8* data[WH_NET_WAIT_MAX];
    TRequestStatus timerStatus;
    RTimer timer;
    TBool timed = EFalse;
    TInt i;

    data[0] = &first;
    data[1] = &second;
    for (i = 0; i < n; i++) p[i].got = 0;
    if (gCancelled) return -1;

    for (i = 0; i < n; i++) {
        data[i]->Set(p[i].buf, 0, (TInt)p[i].cap);
        p[i].conn->socket.RecvOneOrMore(*data[i], 0, status[i], received[i]);
    }
    if (ms > 0) {
        /* Without a timer the wait would have no end, so then it is only a
         * look, and a short sleep to keep the caller from spinning. */
        timed = (timer.CreateLocal() == KErrNone);
        if (timed) timer.After(timerStatus, (TInt)(ms * 1000));
        else User::After(250000);

        while (timed && timerStatus == KRequestPending && !gCancelled &&
               !(gHaveWakeLock && gWakeReq != KRequestPending)) {
            for (i = 0; i < n; i++) {
                if (status[i] != KRequestPending) break;
            }
            if (i < n) break;
            User::WaitForAnyRequest();
        }
    }

    for (i = 0; i < n; i++) {
        if (status[i] == KRequestPending) {
            p[i].conn->socket.CancelRecv();
            WaitUntilDone(status[i]);
        }
        /* Looked at after cancelling, not before: bytes that arrived just
         * then complete the read all the same, and would be lost. */
        TInt err = status[i].Int();
        if (err == KErrNone) p[i].got = (long)received[i]();
        else if (err != KErrCancel) p[i].got = -1;
    }
    if (timed) {
        timer.Cancel();
        WaitUntilDone(timerStatus);
    }
    if (ms > 0) timer.Close();
    if (gHaveWakeLock && gWakeReq != KRequestPending) WhminiWakeArm();
    return gCancelled ? -1 : 0;
}

/* From the system tick, which every S60 version has. Only the worker thread
 * calls this, so the running total needs no lock; it adds up differences,
 * since ticks times microseconds would not fit 32 bits for long. */
extern "C" unsigned int wh_net_ms(void)
{
    static TInt period = 0;          /* microseconds a tick */
    static TUint last = 0;
    static TUint total = 0;
    static TUint rest = 0;           /* microseconds not in `total` yet */
    TUint now = User::TickCount();

    if (period == 0) {
        TTimeIntervalMicroSeconds32 p(0);
        period = (UserHal::TickPeriod(p) == KErrNone && p.Int() > 0) ? p.Int() : 15625;
        last = now;
    }
    /* A minute at a time, so that this cannot overflow either. */
    TUint most = (TUint)(60000000 / period);
    while (last != now) {
        TUint step = now - last;
        if (step > most) step = most;
        rest += step * (TUint)period;
        total += rest / 1000;
        rest %= 1000;
        last += step;
    }
    return total;
}

extern "C" void wh_net_close(wh_conn *c)
{
    if (c && c->used) {
        c->socket.Close();
        c->used = EFalse;
    }
}

static void CloseNetwork()
{
    /* The socket server session and the RConnection are opened once and
     * shared, so nothing else closes them. Leaving them open would survive
     * until process exit, but it also trips __UHEAP_MARKEND in a debug
     * build and holds the access point up longer than necessary. */
    for (TInt i = 0; i < WH_MAX_CONN; i++) {
        if (gConns[i].used) {
            gConns[i].socket.Close();
            gConns[i].used = EFalse;
        }
    }
    if (gNetStarted) {
        if (gHaveConnection) {
            gConnection.Close();
            gHaveConnection = EFalse;
        }
        gSocketServ.Close();
        gNetStarted = EFalse;
    }
}

extern "C" void wh_net_shutdown(void)
{
    CloseNetwork();
    /* The next job asks for an access point, as every first one does. */
    gAgainIap = 0;
}

extern "C" void wh_net_restart(void)
{
    _LIT(KIapId, "IAP\\Id");
    TUint32 iap = 0;

    for (TInt i = 0; i < WH_MAX_CONN; i++) {
        if (gConns[i].used) return;
    }
    /* On the implicit connection there is nothing of ours to start again. */
    if (!gNetStarted || !gHaveConnection) return;
    if (gConnection.GetIntSetting(KIapId, iap) == KErrNone && iap != 0) gAgainIap = iap;
    if (gAgainIap == 0) return;
    /* A server that was reached, or that turned us away, says the network is
     * fine; starting that again would only cost battery. */
    if (gLastStage == WH_NET_STAGE_NONE ||
        (gLastStage == WH_NET_STAGE_CONNECT && gLastError == KErrCouldNotConnect)) return;
    CloseNetwork();
}

extern "C" void wh_net_set_read_timeout(unsigned long ms)
{
    /* Symbian's timers take a TInt of microseconds, which tops out at about
     * 35 minutes - far beyond anything asked for here. */
    gReadTimeoutUs = ms ? (TInt)(ms * 1000UL) : WH_READ_TIMEOUT_US;
}

/* UTC, from the phone's clock and its time zone setting together. A phone
 * whose local time is right but whose zone is wrong reports a UTC that is
 * hours out, and paired codes will not meet - which is why the app shows this
 * value on screen rather than trusting it silently. */
extern "C" unsigned long wh_net_unix_time(void)
{
    TTime now;
    TTime epoch(TDateTime(1970, EJanuary, 0, 0, 0, 0, 0));
    TTimeIntervalSeconds secs;
    now.UniversalTime();
    if (now.SecondsFrom(epoch, secs) != KErrNone) return 0;
    return (unsigned long)secs.Int();
}

extern "C" void wh_net_random(unsigned char *buf, unsigned long len)
{
    /* TRandom is the platform's cryptographic generator. Math::Random must
     * NOT be used here: it is a plain PRNG, and everything that flows
     * through this function - the SPAKE2 scalar, secretbox nonces, the
     * WebSocket masking key - is security-critical. If TRandom is ever
     * unavailable on a target, the answer is to add a real CSPRNG, not to
     * fall back to Math::Random. */
    TPtr8 ptr(buf, 0, (TInt)len);
    ptr.SetLength((TInt)len);
    TRAPD(err, TRandom::RandomL(ptr));
    if (err != KErrNone) {
        /* Failing loudly beats emitting predictable key material. */
        User::Panic(_L("whrandom"), err);
    }
}

/* TweetNaCl declares this and expects the platform to supply it. */
extern "C" void randombytes(unsigned char *buf, unsigned long long n)
{
    wh_net_random(buf, (unsigned long)n);
}
