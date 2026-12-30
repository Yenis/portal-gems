/* The worker side: settings, and the thread that actually runs a transfer.
 *
 * Nothing here touches the UI. It reports progress and outcome by writing
 * into the shared TJob, which the UI thread polls. */

#include <e32base.h>
#include <f32file.h>

#include "whmini.h"

extern "C" {
#include "../../../native/wormhole-mini/src/wordlist.h"
#include "../../../native/wormhole-mini/src/zip.h"
#include "../../../native/wormhole-mini/src/zipw.h"
#include "../../../native/wormhole-mini/src/mailbox.h"
#include "../../../native/wormhole-mini/src/xfer.h"
#include "../../../native/wormhole-mini/src/net.h"
#include "../../../native/wormhole-mini/src/pair.h"
#include "../../../native/wormhole-mini/src/paired.h"
#include "../../../native/wormhole-mini/src/base64.h"
#include "../../../native/wormhole-mini/src/chat.h"
}

/* In the platform layer, port/symbian.cpp. */
TInt WhminiWakeInit();
void WhminiWakeArm();
void WhminiWakeDisarm();

static const char *const KAppId = "lothar.com/wormhole/text-or-file-xfer";

_LIT(KSettingsFile, "E:\\PortalGems\\server.txt");
_LIT(KDestDir, "E:\\PortalGems\\");
/* A folder is staged as a single archive in both directions: the offer must
 * state the archive's size before a byte goes out, and unpacking wants to
 * read the central directory at the end. */
_LIT(KStageZip, "E:\\PortalGems\\.stage.zip");
/* Where a multi-file bundle is unpacked before its items are moved out
 * under names nothing else has. On the same drive as KDestDir, so the move
 * is a rename and costs nothing however large the items are. */
_LIT(KStageDir, "E:\\PortalGems\\.stage\\");

/* About 150 KB of buffers, static because Symbian gives a thread 8 KB of
 * stack and the protocol needs far more than that in one place. */
static wh_mailbox_bufs gMailboxBufs;
static wh_xfer_bufs gXferBufs;
/* A chat's second connection, and its state. */
static wh_mailbox_bufs gChatBufs;
static wh_chat gChat;
/* Another ~100 KB of statics for folder work. Static because an 8 KB
 * Symbian thread stack cannot hold any of it, and because the core
 * allocates nothing after startup by design. */
static wh_inflate_state gInflate;
static unsigned char gZipDir[64UL * 1024UL];
/* The file-copy buffer is static rather than local because ZipTree
 * recurses: eight kilobytes per level would exhaust any thread stack worth
 * having by the third subdirectory. Only one file is read at a time, so
 * sharing it is safe. */
static TBuf8<8192> gCopyBuf;
static TWhminiSettings gSettings;
static TJob* gJob;

/* --- small string helpers; there is no C library on this target --------- */

static void CopyCStr(char* aDst, TInt aCap, const char* aSrc)
{
    TInt i = 0;
    while (aSrc[i] && i < aCap - 1) { aDst[i] = aSrc[i]; i++; }
    aDst[i] = '\0';
}

/* Strip leading and trailing blanks and control characters.
 *
 * A host is compared byte for byte by the address parser, so one trailing
 * space - invisible on screen, easy to type on a phone, and preserved by
 * every layer in between - turns a literal address into something that
 * falls through to DNS and fails with KErrDndNameNotFound. Trim once, here,
 * where every host string arrives. */
static void TrimInPlace(char* aText)
{
    TInt start = 0;
    TInt end;
    TInt i;

    while (aText[start] && (unsigned char)aText[start] <= ' ') start++;

    end = start;
    for (i = start; aText[i]; i++) {
        if ((unsigned char)aText[i] > ' ') end = i + 1;
    }

    for (i = 0; start + i < end; i++) aText[i] = aText[start + i];
    aText[end - start] = '\0';
}

static TBool SameStr(const char* aA, const char* aB)
{
    TInt i = 0;
    while (aA[i] && aA[i] == aB[i]) i++;
    return aA[i] == '\0' && aB[i] == '\0';
}

static TUint ParseUint(const char* aText, TUint aFallback)
{
    TUint v = 0;
    TInt i = 0;
    if (aText[0] < '0' || aText[0] > '9') return aFallback;
    while (aText[i] >= '0' && aText[i] <= '9') {
        v = v * 10 + (TUint)(aText[i] - '0');
        i++;
    }
    return v;
}

/* --- settings ----------------------------------------------------------- */

void WhminiTrim(char* aText)
{
    TrimInPlace(aText);
}

/* The presets, in cleartext ws:// because that is all this phone's TLS can
 * do. The public mailbox answers plain WebSocket on 4000 just as the
 * PortalGems one does; both carry nothing but PAKE messages and ciphertext. */
struct TServerPreset
{
    const char* iMailboxHost;
    TUint iMailboxPort;
    const char* iMailboxPath;
    const char* iRelayHost;
    TUint iRelayPort;
};

static const TServerPreset KServerPresets[] = {
    /* EWhminiServerPublic */
    { "relay.magic-wormhole.io", 4000, "/v1", "transit.magic-wormhole.io", 4001 },
    /* EWhminiServerPortalGems */
    { "be-my-guest.io", 4000, "/v1", "be-my-guest.io", 4001 }
};

void WhminiApplyServerChoice(TWhminiSettings& aSettings, TInt aChoice)
{
    if (aChoice != EWhminiServerPublic && aChoice != EWhminiServerPortalGems) {
        aSettings.iServerChoice = EWhminiServerCustom;
        return;
    }
    const TServerPreset& p = KServerPresets[aChoice];
    CopyCStr(aSettings.iMailboxHost, sizeof(aSettings.iMailboxHost), p.iMailboxHost);
    aSettings.iMailboxPort = p.iMailboxPort;
    CopyCStr(aSettings.iMailboxPath, sizeof(aSettings.iMailboxPath), p.iMailboxPath);
    CopyCStr(aSettings.iRelayHost, sizeof(aSettings.iRelayHost), p.iRelayHost);
    aSettings.iRelayPort = p.iRelayPort;
    aSettings.iServerChoice = aChoice;
}

TInt WhminiInferServerChoice(const TWhminiSettings& aSettings)
{
    TInt i;
    for (i = 0; i < (TInt)(sizeof(KServerPresets) / sizeof(KServerPresets[0])); i++) {
        const TServerPreset& p = KServerPresets[i];
        if (SameStr(aSettings.iMailboxHost, p.iMailboxHost) &&
            aSettings.iMailboxPort == p.iMailboxPort &&
            SameStr(aSettings.iMailboxPath, p.iMailboxPath) &&
            SameStr(aSettings.iRelayHost, p.iRelayHost) &&
            aSettings.iRelayPort == p.iRelayPort) {
            return i;
        }
    }
    return EWhminiServerCustom;
}

/* isPublicServer in packages/core/src/servers.ts: the domain and anything
 * under it, whatever the case, and with or without a dot at the end. */
TBool WhminiIsPublicServer(const TWhminiSettings& aSettings)
{
    TPtrC8 host((const TUint8*)aSettings.iMailboxHost);
    _LIT8(KDomain, "magic-wormhole.io");
    TInt before;

    if (host.Length() > 0 && host[host.Length() - 1] == '.') {
        host.Set(host.Left(host.Length() - 1));
    }
    before = host.Length() - KDomain().Length();
    if (before < 0 || host.Mid(before).CompareF(KDomain) != 0) return EFalse;
    return before == 0 || host[before - 1] == '.';
}

const char* WhminiServerChoiceName(TInt aChoice)
{
    if (aChoice == EWhminiServerPublic) return "public";
    if (aChoice == EWhminiServerPortalGems) return "portalgems";
    return "custom";
}

void WhminiDefaultSettings(TWhminiSettings& aSettings)
{
    /* No server until one is chosen: an empty host is what makes the app
     * ask on first use rather than connecting somewhere unannounced. */
    aSettings.iMailboxHost[0] = '\0';
    aSettings.iMailboxPort = 4000;
    CopyCStr(aSettings.iMailboxPath, sizeof(aSettings.iMailboxPath), "/v1");
    aSettings.iRelayHost[0] = '\0';
    aSettings.iRelayPort = 4001;
    aSettings.iServerChoice = EWhminiServerCustom;
    aSettings.iDirect = 0;
    aSettings.iChat = 0;
    /* Honest rather than specific: the app runs on any FP2 phone, and the
     * name is one menu item away from being whatever the owner prefers. */
    CopyCStr(aSettings.iDeviceName, sizeof(aSettings.iDeviceName), "Symbian phone");
}

static void ApplySetting(TWhminiSettings& aS, const char* aKey, const char* aValue)
{
    if (SameStr(aKey, "mailbox_host")) {
        CopyCStr(aS.iMailboxHost, sizeof(aS.iMailboxHost), aValue);
        TrimInPlace(aS.iMailboxHost);
    }
    else if (SameStr(aKey, "mailbox_port")) aS.iMailboxPort = ParseUint(aValue, 4000);
    else if (SameStr(aKey, "mailbox_path")) CopyCStr(aS.iMailboxPath, sizeof(aS.iMailboxPath), aValue);
    else if (SameStr(aKey, "relay_host")) {
        CopyCStr(aS.iRelayHost, sizeof(aS.iRelayHost), aValue);
        TrimInPlace(aS.iRelayHost);
    }
    else if (SameStr(aKey, "relay_port")) aS.iRelayPort = ParseUint(aValue, 4001);
    else if (SameStr(aKey, "direct")) aS.iDirect = (TInt)ParseUint(aValue, 0);
    else if (SameStr(aKey, "chat")) aS.iChat = (TInt)ParseUint(aValue, 0);
    else if (SameStr(aKey, "server_choice")) {
        if (SameStr(aValue, "public")) aS.iServerChoice = EWhminiServerPublic;
        else if (SameStr(aValue, "portalgems")) aS.iServerChoice = EWhminiServerPortalGems;
        else aS.iServerChoice = EWhminiServerCustom;
    }
    else if (SameStr(aKey, "device_name")) {
        /* Cleaned as the other apps clean theirs, which also covers a
         * server.txt edited by hand: the name is sent to every device this
         * phone pairs with. */
        CopyCStr(aS.iDeviceName, sizeof(aS.iDeviceName), aValue);
        wh_pair_clean_name(aS.iDeviceName);
        if (aS.iDeviceName[0] == '\0')
            CopyCStr(aS.iDeviceName, sizeof(aS.iDeviceName), "Symbian phone");
    }
}

TBool WhminiLoadSettings(TWhminiSettings& aSettings)
{
    RFs fs;
    RFile file;
    TBuf8<1024> raw;
    TInt i = 0;

    WhminiDefaultSettings(aSettings);
    if (fs.Connect() != KErrNone) return EFalse;
    if (file.Open(fs, KSettingsFile, EFileRead) != KErrNone) {
        fs.Close();
        return EFalse;
    }
    TInt err = file.Read(raw);
    file.Close();
    fs.Close();
    if (err != KErrNone) return EFalse;

    while (i < raw.Length()) {
        char key[32];
        char value[80];
        TInt k = 0, v = 0;
        while (i < raw.Length() && raw[i] != '=' && raw[i] != '\n' && raw[i] != '\r') {
            if (k < (TInt)sizeof(key) - 1) key[k++] = (char)raw[i];
            i++;
        }
        key[k] = '\0';
        TrimInPlace(key);
        if (i < raw.Length() && raw[i] == '=') {
            i++;
            while (i < raw.Length() && raw[i] != '\n' && raw[i] != '\r') {
                if (v < (TInt)sizeof(value) - 1) value[v++] = (char)raw[i];
                i++;
            }
        }
        value[v] = '\0';
        if (k > 0) ApplySetting(aSettings, key, value);
        while (i < raw.Length() && (raw[i] == '\n' || raw[i] == '\r')) i++;
    }
    /* A file written before 0.9.0 has no server_choice, and one written
     * since may have been hand-edited to a different host. Either way the
     * addresses decide: the label follows them, never the other way round. */
    aSettings.iServerChoice = WhminiInferServerChoice(aSettings);
    return aSettings.iMailboxHost[0] != '\0';
}

void WhminiSaveSettings(TWhminiSettings& aSettings)
{
    RFs fs;
    RFile file;
    TBuf8<512> out;

    aSettings.iServerChoice = WhminiInferServerChoice(aSettings);

    if (fs.Connect() != KErrNone) return;
    fs.MkDirAll(KSettingsFile);
    if (file.Replace(fs, KSettingsFile, EFileWrite) != KErrNone) {
        fs.Close();
        return;
    }

    out.Append(_L8("mailbox_host="));
    out.Append(TPtrC8((const TUint8*)aSettings.iMailboxHost));
    out.Append(_L8("\nmailbox_port="));
    out.AppendNum((TInt)aSettings.iMailboxPort);
    out.Append(_L8("\nmailbox_path="));
    out.Append(TPtrC8((const TUint8*)aSettings.iMailboxPath));
    out.Append(_L8("\nrelay_host="));
    out.Append(TPtrC8((const TUint8*)aSettings.iRelayHost));
    out.Append(_L8("\nrelay_port="));
    out.AppendNum((TInt)aSettings.iRelayPort);
    out.Append(_L8("\ndirect="));
    out.AppendNum(aSettings.iDirect);
    out.Append(_L8("\nchat="));
    out.AppendNum(aSettings.iChat);
    out.Append(_L8("\ndevice_name="));
    out.Append(TPtrC8((const TUint8*)aSettings.iDeviceName));
    out.Append(_L8("\nserver_choice="));
    out.Append(TPtrC8((const TUint8*)WhminiServerChoiceName(aSettings.iServerChoice)));
    out.Append(_L8("\n"));

    file.Write(out);
    file.Close();
    fs.Close();
}

/* --- pairings ----------------------------------------------------------- */

/* pairs.txt, one pairing per line, tab-separated:
 *
 *   <base> <name> <label> <candidate> <old> <role> <ceiling> <misses> <id>
 *
 * Secrets in base64url, empty fields for what a pairing does not have. The
 * first three are what every version has written - a line from before
 * rotation reads as a pairing with only a base, and an older version still
 * finds its three fields at the front. `base` is the secret this phone sends
 * on; rotation (native/wormhole-mini/src/rotate.h) moves it on with each
 * completed transfer.
 *
 * Kept in the one directory no other application can read. Written whole to
 * pairs.new and then put in place of pairs.txt, so a battery pulled mid-write
 * leaves one complete list or the other: once rotation stores secrets here,
 * a half-written file would lose a pairing for good. */
static TInt PrivateFile(RFs& aFs, TFileName& aPath, const TDesC& aName)
{
    TInt err = aFs.CreatePrivatePath(EDriveC);
    if (err != KErrNone && err != KErrAlreadyExists) return err;
    err = aFs.PrivatePath(aPath);
    if (err != KErrNone) return err;
    aPath.Insert(0, _L("C:"));
    aPath.Append(aName);
    return KErrNone;
}

/* Every function below that touches pairs.txt holds this, on whichever
 * thread it runs: the worker stores secrets in the middle of a transfer
 * while the UI may be renaming, and a rename working from the list as it
 * was before the store would write the old secret back. It also guards the
 * buffers below, which both threads use. */
static RMutex gPairsLock;
/* The same for a conversation, which the worker adds to while the UI draws
 * it. Never taken together with the other. */
static RMutex gChatLock;

TInt WhminiPairsInit()
{
    TInt err = gPairsLock.CreateLocal();
    if (err == KErrNone) err = gChatLock.CreateLocal();
    if (err == KErrNone) err = WhminiWakeInit();
    return err;
}

void WhminiChatLock()
{
    gChatLock.Wait();
}

void WhminiChatUnlock()
{
    gChatLock.Signal();
}

static TBuf8<8192> gPairsIo;   /* not on the stack: a worker thread may have 8 KB */

/* Static: sixteen pairings are about 6 KB, which does not belong on the
 * 8 KB stack of whichever thread happens to call. Used under the lock. */
static TWhminiPair gPairs[KMaxPairs];
static TInt gPairCount;

/* Copy one tab- or newline-delimited field, stopping at the delimiter, and
 * step over the tab after it. */
static TInt ReadField(const TDesC8& aRaw, TInt& aPos, char* aOut, TInt aCap)
{
    TInt n = 0;
    while (aPos < aRaw.Length() && aRaw[aPos] != '\t' && aRaw[aPos] != '\n') {
        if (n < aCap - 1) aOut[n++] = (char)aRaw[aPos];
        aPos++;
    }
    aOut[n] = '\0';
    if (aPos < aRaw.Length() && aRaw[aPos] == '\t') aPos++;
    return n;
}

static TBool ReadSecret(const char* aField, unsigned char aOut[32])
{
    unsigned long n = 0;
    while (aField[n]) n++;
    return n > 0 && wh_base64url_decode(aField, n, aOut, 32) == 32;
}

static TUint ReadNumber(const char* aField)
{
    TUint v = 0;
    TInt i;
    for (i = 0; aField[i] >= '0' && aField[i] <= '9' && i < 9; i++) v = v * 10 + (aField[i] - '0');
    return v;
}

/* Read pairs.txt into gPairs. Called with the lock held. */
static void LoadLocked()
{
    RFs fs;
    RFile file;
    TFileName path, spare;
    TInt i = 0;

    gPairCount = 0;
    if (fs.Connect() != KErrNone) return;
    if (PrivateFile(fs, path, _L("pairs.txt")) != KErrNone ||
        PrivateFile(fs, spare, _L("pairs.new")) != KErrNone) {
        fs.Close();
        return;
    }
    {
        TInt err = file.Open(fs, path, EFileRead);
        /* A save that stopped between taking pairs.txt away and putting
         * pairs.new in its place: the new list is complete, so finish the
         * job before anything writes pairs.new again. With neither file
         * there are simply no pairings yet. */
        if (err == KErrNotFound && fs.Rename(spare, path) == KErrNone) {
            err = file.Open(fs, path, EFileRead);
        }
        if (err != KErrNone) {
            fs.Close();
            return;
        }
    }
    file.Read(gPairsIo);
    file.Close();
    fs.Close();

    while (i < gPairsIo.Length() && gPairCount < KMaxPairs) {
        TWhminiPair& p = gPairs[gPairCount];
        char base[64], cand[64], old[64], number[16];

        Mem::FillZ(&p, sizeof(p));
        ReadField(gPairsIo, i, base, sizeof(base));
        ReadField(gPairsIo, i, p.iName, sizeof(p.iName));
        ReadField(gPairsIo, i, p.iLabel, sizeof(p.iLabel));
        ReadField(gPairsIo, i, cand, sizeof(cand));
        ReadField(gPairsIo, i, old, sizeof(old));
        ReadField(gPairsIo, i, p.iRole, sizeof(p.iRole));
        ReadField(gPairsIo, i, number, sizeof(number));
        p.iMaxText = ReadNumber(number);
        ReadField(gPairsIo, i, number, sizeof(number));
        p.iMisses = (TInt)ReadNumber(number);
        ReadField(gPairsIo, i, number, sizeof(number));
        p.iId = ReadNumber(number);

        if (ReadSecret(base, p.iSlots.base) && p.iName[0]) {
            p.iSlots.has_candidate = ReadSecret(cand, p.iSlots.candidate);
            p.iSlots.has_old = ReadSecret(old, p.iSlots.old);
            if (User::StringLength((const TUint8*)p.iRole) > 0 &&
                TPtrC8((const TUint8*)p.iRole) != _L8("first") &&
                TPtrC8((const TUint8*)p.iRole) != _L8("second")) {
                p.iRole[0] = '\0';
            }
            gPairCount++;
        }
        while (i < gPairsIo.Length() && gPairsIo[i] != '\n') i++;
        i++;
    }
}

static TInt AppendSecret(TInt aHave, const unsigned char aSecret[32])
{
    char b64[64];
    if (!aHave) return KErrNone;
    if (wh_base64url_encode(aSecret, 32, b64, sizeof(b64)) < 0) return KErrGeneral;
    gPairsIo.Append(TPtrC8((const TUint8*)b64));
    return KErrNone;
}

/* Write gPairs over pairs.txt, all or nothing. Called with the lock held. */
static TInt SaveLocked()
{
    RFs fs;
    RFile file;
    TFileName path, spare;
    TInt i, err;

    gPairsIo.Zero();
    for (i = 0; i < gPairCount; i++) {
        const TWhminiPair& p = gPairs[i];
        if (AppendSecret(1, p.iSlots.base) != KErrNone) return KErrGeneral;
        gPairsIo.Append('\t');
        gPairsIo.Append(TPtrC8((const TUint8*)p.iName));
        gPairsIo.Append('\t');
        gPairsIo.Append(TPtrC8((const TUint8*)p.iLabel));
        gPairsIo.Append('\t');
        if (AppendSecret(p.iSlots.has_candidate, p.iSlots.candidate) != KErrNone) return KErrGeneral;
        gPairsIo.Append('\t');
        if (AppendSecret(p.iSlots.has_old, p.iSlots.old) != KErrNone) return KErrGeneral;
        gPairsIo.Append('\t');
        gPairsIo.Append(TPtrC8((const TUint8*)p.iRole));
        gPairsIo.Append('\t');
        if (p.iMaxText) gPairsIo.AppendNum(p.iMaxText);
        gPairsIo.Append('\t');
        if (p.iMisses) gPairsIo.AppendNum(p.iMisses);
        gPairsIo.Append('\t');
        if (p.iId) gPairsIo.AppendNum(p.iId);
        gPairsIo.Append('\n');
    }

    err = fs.Connect();
    if (err != KErrNone) return err;
    err = PrivateFile(fs, path, _L("pairs.txt"));
    if (err == KErrNone) err = PrivateFile(fs, spare, _L("pairs.new"));
    if (err == KErrNone) err = file.Replace(fs, spare, EFileWrite);
    if (err == KErrNone) {
        err = file.Write(gPairsIo);
        if (err == KErrNone) err = file.Flush();
        file.Close();
    }
    /* Only a complete pairs.new takes the old list's place. */
    if (err == KErrNone) err = fs.Replace(spare, path);
    fs.Close();
    return err;
}

/* The pairing that holds `aKey` among its secrets: what a transfer finds its
 * pairing by, since rotation changes the secret it started on and the list
 * order changes under it. Secrets are random 32 bytes, so no two pairings
 * share one. -1 if none does. */
static TInt FindLocked(const unsigned char aKey[32])
{
    TInt i;
    for (i = 0; i < gPairCount; i++) {
        if (wh_rot_holds(&gPairs[i].iSlots, aKey)) return i;
    }
    return -1;
}

/* Move pairing `aAt` to the top: pairs.txt is kept most recently used first,
 * and that order is the order of every paired-device menu. */
static void ToTopLocked(TInt aAt)
{
    TWhminiPair used = gPairs[aAt];
    TInt i;
    for (i = aAt; i > 0; i--) gPairs[i] = gPairs[i - 1];
    gPairs[0] = used;
}

TInt WhminiLoadPairs(TWhminiPair* aPairs, TInt aMax)
{
    TInt i, n;
    gPairsLock.Wait();
    LoadLocked();
    n = gPairCount < aMax ? gPairCount : aMax;
    for (i = 0; i < n; i++) aPairs[i] = gPairs[i];
    gPairsLock.Signal();
    return n;
}

const char* WhminiPairLabel(const TWhminiPair& aPair)
{
    return aPair.iLabel[0] ? aPair.iLabel : aPair.iName;
}

/* A field may hold neither a tab nor a newline: one pairing is one line. */
static void CopyClean(char* aDst, TInt aCap, const char* aSrc)
{
    TInt i;
    for (i = 0; aSrc[i] && i < aCap - 1; i++) {
        char ch = aSrc[i];
        aDst[i] = (ch == '\t' || ch == '\n' || ch == '\r') ? ' ' : ch;
    }
    aDst[i] = '\0';
}

/* Nine digits at most, which is what ReadNumber takes. */
static TUint NewId()
{
    TUint n = 0;
    wh_net_random((unsigned char*)&n, sizeof(n));
    return n % 900000000 + 1;
}

/* A new pairing goes in at the top. */
TInt WhminiAddPair(const char* aName, const unsigned char aSecret[32],
                   const char* aRole, TUint aMaxText)
{
    TInt i, err;
    gPairsLock.Wait();
    LoadLocked();
    if (gPairCount >= KMaxPairs) {
        gPairsLock.Signal();
        return KErrOverflow;
    }
    for (i = gPairCount; i > 0; i--) gPairs[i] = gPairs[i - 1];
    Mem::FillZ(&gPairs[0], sizeof(gPairs[0]));
    CopyClean(gPairs[0].iName, sizeof(gPairs[0].iName), aName);
    Mem::Copy(gPairs[0].iSlots.base, aSecret, 32);
    CopyClean(gPairs[0].iRole, sizeof(gPairs[0].iRole), aRole);
    gPairs[0].iMaxText = aMaxText;
    gPairs[0].iId = NewId();
    gPairCount++;
    err = SaveLocked();
    gPairsLock.Signal();
    return err;
}

TInt WhminiFindPair(const unsigned char aKey[32], TWhminiPair& aOut)
{
    TInt at;
    gPairsLock.Wait();
    LoadLocked();
    at = FindLocked(aKey);
    if (at >= 0) aOut = gPairs[at];
    gPairsLock.Signal();
    return at >= 0 ? KErrNone : KErrNotFound;
}

TInt WhminiStorePairSlots(const unsigned char aKey[32], const wh_rot_slots& aSlots)
{
    TInt at, err = KErrNone;
    gPairsLock.Wait();
    LoadLocked();
    at = FindLocked(aKey);
    if (at < 0) {
        err = KErrNotFound;
    } else if (Mem::Compare((const TUint8*)&gPairs[at].iSlots, sizeof(aSlots),
                            (const TUint8*)&aSlots, sizeof(aSlots)) != 0 ||
               gPairs[at].iMisses != 0) {
        /* The two met, so whatever missed before is over. */
        gPairs[at].iSlots = aSlots;
        gPairs[at].iMisses = 0;
        err = SaveLocked();
    }
    gPairsLock.Signal();
    return err;
}

TInt WhminiFinishPair(const unsigned char aKey[32], const wh_rot_exchange& aExchange)
{
    TInt at, err = KErrNone;
    gPairsLock.Wait();
    LoadLocked();
    at = FindLocked(aKey);
    if (at < 0) {
        err = KErrNotFound;
    } else {
        TBool moved = wh_rot_finish(&gPairs[at].iSlots, &aExchange) != 0;
        if (moved || at != 0) {
            ToTopLocked(at);
            err = SaveLocked();
        }
    }
    gPairsLock.Signal();
    return err;
}

TInt WhminiNotePairMiss(const unsigned char aKey[32])
{
    TInt at, result;
    gPairsLock.Wait();
    LoadLocked();
    at = FindLocked(aKey);
    if (at < 0) {
        result = KErrNotFound;
    } else {
        gPairs[at].iMisses++;
        result = SaveLocked();
        if (result == KErrNone) result = gPairs[at].iMisses;
    }
    gPairsLock.Signal();
    return result;
}

TBool WhminiCanChat(const TWhminiPair& aPair)
{
    return aPair.iRole[0] != '\0' && aPair.iMaxText != 0;
}

TInt WhminiPairWithId(TInt aIndex, TWhminiPair& aPair)
{
    TInt err = KErrNone;
    gPairsLock.Wait();
    LoadLocked();
    if (aIndex < 0 || aIndex >= gPairCount) {
        err = KErrNotFound;
    } else {
        if (gPairs[aIndex].iId == 0) {
            gPairs[aIndex].iId = NewId();
            err = SaveLocked();
        }
        aPair = gPairs[aIndex];
    }
    gPairsLock.Signal();
    return err;
}

/* A chat finds its pairing by its number. Called with the lock held. */
static TInt FindIdLocked(TUint aId)
{
    TInt i;
    for (i = 0; i < gPairCount; i++) {
        if (gPairs[i].iId == aId) return i;
    }
    return -1;
}

/* Rename a pairing locally. An empty label clears the rename, and the device
 * goes back to the name it gave; iName is never touched. */
TInt WhminiRenamePair(TInt aIndex, const char* aLabel)
{
    TInt err;
    gPairsLock.Wait();
    LoadLocked();
    if (aIndex < 0 || aIndex >= gPairCount) {
        gPairsLock.Signal();
        return KErrNotFound;
    }
    CopyClean(gPairs[aIndex].iLabel, sizeof(gPairs[aIndex].iLabel), aLabel);
    WhminiTrim(gPairs[aIndex].iLabel);
    err = SaveLocked();
    gPairsLock.Signal();
    return err;
}

TInt WhminiRemovePair(TInt aIndex)
{
    TInt i, err;
    gPairsLock.Wait();
    LoadLocked();
    if (aIndex < 0 || aIndex >= gPairCount) {
        gPairsLock.Signal();
        return KErrNotFound;
    }
    for (i = aIndex; i < gPairCount - 1; i++) gPairs[i] = gPairs[i + 1];
    gPairCount--;
    err = SaveLocked();
    gPairsLock.Signal();
    return err;
}

/* --- the transfer ------------------------------------------------------- */

struct TFileSink
    {
    RFile iFile;
    TInt iError;
    };

extern "C" int WhminiSinkWrite(void* aCtx, const unsigned char* aData,
                               unsigned long aLen)
{
    TFileSink* sink = (TFileSink*)aCtx;
    TPtrC8 chunk(aData, (TInt)aLen);
    TInt err = sink->iFile.Write(chunk);
    if (err != KErrNone) {
        sink->iError = err;
        return -1;
    }
    return 0;
}

extern "C" void WhminiProgress(void* aCtx, unsigned long aDone, unsigned long aTotal)
{
    (void)aCtx;
    if (gJob) {
        /* The transit is up by the time progress starts, so this is the
         * first moment the route is known. */
        gJob->iRoute = wh_xfer_last_route();
        gJob->iDone = (TUint)aDone;
        gJob->iTotal = (TUint)aTotal;
    }
}

struct TFileSource
    {
    RFile iFile;
    TInt iError;
    };

extern "C" long WhminiSourceRead(void* aCtx, unsigned char* aBuf,
                                 unsigned long aCap)
{
    TFileSource* src = (TFileSource*)aCtx;
    TPtr8 buf(aBuf, 0, (TInt)aCap);
    TInt err = src->iFile.Read(buf);
    if (err != KErrNone) {
        src->iError = err;
        return -1;
    }
    return (long)buf.Length();
}

/* --- folders ------------------------------------------------------------ */

/* Guards against a pathological tree, and against this recursion using more
 * of an 8 KB stack than it should. */
const TInt KMaxZipDepth = 16;

struct TZipSink
    {
    RFile iFile;
    TInt iError;
    };

extern "C" int WhminiZipOut(void* aCtx, const unsigned char* aBuf,
                            unsigned long aLen)
    {
    TZipSink* z = (TZipSink*)aCtx;
    TPtrC8 chunk(aBuf, (TInt)aLen);
    TInt err = z->iFile.Write(chunk);
    if (err != KErrNone)
        {
        z->iError = err;
        return -1;
        }
    return 0;
    }

/* Walk `aDir`, adding everything beneath it. Entry paths are relative with
 * no top-level component and directories are recorded so empty ones
 * survive, matching what the engine produces. */
/* The bytes ZipTree will read from aDir: the same walk, sizes only. Too
 * deep a tree counts what it reached; ZipTree refuses it anyway. */
static TUint TreeBytes(RFs& aFs, const TDesC& aDir, TInt aDepth)
    {
    CDir* dir = NULL;
    TUint total = 0;
    TInt i;

    if (aDepth > KMaxZipDepth) return 0;
    if (aFs.GetDir(aDir, KEntryAttNormal | KEntryAttDir, ESortNone, dir) != KErrNone)
        return 0;
    for (i = 0; i < dir->Count(); i++)
        {
        const TEntry& e = (*dir)[i];
        if (e.IsDir())
            {
            TFileName path;
            if (aDir.Length() + e.iName.Length() + 2 > path.MaxLength()) continue;
            path.Copy(aDir);
            path.Append(e.iName);
            path.Append('\\');
            total += TreeBytes(aFs, path, aDepth + 1);
            }
        else
            {
            total += (TUint)e.iSize;
            }
        }
    delete dir;
    return total;
    }

static TInt ZipTree(wh_zipw& aW, RFs& aFs, const TDesC& aDir,
                    const TDesC8& aPrefix, TInt aDepth,
                    TUint& aFiles, TUint& aBytes)
    {
    CDir* dir = NULL;
    TInt err;
    TInt i;

    if (aDepth > KMaxZipDepth) return KErrOverflow;

    err = aFs.GetDir(aDir, KEntryAttNormal | KEntryAttDir, ESortByName, dir);
    if (err != KErrNone) return err;

    for (i = 0; i < dir->Count(); i++)
        {
        const TEntry& e = (*dir)[i];
        TFileName path;
        TBuf8<256> rel;

        if (aDir.Length() + e.iName.Length() + 2 > path.MaxLength())
            {
            delete dir;
            return KErrOverflow;
            }
        path.Copy(aDir);
        path.Append(e.iName);

        if (aPrefix.Length() + e.iName.Length() + 2 > rel.MaxLength())
            {
            delete dir;
            return KErrOverflow;
            }
        rel.Copy(aPrefix);
        rel.Append(e.iName);

        if (e.IsDir())
            {
            TBuf8<258> dirEntry;
            path.Append('\\');
            dirEntry.Copy(rel);
            dirEntry.Append('/');
            dirEntry.Append(TChar(0));      /* NUL for the C API */

            if (wh_zipw_add_dir(&aW, (const char*)dirEntry.Ptr()) != WH_ZIPW_OK)
                {
                delete dir;
                return KErrGeneral;
                }
            {
                TBuf8<258> subPrefix;
                subPrefix.Copy(rel);
                subPrefix.Append('/');
                err = ZipTree(aW, aFs, path, subPrefix, aDepth + 1, aFiles, aBytes);
            }
            if (err != KErrNone)
                {
                delete dir;
                return err;
                }
            }
        else
            {
            RFile f;
            TBuf8<257> name;

            name.Copy(rel);
            name.Append(TChar(0));

            err = f.Open(aFs, path, EFileRead | EFileShareReadersOnly);
            if (err != KErrNone) { delete dir; return err; }

            if (wh_zipw_begin_file(&aW, (const char*)name.Ptr()) != WH_ZIPW_OK)
                {
                f.Close();
                delete dir;
                return KErrGeneral;
                }
            for (;;)
                {
                err = f.Read(gCopyBuf);
                if (err != KErrNone) break;
                if (gCopyBuf.Length() == 0) break;
                if (wh_zipw_write(&aW, gCopyBuf.Ptr(),
                                  (unsigned long)gCopyBuf.Length()) != WH_ZIPW_OK)
                    {
                    err = KErrGeneral;
                    break;
                    }
                aBytes += (TUint)gCopyBuf.Length();
                if (gJob) gJob->iDone = aBytes;
                }
            f.Close();
            if (err != KErrNone) { delete dir; return err; }
            if (wh_zipw_end_file(&aW) != WH_ZIPW_OK) { delete dir; return KErrGeneral; }
            aFiles++;
            }
        }

    delete dir;
    return KErrNone;
    }

/* Zip entry names use '/' and are 8-bit; Symbian paths use '\\' and are
 * 16-bit. Also refuses anything wh_zip_name_is_safe would not accept, so a
 * hostile archive cannot write outside the destination. */
static TInt EntryToPath(const char* aName, const TDesC& aDest, TFileName& aOut)
    {
    TPtrC8 name8((const TUint8*)aName);
    TInt i;

    if (!wh_zip_name_is_safe(aName)) return KErrBadName;
    if (aDest.Length() + name8.Length() + 1 > aOut.MaxLength()) return KErrOverflow;

    aOut.Copy(aDest);
    for (i = 0; i < name8.Length(); i++)
        {
        TChar c = (TChar)name8[i];
        aOut.Append(c == '/' ? TChar('\\') : c);
        }
    return KErrNone;
    }

struct TUnpackSink
    {
    RFile iFile;
    TUint iWritten;
    TUint iCap;
    TInt iError;
    };

extern "C" int WhminiUnpackOut(void* aCtx, const unsigned char* aBuf,
                               unsigned long aLen)
    {
    TUnpackSink* u = (TUnpackSink*)aCtx;
    TPtrC8 chunk(aBuf, (TInt)aLen);
    TInt err;

    if (u->iWritten + aLen > u->iCap)
        {
        /* Past what the offer claimed, by a wide margin: a zip bomb, not
         * rounding error. */
        u->iError = KErrTooBig;
        return -1;
        }
    err = u->iFile.Write(chunk);
    if (err != KErrNone)
        {
        u->iError = err;
        return -1;
        }
    u->iWritten += (TUint)aLen;
    return 0;
    }

extern "C" long WhminiZipFileRead(void* aCtx, unsigned long aOffset,
                                  unsigned char* aBuf, unsigned long aLen)
    {
    RFile* f = (RFile*)aCtx;
    TPtr8 p(aBuf, 0, (TInt)aLen);
    if (f->Read((TInt)aOffset, p, (TInt)aLen) != KErrNone) return -1;
    return (long)p.Length();
    }

/* Unpack the staged archive into `aDest`. Returns the number of files. */
static TInt UnpackStaged(RFs& aFs, const TDesC& aDest, TUint aCap,
                         unsigned long aMaxEntries, TInt& aFiles)
    {
    RFile zf;
    wh_zip zip;
    wh_zip_iter it;
    wh_zip_entry entry;
    TInt size = 0;
    TInt rc;
    TUint total = 0;

    aFiles = 0;
    if (zf.Open(aFs, KStageZip, EFileRead | EFileShareReadersOnly) != KErrNone)
        {
        return KErrNotFound;
        }
    if (zf.Size(size) != KErrNone) { zf.Close(); return KErrGeneral; }

    if (wh_zip_open(&zip, WhminiZipFileRead, &zf, (unsigned long)size) != WH_ZIP_OK)
        {
        zf.Close();
        return KErrCorrupt;
        }
    /* Before anything is created: an archive of far more entries than the
     * offer claimed - empty files, which the byte cap cannot see - would
     * fill the memory card with them. */
    if (zip.entries > aMaxEntries)
        {
        zf.Close();
        return KErrTooBig;
        }

    aFs.MkDirAll(aDest);

    rc = wh_zip_first(&zip, &it, &entry);
    while (rc == WH_ZIP_OK)
        {
        TFileName path;
        TInt err = EntryToPath(entry.name, aDest, path);
        if (err != KErrNone) { zf.Close(); return err; }

        if (entry.is_dir)
            {
            aFs.MkDirAll(path);
            }
        else
            {
            TUnpackSink sink;
            aFs.MkDirAll(path);          /* creates the parent chain */
            sink.iWritten = 0;
            sink.iCap = aCap > total ? aCap - total : 0;
            sink.iError = KErrNone;
            if (sink.iFile.Replace(aFs, path, EFileWrite) != KErrNone)
                {
                zf.Close();
                return KErrWrite;
                }
            if (wh_zip_extract(&zip, &entry, &gInflate, WhminiUnpackOut, &sink)
                    != WH_ZIP_OK)
                {
                sink.iFile.Close();
                zf.Close();
                return sink.iError != KErrNone ? sink.iError : KErrCorrupt;
                }
            sink.iFile.Close();
            total += sink.iWritten;
            aFiles++;
            }
        rc = wh_zip_next(&zip, &it, &entry);
        }

    zf.Close();
    return rc < 0 ? KErrCorrupt : KErrNone;
    }

/* Delete `aDir` (with its trailing backslash) and everything in it. Bounded
 * like ZipTree, and for the same reason: a TFileName per level on a worker
 * stack. Best effort - it clears a staging directory, and anything it cannot
 * remove is found and cleared again before the next bundle is unpacked. */
static void RemoveTree(RFs& aFs, const TDesC& aDir, TInt aDepth)
    {
    CDir* dir = NULL;
    TInt i;

    if (aDepth > KMaxZipDepth) return;
    if (aFs.GetDir(aDir, KEntryAttMaskSupported, ESortNone, dir) == KErrNone && dir)
        {
        for (i = 0; i < dir->Count(); i++)
            {
            const TEntry& e = (*dir)[i];
            TFileName path;
            if (aDir.Length() + e.iName.Length() + 2 > path.MaxLength()) continue;
            path.Copy(aDir);
            path.Append(e.iName);
            if (e.IsDir())
                {
                path.Append('\\');
                RemoveTree(aFs, path, aDepth + 1);
                }
            else
                {
                /* A read-only file would refuse to go. */
                aFs.SetAtt(path, 0, KEntryAttReadOnly);
                aFs.Delete(path);
                }
            }
        }
    delete dir;
    aFs.RmDir(aDir);
    }

/* Move each top-level item of an unpacked bundle out of `aStage` and into
 * `aDest`, each under the first name nothing there has - `photo.jpg`, else
 * `photo (1).jpg` - so a bundle never overwrites and never merges into a
 * folder that was already there. Counts what landed; an item that could not
 * be moved stays in staging, is cleared with it, and shows as the difference
 * from `aExpected`.
 *
 * Names here are the archive's bytes widened to 16 bits (EntryToPath), so
 * narrowing them again for wh_numbered_name loses nothing. */
static void LandBundle(RFs& aFs, const TDesC& aStage, const TDesC& aDest,
                       TUint& aFiles, TUint& aFolders, TUint& aExpected)
    {
    CDir* dir = NULL;
    TInt i;

    aFiles = 0;
    aFolders = 0;
    aExpected = 0;
    if (aFs.GetDir(aStage, KEntryAttNormal | KEntryAttDir, ESortByName, dir) != KErrNone)
        {
        return;
        }

    for (i = 0; i < dir->Count(); i++)
        {
        const TEntry& e = (*dir)[i];
        static char name[260];
        static char candidate[300];
        TFileName from;
        TFileName to;
        TInt k;
        TUint n;
        TBool isDir = e.IsDir();

        aExpected++;
        if (e.iName.Length() >= (TInt)sizeof(name)) continue;
        if (aStage.Length() + e.iName.Length() + 2 > from.MaxLength()) continue;
        for (k = 0; k < e.iName.Length(); k++) name[k] = (char)e.iName[k];
        name[k] = '\0';
        from.Copy(aStage);
        from.Append(e.iName);

        for (n = 0; n < 1000; n++)
            {
            TEntry probe;
            TInt found;

            if (wh_numbered_name(name, isDir ? 1 : 0, n, candidate,
                                 sizeof(candidate)) != 0)
                {
                break;
                }
            TPtrC8 cand8((const TUint8*)candidate);
            if (aDest.Length() + cand8.Length() + 2 > to.MaxLength()) break;
            to.Copy(aDest);
            for (k = 0; k < cand8.Length(); k++) to.Append((TChar)cand8[k]);

            found = aFs.Entry(to, probe);
            if (found == KErrNone) continue;          /* taken: try the next */
            if (found != KErrNotFound) break;         /* cannot tell: give up */

            {
            TInt err = aFs.Rename(from, to);
            if (err != KErrNone && isDir)
                {
                /* Some file systems want a directory named as a path. */
                from.Append('\\');
                to.Append('\\');
                err = aFs.Rename(from, to);
                }
            if (err == KErrNone)
                {
                if (isDir) aFolders++;
                else aFiles++;
                }
            }
            break;
            }
        }
    delete dir;
    }

static void Finish(TJob* aJob, TInt aState, const char* aMessage)
{
    /* "You stopped this" and "this went wrong" deserve different words, and
     * only the platform layer knows which happened. */
    if (aState == EJobFailed && wh_net_cancelled()) aMessage = "Cancelled";
    CopyCStr(aJob->iMessage, KJobTextLen, aMessage);
    aJob->iStage = wh_net_last_stage();
    aJob->iError = (TInt)wh_net_last_error();
    aJob->iState = aState;
}

static void ServerOf(wh_paired_server& aSrv)
{
    aSrv.host = gSettings.iMailboxHost;
    aSrv.port = gSettings.iMailboxPort;
    aSrv.path = gSettings.iMailboxPath;
    aSrv.appid = KAppId;
}

/* --- paired transfers: rotation ----------------------------------------- *
 *
 * Every completed paired transfer moves both devices to a new secret
 * (docs/PAIRING-ROTATION-DESIGN.md), as core's pairedexchange.ts does on the
 * other apps: find the pairing fresh, meet on a code from its secrets with
 * this phone's hello in the version record, store what the handshake leaves
 * before the payload moves (the sender) or before anything is acknowledged
 * (the receiver), and store the completion once the transfer is through.
 * One job runs at a time, which is the "one exchange per pairing" the rules
 * ask for. */

/* The pairing a paired job works on, and where its exchange has got to.
 * Static rather than on the worker's stack, which may be 8 KB; only the
 * worker uses it, and one at a time. */
struct TPairedRun
{
    TWhminiPair iPair;
    wh_rot_hello iHello;
    wh_rot_meeting iMeeting;
    wh_rot_exchange iExchange;
    /* A secret the pairing holds, to find it in pairs.txt by: the job's at
     * first, the one the two met on once they have. */
    unsigned char iKey[32];
    unsigned char iLook[WH_PAIRED_MAX_SECRETS][32];
};
static TPairedRun gRun;

/* Read the job's pairing fresh. Finishes the job and returns -1 if it has
 * gone. */
static TInt BeginPairedRun(TJob* aJob)
{
    Mem::Copy(gRun.iKey, aJob->iSecret, 32);
    gRun.iExchange.rotates = 0;
    if (WhminiFindPair(gRun.iKey, gRun.iPair) != KErrNone) {
        Finish(aJob, EJobFailed, "That pairing was removed");
        return -1;
    }
    wh_rot_transfer_hello(&gRun.iPair.iSlots, &gRun.iHello);
    return 0;
}

/* A paired transfer that never met the other device. From the third in a
 * row the screen suggests pairing again: two devices out of step look
 * exactly like one that is switched off. */
static void PairedMiss(TJob* aJob, const char* aMessage)
{
    if (WhminiNotePairMiss(gRun.iKey) >= WH_ROT_PAIR_AGAIN_AFTER_MISSES) {
        aJob->iPairAgain = EPairAgainHint;
    }
    Finish(aJob, EJobFailed, aMessage);
}

static void OutOfStep(TJob* aJob)
{
    aJob->iPairAgain = EPairAgainOutOfStep;
    Finish(aJob, EJobFailed, "Out of step - pair again");
}

/* The two have met and wh_rot_begin_* has run: store the handshake, and from
 * now on find the pairing by the secret they met on, which it holds whatever
 * is stored next. Finishes the job, closing the mailbox, if it cannot. */
static TInt StoreMeeting(TJob* aJob, wh_mailbox* aMailbox, const unsigned char aMet[32])
{
    if (WhminiStorePairSlots(gRun.iKey, gRun.iPair.iSlots) != KErrNone) {
        Finish(aJob, EJobFailed, "Could not save the pairing");
        wh_mailbox_close(aMailbox, "errory");
        return -1;
    }
    Mem::Copy(gRun.iKey, aMet, 32);
    return 0;
}

/* The transfer has completed. A failure to store here is not the
 * transfer's: the pairing keeps the candidate, which the next exchange
 * settles. */
static void FinishPairedRun()
{
    WhminiFinishPair(gRun.iKey, gRun.iExchange);
}

/* Open the receiving side on a paired device's derived codes - every secret
 * the pairing holds, the buckets either side of the phone's clock - and
 * store the handshake. Returns 0, or finishes the job and returns -1. */
static TInt OpenPairedReceiver(TJob* aJob, wh_mailbox& aMailbox)
{
    wh_paired_server srv;
    char code[WH_PAIR_CODE_MAX];
    int count, met;
    TInt rc;

    if (BeginPairedRun(aJob) != 0) return -1;
    count = wh_rot_look_secrets(&gRun.iPair.iSlots, gRun.iLook);

    ServerOf(srv);
    aJob->iState = EJobWaitingForPeer;
    rc = wh_paired_open_receiver(&aMailbox, &srv, gRun.iLook[0], count, code, &met,
                                 &gRun.iHello, &gRun.iMeeting);
    if (rc == -3) {
        PairedMiss(aJob, "Nothing arrived - did they choose Send?");
        return -1;
    }
    if (rc != 0) {
        Finish(aJob, EJobFailed, wh_net_cancelled() ? "Cancelled" : "Could not reach the server");
        return -1;
    }
    CopyCStr(aJob->iCode, sizeof(aJob->iCode), code);
    CopyCStr(aJob->iNameplate, sizeof(aJob->iNameplate), aMailbox.nameplate);
    CopyCStr(aJob->iMailbox, sizeof(aJob->iMailbox), aMailbox.mailbox);

    if (wh_rot_begin_receive(&gRun.iPair.iSlots, gRun.iLook[met], &gRun.iMeeting,
                             &gRun.iExchange) != WH_ROT_OK) {
        /* The receiver loop already turns such a sender away; this is the
         * rules saying it again. */
        wh_paired_close_refused(&aMailbox);
        OutOfStep(aJob);
        return -1;
    }
    return StoreMeeting(aJob, &aMailbox, gRun.iLook[met]);
}

static void RunJob(TJob* aJob)
{
    wh_mailbox mailbox;
    wh_offer offer;
    TInt rc;

    aJob->iState = EJobConnecting;

    wh_mailbox_init(&mailbox, &gMailboxBufs);

    if (aJob->iPaired) {
        if (OpenPairedReceiver(aJob, mailbox) != 0) return;
    } else {
        if (wh_mailbox_connect(&mailbox, gSettings.iMailboxHost, gSettings.iMailboxPort,
                               gSettings.iMailboxPath, KAppId) != 0) {
            Finish(aJob, EJobFailed, "Could not reach the server");
            return;
        }
        if (wh_mailbox_claim(&mailbox, aJob->iCode) != 0) {
            Finish(aJob, EJobFailed, "That code is not waiting on this server");
            wh_mailbox_close(&mailbox, "errory");
            return;
        }

        /* Which mailbox we ended up in. Two peers that never meet are almost
         * always in different mailboxes, and without this there is no way to
         * see that from the phone. */
        CopyCStr(aJob->iNameplate, sizeof(aJob->iNameplate), mailbox.nameplate);
        CopyCStr(aJob->iMailbox, sizeof(aJob->iMailbox), mailbox.mailbox);

        aJob->iState = EJobWaitingForPeer;

        if (wh_mailbox_pake(&mailbox, KAppId, aJob->iCode) != 0) {
            Finish(aJob, EJobFailed, "Handshake failed");
            wh_mailbox_close(&mailbox, "errory");
            return;
        }

        rc = wh_mailbox_version(&mailbox);
        if (rc == -2) {
            Finish(aJob, EJobFailed, "Wrong code");
            wh_mailbox_close(&mailbox, "scary");
            return;
        }
        if (rc != 0) {
            Finish(aJob, EJobFailed, "Handshake failed");
            wh_mailbox_close(&mailbox, "errory");
            return;
        }
    }

    rc = wh_xfer_await_offer(&mailbox, gSettings.iRelayHost, gSettings.iRelayPort, &offer);
    if (rc != 0) {
        /* A paired sender that could not place this phone's secret stops
         * the connection and says so. */
        if (aJob->iPaired && rc == WH_XFER_CLOSED) OutOfStep(aJob);
        else Finish(aJob, EJobFailed, "No usable offer");
        wh_mailbox_close(&mailbox, "errory");
        return;
    }
    /* A message is already delivered by the time the offer is in hand - the
     * transfer layer acknowledged it - so there is nothing to accept, nothing
     * to write, and nothing left to do but show it. */
    if (offer.is_text) {
        CopyCStr(aJob->iText, sizeof(aJob->iText), offer.text);
        aJob->iIsText = 1;
        if (aJob->iPaired) FinishPairedRun();
        Finish(aJob, EJobDone, "Message received");
        wh_mailbox_close(&mailbox, "happy");
        return;
    }

    /* A folder arrives as one archive, staged and then unpacked. Only the
     * name check below differs: a folder's name is its own, a file's comes
     * from the offer. */
    if (offer.is_loose) {
        /* A bundle of several files and folders. Its own name is never used
         * here - that is only what a client without the extension calls the
         * folder it saves instead - so the screen shows what it holds. */
        wh_items_text(offer.loose_files, offer.loose_folders,
                      offer.filename, sizeof(offer.filename));
    } else if (offer.is_directory) {
        CopyCStr(offer.filename, sizeof(offer.filename), offer.dirname);
    }

    /* The name comes off the network. Refuse anything with a path separator
     * or a drive letter rather than trying to clean it up. */
    {
        const char* n = offer.filename;
        TInt i;
        if (n[0] == '\0') {
            Finish(aJob, EJobFailed, "Bad file name");
            wh_mailbox_close(&mailbox, "errory");
            return;
        }
        for (i = 0; n[i]; i++) {
            if (n[i] == '/' || n[i] == '\\' || n[i] == ':') {
                wh_xfer_reject(&mailbox, "bad filename");
                Finish(aJob, EJobFailed, "Refused a suspicious file name");
                wh_mailbox_close(&mailbox, "errory");
                return;
            }
        }
    }

    CopyCStr(aJob->iFileName, KJobTextLen, offer.filename);
    aJob->iTotal = (TUint)offer.filesize;
    aJob->iState = EJobReceiving;

    {
        RFs fs;
        TFileSink sink;
        TFileName path(KDestDir);
        TBuf<256> nameBuf;

        if (fs.Connect() != KErrNone) {
            Finish(aJob, EJobFailed, "Cannot open the file system");
            wh_mailbox_close(&mailbox, "errory");
            return;
        }
        fs.MkDirAll(KDestDir);

        if (offer.is_directory) {
            path.Copy(KStageZip);
        } else {
            nameBuf.Copy(TPtrC8((const TUint8*)offer.filename));
            path.Append(nameBuf);
        }

        sink.iError = KErrNone;
        if (sink.iFile.Replace(fs, path, EFileWrite) != KErrNone) {
            fs.Close();
            Finish(aJob, EJobFailed, "Cannot write to the memory card");
            wh_mailbox_close(&mailbox, "errory");
            return;
        }

        rc = wh_xfer_accept(&mailbox, KAppId, &offer,
                            gSettings.iRelayHost, gSettings.iRelayPort,
                            &gXferBufs, WhminiSinkWrite, &sink,
                            WhminiProgress, NULL);
        sink.iFile.Close();
        /* Received whole and acknowledged: the transfer is complete for the
         * sender, which stores its completion now, so this side does too -
         * whatever unpacking it below makes of it. */
        if (rc == 0 && aJob->iPaired) FinishPairedRun();

        if (rc == 0 && offer.is_loose) {
            /* Unpacked whole into staging first, and only then moved out:
             * a bundle that fails to unpack leaves the receive folder as it
             * was, and one that succeeds lands each item beside what is
             * already there instead of inside a folder of its own. */
            TInt files = 0;
            TUint landedFiles = 0, landedFolders = 0, expected = 0;
            TInt err;

            aJob->iState = EJobUnpacking;
            RemoveTree(fs, KStageDir, 0);
            err = UnpackStaged(fs, KStageDir, (TUint)wh_unpack_cap(offer.num_bytes),
                               wh_entry_cap(offer.num_files), files);
            fs.Delete(KStageZip);
            if (err != KErrNone) {
                RemoveTree(fs, KStageDir, 0);
                fs.Close();
                Finish(aJob, EJobFailed,
                       err == KErrTooBig ? "Archive is larger than it claimed"
                                         : "Could not unpack the files");
                wh_mailbox_close(&mailbox, "errory");
                return;
            }
            LandBundle(fs, KStageDir, KDestDir, landedFiles, landedFolders, expected);
            RemoveTree(fs, KStageDir, 0);
            aJob->iDone = (TUint)files;

            /* What the screen names is what landed, not what was claimed. */
            wh_items_text(landedFiles, landedFolders, offer.filename,
                          sizeof(offer.filename));
            CopyCStr(aJob->iFileName, KJobTextLen, offer.filename);
            if (landedFiles + landedFolders < expected) {
                /* The transfer was complete; the last step was not. Say so
                 * in numbers - the memory card is most likely full. */
                TBuf8<64> msg;
                msg.Format(_L8("Saved only %u of %u items"),
                           landedFiles + landedFolders, expected);
                msg.Append(TChar(0));
                fs.Close();
                Finish(aJob, EJobFailed, (const char*)msg.Ptr());
                wh_mailbox_close(&mailbox, "happy");
                return;
            }
        } else if (rc == 0 && offer.is_directory) {
            TFileName dest(KDestDir);
            TInt files = 0;
            TInt err;

            aJob->iState = EJobUnpacking;
            nameBuf.Copy(TPtrC8((const TUint8*)offer.dirname));
            dest.Append(nameBuf);
            dest.Append('\\');

            err = UnpackStaged(fs, dest, (TUint)wh_unpack_cap(offer.num_bytes),
                               wh_entry_cap(offer.num_files), files);
            fs.Delete(KStageZip);
            if (err != KErrNone) {
                fs.Close();
                Finish(aJob, EJobFailed,
                       err == KErrTooBig ? "Archive is larger than it claimed"
                                         : "Could not unpack the folder");
                wh_mailbox_close(&mailbox, "errory");
                return;
            }
            aJob->iDone = (TUint)files;
        }
        fs.Close();
    }

    if (rc != 0) {
        Finish(aJob, EJobFailed, "Transfer failed");
        wh_mailbox_close(&mailbox, "errory");
        return;
    }

    Finish(aJob, EJobDone, "Saved to E:\\PortalGems\\");
    wh_mailbox_close(&mailbox, "happy");
}

/* --- which code a paired send uses ------------------------------------- */

/* A paired send that stopped without finishing - cancelled, timed out,
 * failed - still holds its claim on the code it used, so the next one in
 * the same five-minute bucket must move to the bucket's next code; the
 * receiving side looks for all of them. This is the other apps' in-flight
 * marker (SEND_ATTEMPTS_KEY in core), kept in memory rather than in
 * pairs.txt: it then misses only an app that is killed in the middle of a
 * send, the bucket is over within five minutes either way, and the file
 * format stays as it is. Only the worker thread touches it, one job at a
 * time. */
struct TSendMarker
{
    unsigned char iSecret[32];
    wh_pair_send_marker iMarker;
};
static TSendMarker gSendMarkers[KMaxPairs];

static TSendMarker* SendMarkerFor(const unsigned char aSecret[32], unsigned long aBucket)
{
    TInt i;
    for (i = 0; i < KMaxPairs; i++) {
        if (gSendMarkers[i].iMarker.pending &&
            Mem::Compare(gSendMarkers[i].iSecret, 32, aSecret, 32) == 0) {
            return &gSendMarkers[i];
        }
    }
    /* None yet: take a slot that is free, or whose bucket is over and so
     * says nothing any more. There are as many slots as pairings. */
    for (i = 0; i < KMaxPairs; i++) {
        if (!gSendMarkers[i].iMarker.pending || gSendMarkers[i].iMarker.bucket != aBucket) break;
    }
    if (i >= KMaxPairs) i = 0;
    gSendMarkers[i].iMarker.pending = 0;
    Mem::Copy(gSendMarkers[i].iSecret, aSecret, 32);
    return &gSendMarkers[i];
}

/* The attempt this send should use, noted as started before anything can
 * go wrong with it. */
static unsigned int PairedSendStarting(const unsigned char aSecret[32])
{
    unsigned long bucket = wh_pair_bucket(wh_net_unix_time());
    TSendMarker* m = SendMarkerFor(aSecret, bucket);
    unsigned int attempt = wh_pair_next_attempt(&m->iMarker, bucket);
    m->iMarker.pending = 1;
    m->iMarker.bucket = bucket;
    m->iMarker.attempt = attempt;
    return attempt;
}

/* Only a send that completed clears its marker: the transfer released the
 * code on its way out, so the next send can use the first one again. */
static void PairedSendCompleted(const unsigned char aSecret[32])
{
    TInt i;
    for (i = 0; i < KMaxPairs; i++) {
        if (Mem::Compare(gSendMarkers[i].iSecret, 32, aSecret, 32) == 0) {
            gSendMarkers[i].iMarker.pending = 0;
        }
    }
}

/* Open the sending side on the paired device's derived code - from the
 * secret this phone sends on - and store the handshake before any payload
 * goes. Returns 0, or finishes the job (the mailbox closed) and returns -1. */
static TInt OpenPairedSender(TJob* aJob, wh_mailbox& aMailbox)
{
    wh_paired_server srv;
    char pcode[WH_PAIR_CODE_MAX];
    TInt rc;

    if (BeginPairedRun(aJob) != 0) return -1;
    ServerOf(srv);
    /* The code is derived, not allocated: nothing to show, just a peer to
     * wait for - the paired device polls for this very code. */
    aJob->iState = EJobWaitingForPeer;
    rc = wh_paired_open_sender(&aMailbox, &srv, gRun.iPair.iSlots.base,
                               PairedSendStarting(gRun.iPair.iSlots.base), pcode,
                               &gRun.iHello, &gRun.iMeeting);
    if (rc == -3) {
        PairedMiss(aJob, "They did not pick it up - is PortalGems open there?");
        return -1;
    }
    if (rc != 0) {
        Finish(aJob, EJobFailed,
               rc == -2 ? "That device holds a different pairing" :
               wh_net_cancelled() ? "Cancelled" : "Could not reach the server");
        return -1;
    }
    CopyCStr(aJob->iCode, sizeof(aJob->iCode), pcode);
    CopyCStr(aJob->iNameplate, sizeof(aJob->iNameplate), aMailbox.nameplate);

    if (wh_rot_begin_send(&gRun.iPair.iSlots, &gRun.iMeeting, &gRun.iExchange) != WH_ROT_OK) {
        /* The receiver is on a secret this phone does not hold: say so to
         * it, and store nothing. */
        wh_paired_close_refused(&aMailbox);
        OutOfStep(aJob);
        return -1;
    }
    return StoreMeeting(aJob, &aMailbox, gRun.iPair.iSlots.base);
}

/* Send: allocate a code, publish it for the UI to display, then wait for
 * whoever types it. The wait is inside wh_mailbox_pake and can be long -
 * which is exactly why this runs on its own thread. */
/* Send a text message. Much shorter than a file send because there is no
 * file, no archive and no transit: the message is the offer. */
static void RunSendTextJob(TJob* aJob)
{
    wh_mailbox mailbox;
    char code[WH_CODE_MAX];
    TInt rc;

    aJob->iState = EJobConnecting;
    wh_mailbox_init(&mailbox, &gMailboxBufs);

    if (aJob->iPaired) {
        if (OpenPairedSender(aJob, mailbox) != 0) return;
    } else {
        if (wh_mailbox_connect(&mailbox, gSettings.iMailboxHost, gSettings.iMailboxPort,
                               gSettings.iMailboxPath, KAppId) != 0) {
            Finish(aJob, EJobFailed, "Could not reach the server");
            return;
        }

        if (wh_mailbox_allocate(&mailbox, code, sizeof(code)) != 0) {
            Finish(aJob, EJobFailed, "Could not get a code");
            wh_mailbox_close(&mailbox, "errory");
            return;
        }

        CopyCStr(aJob->iCode, sizeof(aJob->iCode), code);
        CopyCStr(aJob->iNameplate, sizeof(aJob->iNameplate), mailbox.nameplate);
        aJob->iCodeReady = 1;
        aJob->iState = EJobShowingCode;

        if (wh_mailbox_pake(&mailbox, KAppId, code) != 0) {
            Finish(aJob, EJobFailed, "Handshake failed");
            wh_mailbox_close(&mailbox, "errory");
            return;
        }

        rc = wh_mailbox_version(&mailbox);
        if (rc == -2) {
            Finish(aJob, EJobFailed, "The other side used a wrong code");
            wh_mailbox_close(&mailbox, "scary");
            return;
        }
        if (rc != 0) {
            Finish(aJob, EJobFailed, "Handshake failed");
            wh_mailbox_close(&mailbox, "errory");
            return;
        }
    }

    aJob->iState = EJobSending;
    rc = wh_xfer_send_text(&mailbox, aJob->iText);
    if (rc == -4) {
        Finish(aJob, EJobFailed, "That message is too long");
        wh_mailbox_close(&mailbox, "errory");
        return;
    }
    if (rc == WH_XFER_CLOSED && aJob->iPaired) {
        OutOfStep(aJob);
        wh_mailbox_close(&mailbox, "errory");
        return;
    }
    if (rc == -2) {
        Finish(aJob, EJobFailed, "The other side refused the message");
        wh_mailbox_close(&mailbox, "errory");
        return;
    }
    if (rc != 0) {
        Finish(aJob, EJobFailed, "Sending the message failed");
        wh_mailbox_close(&mailbox, "errory");
        return;
    }

    if (aJob->iPaired) {
        PairedSendCompleted(gRun.iKey);
        FinishPairedRun();
    }
    Finish(aJob, EJobDone, "Message sent");
    wh_mailbox_close(&mailbox, "happy");
}

static void RunSendJob(TJob* aJob)
{
    wh_mailbox mailbox;
    RFs fs;
    TFileSource source;
    TFileName path;
    char code[WH_CODE_MAX];
    char name[128];
    TInt size = 0;
    TInt rc;

    TBool folder = (aJob->iKind == EJobKindSendFolder);
    TUint numFiles = 0;
    TUint numBytes = 0;

    aJob->iState = EJobConnecting;

    path.Copy(TPtrC8((const TUint8*)aJob->iPath));

    if (fs.Connect() != KErrNone) {
        Finish(aJob, EJobFailed, "Cannot open the file system");
        return;
    }

    if (folder) {
        /* Build the archive first: the offer has to state its size before a
         * byte of it goes out. */
        wh_zipw w;
        TZipSink zsink;
        TInt err;

        aJob->iState = EJobZipping;

        if (path.Length() && path[path.Length() - 1] != '\\') path.Append('\\');

        fs.MkDirAll(KStageZip);
        zsink.iError = KErrNone;
        if (zsink.iFile.Replace(fs, KStageZip, EFileWrite) != KErrNone) {
            fs.Close();
            Finish(aJob, EJobFailed, "Cannot stage the archive");
            return;
        }
        /* Measured first, so building the archive - minutes for a large
         * folder on this phone - can show how far it has got. */
        aJob->iDone = 0;
        aJob->iTotal = TreeBytes(fs, path, 0);
        wh_zipw_init(&w, WhminiZipOut, &zsink, gZipDir, sizeof(gZipDir));
        err = ZipTree(w, fs, path, KNullDesC8, 0, numFiles, numBytes);
        /* Sending counts again from nothing, against the archive's size. */
        aJob->iDone = 0;
        if (err == KErrNone && wh_zipw_finish(&w) != WH_ZIPW_OK) err = KErrGeneral;
        zsink.iFile.Close();

        if (err != KErrNone) {
            fs.Delete(KStageZip);
            fs.Close();
            Finish(aJob, EJobFailed,
                   err == KErrOverflow ? "Folder is nested too deeply"
                                       : "Could not build the archive");
            return;
        }
        if (numFiles == 0) {
            fs.Delete(KStageZip);
            fs.Close();
            Finish(aJob, EJobFailed, "That folder is empty");
            return;
        }

        /* The offer carries the folder's own name, not the staging file's. */
        {
            TInt end = path.Length() - 1;          /* skip the trailing '\\' */
            TInt start = end - 1;
            TInt i;
            while (start >= 0 && path[start] != '\\' && path[start] != ':') start--;
            start++;
            name[0] = '\0';
            for (i = 0; start + i < end && i < (TInt)sizeof(name) - 1; i++) {
                name[i] = (char)path[start + i];
            }
            name[i] = '\0';
        }

        path.Copy(KStageZip);
    }
    source.iError = KErrNone;
    if (source.iFile.Open(fs, path, EFileRead | EFileShareReadersOnly) != KErrNone) {
        fs.Close();
        Finish(aJob, EJobFailed, "Cannot open that file");
        return;
    }
    if (source.iFile.Size(size) != KErrNone || size <= 0) {
        source.iFile.Close();
        fs.Close();
        Finish(aJob, EJobFailed, "That file is empty or unreadable");
        return;
    }

    /* Offer the bare name, never the path it happened to come from. A
     * folder already named itself above. */
    if (!folder) {
        TParsePtrC parse(path);
        TPtrC leaf = parse.NameAndExt();
        TInt i;
        for (i = 0; i < leaf.Length() && i < (TInt)sizeof(name) - 1; i++) {
            name[i] = (char)leaf[i];
        }
        name[i] = '\0';
    }
    CopyCStr(aJob->iFileName, KJobTextLen, name);
    aJob->iTotal = (TUint)size;

    wh_mailbox_init(&mailbox, &gMailboxBufs);

    if (aJob->iPaired) {
        if (OpenPairedSender(aJob, mailbox) != 0) {
            source.iFile.Close();
            if (folder) fs.Delete(KStageZip);
            fs.Close();
            return;
        }
    } else {
        if (wh_mailbox_connect(&mailbox, gSettings.iMailboxHost, gSettings.iMailboxPort,
                               gSettings.iMailboxPath, KAppId) != 0) {
            source.iFile.Close();
            fs.Close();
            Finish(aJob, EJobFailed, "Could not reach the server");
            return;
        }

        if (wh_mailbox_allocate(&mailbox, code, sizeof(code)) != 0) {
            source.iFile.Close();
            fs.Close();
            Finish(aJob, EJobFailed, "Could not get a code");
            wh_mailbox_close(&mailbox, "errory");
            return;
        }

        CopyCStr(aJob->iCode, sizeof(aJob->iCode), code);
        CopyCStr(aJob->iNameplate, sizeof(aJob->iNameplate), mailbox.nameplate);
        aJob->iCodeReady = 1;
        aJob->iState = EJobShowingCode;

        if (wh_mailbox_pake(&mailbox, KAppId, code) != 0) {
            source.iFile.Close();
            fs.Close();
            Finish(aJob, EJobFailed, "Handshake failed");
            wh_mailbox_close(&mailbox, "errory");
            return;
        }

        rc = wh_mailbox_version(&mailbox);
        if (rc == -2) {
            source.iFile.Close();
            fs.Close();
            Finish(aJob, EJobFailed, "The other side used a wrong code");
            wh_mailbox_close(&mailbox, "scary");
            return;
        }
        if (rc != 0) {
            source.iFile.Close();
            fs.Close();
            Finish(aJob, EJobFailed, "Handshake failed");
            wh_mailbox_close(&mailbox, "errory");
            return;
        }
    }

    aJob->iState = EJobSending;

    if (folder) {
        rc = wh_xfer_send_folder(&mailbox, KAppId, name, (unsigned long)size,
                                 (unsigned long)numFiles, (unsigned long)numBytes,
                                 gSettings.iRelayHost, gSettings.iRelayPort,
                                 &gXferBufs, WhminiSourceRead, &source,
                                 WhminiProgress, NULL);
    } else {
        rc = wh_xfer_send_file(&mailbox, KAppId, name, (unsigned long)size,
                               gSettings.iRelayHost, gSettings.iRelayPort,
                               &gXferBufs, WhminiSourceRead, &source,
                               WhminiProgress, NULL);
    }
    source.iFile.Close();
    if (folder) fs.Delete(KStageZip);
    fs.Close();

    if (rc == WH_XFER_CLOSED && aJob->iPaired) {
        OutOfStep(aJob);
        wh_mailbox_close(&mailbox, "errory");
        return;
    }
    if (rc == -2) {
        Finish(aJob, EJobFailed, "The other side declined");
        wh_mailbox_close(&mailbox, "errory");
        return;
    }
    if (rc == -3) {
        Finish(aJob, EJobFailed, "Checksum mismatch");
        wh_mailbox_close(&mailbox, "errory");
        return;
    }
    if (rc != 0) {
        Finish(aJob, EJobFailed, "Transfer failed");
        wh_mailbox_close(&mailbox, "errory");
        return;
    }

    if (aJob->iPaired) {
        PairedSendCompleted(gRun.iKey);
        FinishPairedRun();
    }
    Finish(aJob, EJobDone, "Sent, and confirmed by the other side");
    wh_mailbox_close(&mailbox, "happy");
}

/* --- pairing ------------------------------------------------------------ */

/* Read the handshake from a device just met on a derived code, and close
 * the mailbox. Returns 0 with its name in `aName` and its text ceiling in
 * `aMaxText`, or -1 with what went wrong in `aFailure`. */
static TInt TakeHandshake(wh_mailbox* aMailbox, char* aName, TInt aCap,
                          unsigned long* aMaxText, const char** aFailure)
{
    wh_offer offer;

    if (wh_xfer_await_offer(aMailbox, gSettings.iRelayHost, gSettings.iRelayPort,
                            &offer) != 0) {
        *aFailure = "That was not a pairing handshake";
        wh_mailbox_close(aMailbox, "errory");
        return -1;
    }
    /* The handshake is a message, so it is already here: the offer carried
     * it. A file offered in its place is not taken. */
    if (!offer.is_text) {
        *aFailure = "That was not a pairing handshake";
        wh_xfer_reject(aMailbox, "not a pairing handshake");
        wh_mailbox_close(aMailbox, "errory");
        return -1;
    }
    wh_mailbox_close(aMailbox, "happy");
    if (wh_pair_handshake_decode(offer.text,
                                 (unsigned long)User::StringLength(
                                     (const TUint8*)offer.text),
                                 aName, (unsigned long)aCap, aMaxText) != 0) {
        *aFailure = "Malformed pairing handshake";
        return -1;
    }
    return 0;
}

/* Wait on the codes derived from `aSecret` for the other device's handshake,
 * and return its name, its text ceiling, and the secret to store the pairing
 * on: the next one, so the invitation's secret is spent once pairing is done
 * (wh_rot_pairing_secret). Finishes the job on failure.
 *
 * One failed handshake is not the end: someone else may have joined the code
 * first. So it looks again, once for each code a bucket holds. */
static TInt ReceiveHandshake(TJob* aJob, const unsigned char aSecret[32],
                             char* aName, TInt aCap, unsigned long* aMaxText,
                             unsigned char aStored[32])
{
    wh_mailbox mailbox;
    wh_paired_server srv;
    char code[WH_PAIR_CODE_MAX];
    const char* failure = NULL;   /* the last failure after meeting the peer */
    TInt meetings;
    int met;
    TInt rc;

    ServerOf(srv);
    /* The pairing is the first rotation: say so, from the invitation's
     * secret, as the joining device does. */
    wh_rot_hello_for(aSecret, 1, &gRun.iHello);
    for (meetings = 0; meetings < WH_PAIR_CODE_ATTEMPTS; meetings++) {
        wh_mailbox_init(&mailbox, &gMailboxBufs);
        rc = wh_paired_open_receiver(&mailbox, &srv, aSecret, 1, code, &met,
                                     &gRun.iHello, &gRun.iMeeting);
        if (rc != 0) {
            /* Having met the other device and failed says more than
             * failing to meet it again afterwards. */
            Finish(aJob, EJobFailed,
                   wh_net_cancelled() ? "Cancelled" :
                   failure ? failure :
                   rc == -3 ? "The other device did not finish - check both clocks" :
                   "Could not reach the server");
            return -1;
        }
        if (wh_rot_pairing_secret(aSecret, &gRun.iMeeting, aStored) != WH_ROT_OK) {
            failure = "The other device is on another pairing";
            wh_paired_close_refused(&mailbox);
            continue;
        }
        if (TakeHandshake(&mailbox, aName, aCap, aMaxText, &failure) == 0) return 0;
    }
    Finish(aJob, EJobFailed, failure);
    return -1;
}

/* Pair by showing a code: allocate an ordinary wormhole code and send the
 * invitation - the PGPAIR2 payload, exactly what a QR code would carry -
 * through it as a text message. The other device types the code; after that
 * both sides run the same handshake the apps use. */
static void RunPairHostJob(TJob* aJob)
{
    static char invitation[WH_PAIR_PAYLOAD_MAX];
    wh_mailbox mailbox;
    wh_pair_payload p;
    char code[WH_CODE_MAX];
    TInt rc;

    aJob->iState = EJobConnecting;
    aJob->iStep = EStepInvitation;
    CopyCStr(p.name, sizeof(p.name), gSettings.iDeviceName);
    wh_net_random(p.secret, WH_PAIR_SECRET_LEN);
    /* The longest text this phone can receive. */
    p.max_text = WH_TEXT_MAX;
    if (wh_pair_encode(&p, invitation, sizeof(invitation)) < 0) {
        Finish(aJob, EJobFailed, "Could not build the invitation");
        return;
    }

    aJob->iStep = EStepConnect;
    wh_mailbox_init(&mailbox, &gMailboxBufs);
    if (wh_mailbox_connect(&mailbox, gSettings.iMailboxHost, gSettings.iMailboxPort,
                           gSettings.iMailboxPath, KAppId) != 0) {
        Finish(aJob, EJobFailed, "Could not reach the server");
        return;
    }
    aJob->iStep = EStepAllocate;
    if (wh_mailbox_allocate(&mailbox, code, sizeof(code)) != 0) {
        Finish(aJob, EJobFailed, "Could not get a code");
        wh_mailbox_close(&mailbox, "errory");
        return;
    }
    CopyCStr(aJob->iCode, sizeof(aJob->iCode), code);
    CopyCStr(aJob->iNameplate, sizeof(aJob->iNameplate), mailbox.nameplate);
    aJob->iCodeReady = 1;
    aJob->iState = EJobShowingCode;

    if (wh_mailbox_pake(&mailbox, KAppId, code) != 0) {
        Finish(aJob, EJobFailed, wh_net_cancelled() ? "Cancelled" : "Handshake failed");
        wh_mailbox_close(&mailbox, "errory");
        return;
    }
    rc = wh_mailbox_version(&mailbox);
    if (rc != 0) {
        Finish(aJob, EJobFailed, rc == -2 ? "The other side used a wrong code"
                                          : "Handshake failed");
        wh_mailbox_close(&mailbox, rc == -2 ? "scary" : "errory");
        return;
    }
    aJob->iStep = EStepSendInvitation;
    if (wh_xfer_send_text(&mailbox, invitation) != 0) {
        Finish(aJob, EJobFailed, "The invitation was not delivered");
        wh_mailbox_close(&mailbox, "errory");
        return;
    }
    wh_mailbox_close(&mailbox, "happy");

    aJob->iState = EJobPairing;
    aJob->iStep = EStepAwaitHandshake;
    {
        unsigned char stored[32];
        unsigned long peerMax = 0;
        if (ReceiveHandshake(aJob, p.secret, aJob->iPeerName, sizeof(aJob->iPeerName),
                             &peerMax, stored) != 0) return;
        rc = WhminiAddPair(aJob->iPeerName, stored, "first", (TUint)peerMax);
    }
    if (rc != KErrNone) {
        Finish(aJob, EJobFailed, "Paired, but could not save it");
        return;
    }
    Finish(aJob, EJobDone, "Paired");
}

/* Pair by entering the code another device shows. */
static void RunPairJoinJob(TJob* aJob)
{
    static char handshake[256];
    unsigned char stored[32];
    wh_mailbox mailbox;
    wh_offer offer;
    wh_pair_payload p;
    wh_paired_server srv;
    char dcode[WH_PAIR_CODE_MAX];
    TInt rc;

    aJob->iState = EJobConnecting;
    aJob->iStep = EStepConnect;
    wh_mailbox_init(&mailbox, &gMailboxBufs);
    if (wh_mailbox_connect(&mailbox, gSettings.iMailboxHost, gSettings.iMailboxPort,
                           gSettings.iMailboxPath, KAppId) != 0) {
        Finish(aJob, EJobFailed, "Could not reach the server");
        return;
    }
    aJob->iStep = EStepClaim;
    if (wh_mailbox_claim(&mailbox, aJob->iCode) != 0) {
        Finish(aJob, EJobFailed, "That code is not waiting on this server");
        wh_mailbox_close(&mailbox, "errory");
        return;
    }
    aJob->iState = EJobWaitingForPeer;
    if (wh_mailbox_pake(&mailbox, KAppId, aJob->iCode) != 0) {
        Finish(aJob, EJobFailed, wh_net_cancelled() ? "Cancelled" : "Handshake failed");
        wh_mailbox_close(&mailbox, "errory");
        return;
    }
    rc = wh_mailbox_version(&mailbox);
    if (rc != 0) {
        Finish(aJob, EJobFailed, rc == -2 ? "Wrong code" : "Handshake failed");
        wh_mailbox_close(&mailbox, rc == -2 ? "scary" : "errory");
        return;
    }
    aJob->iStep = EStepReadInvitation;
    if (wh_xfer_await_offer(&mailbox, gSettings.iRelayHost, gSettings.iRelayPort,
                            &offer) != 0) {
        Finish(aJob, EJobFailed, "No usable offer");
        wh_mailbox_close(&mailbox, "errory");
        return;
    }
    rc = offer.is_text ? wh_pair_decode(offer.text, (unsigned long)User::StringLength(
                             (const TUint8*)offer.text), &p) : -1;
    if (rc != 0) {
        /* A file offered on the code is declined, so its sender fails
         * cleanly instead of waiting. */
        if (!offer.is_text) wh_xfer_reject(&mailbox, "not a pairing invitation");
        Finish(aJob, EJobFailed, rc == WH_PAIR_OLD_INVITATION
                                     ? "Update PortalGems on the other device"
                                     : "That code did not carry a pairing invitation");
        wh_mailbox_close(&mailbox, "errory");
        return;
    }
    wh_mailbox_close(&mailbox, "happy");
    CopyCStr(aJob->iPeerName, sizeof(aJob->iPeerName), p.name);

    /* Now the handshake: our name, sent over the code both sides derive from
     * the secret we were just given. */
    aJob->iState = EJobPairing;
    aJob->iStep = EStepSendName;
    if (wh_pair_handshake_encode(gSettings.iDeviceName, WH_TEXT_MAX, handshake,
                                 sizeof(handshake)) < 0) {
        Finish(aJob, EJobFailed, "Could not build the handshake");
        return;
    }
    ServerOf(srv);
    wh_rot_hello_for(p.secret, 1, &gRun.iHello);
    wh_mailbox_init(&mailbox, &gMailboxBufs);
    rc = wh_paired_open_sender(&mailbox, &srv, p.secret, 0, dcode, &gRun.iHello,
                               &gRun.iMeeting);
    if (rc != 0) {
        Finish(aJob, EJobFailed,
               rc == -3 ? "The other device stopped waiting - check both clocks" :
               wh_net_cancelled() ? "Cancelled" : "Could not reach the other device");
        return;
    }
    /* The pairing is the first rotation: what to store comes from this
     * connection. */
    if (wh_rot_pairing_secret(p.secret, &gRun.iMeeting, stored) != WH_ROT_OK) {
        wh_paired_close_refused(&mailbox);
        Finish(aJob, EJobFailed, "The other device is on another pairing");
        return;
    }
    if (wh_xfer_send_text(&mailbox, handshake) != 0) {
        wh_mailbox_close(&mailbox, "errory");
        Finish(aJob, EJobFailed, wh_net_cancelled() ? "Cancelled"
                                                    : "The handshake was not delivered");
        return;
    }
    wh_mailbox_close(&mailbox, "happy");
    if (WhminiAddPair(p.name, stored, "second", (TUint)p.max_text) != KErrNone) {
        Finish(aJob, EJobFailed, "Paired, but could not save it");
        return;
    }
    Finish(aJob, EJobDone, "Paired");
}

/* --- chat --------------------------------------------------------------- *
 *
 * src/chat.c in native/wormhole-mini does all of it; this gives it the
 * pairing's secrets and the conversation. */

static TWhminiRoom* RoomOf(void* aCtx)
{
    return (TWhminiRoom*)aCtx;
}

extern "C" int WhminiChatLoad(void* aCtx, wh_rot_slots* aSlots)
{
    TInt at;
    gPairsLock.Wait();
    LoadLocked();
    at = FindIdLocked(RoomOf(aCtx)->iId);
    if (at >= 0) *aSlots = gPairs[at].iSlots;
    gPairsLock.Signal();
    return at >= 0 ? 0 : -1;
}

extern "C" int WhminiChatStore(void* aCtx, const wh_rot_slots* aSlots)
{
    TInt at, err = KErrNotFound;
    gPairsLock.Wait();
    LoadLocked();
    at = FindIdLocked(RoomOf(aCtx)->iId);
    if (at >= 0) {
        gPairs[at].iSlots = *aSlots;
        gPairs[at].iMisses = 0;
        /* Not moved to the top of the list, which would record when two
         * people talked. */
        err = SaveLocked();
    }
    gPairsLock.Signal();
    return err == KErrNone ? 0 : -1;
}

extern "C" int WhminiChatNext(void* aCtx, wh_chat_entry* aOut)
{
    int have;
    WhminiChatLock();
    have = wh_chatlog_next(&RoomOf(aCtx)->iLog, aOut);
    WhminiChatUnlock();
    return have;
}

extern "C" int WhminiChatSending(void* aCtx, const char* aId)
{
    int sending;
    WhminiChatLock();
    sending = wh_chatlog_sending(&RoomOf(aCtx)->iLog, aId);
    WhminiChatUnlock();
    return sending;
}

extern "C" void WhminiChatSent(void* aCtx, const char* aId)
{
    WhminiChatLock();
    wh_chatlog_sent(&RoomOf(aCtx)->iLog, aId, wh_net_unix_time());
    WhminiChatUnlock();
}

extern "C" void WhminiChatFailed(void* aCtx, const char* aId, int aFailure)
{
    WhminiChatLock();
    wh_chatlog_failed(&RoomOf(aCtx)->iLog, aId, aFailure);
    WhminiChatUnlock();
}

extern "C" int WhminiChatReceived(void* aCtx, const char* aId, const char* aText)
{
    TWhminiRoom* room = RoomOf(aCtx);
    int rc;
    WhminiChatLock();
    rc = wh_chatlog_received(&room->iLog, aId, aText, wh_net_unix_time());
    WhminiChatUnlock();
    if (rc == 1) room->iArrived++;
    return rc;
}

extern "C" void WhminiChatTrouble(void* aCtx, int aOn)
{
    RoomOf(aCtx)->iTrouble = aOn;
}

extern "C" void WhminiChatStep(void* aCtx, int aLost)
{
    RoomOf(aCtx)->iOutOfStep = aLost;
}

extern "C" int WhminiChatOpen(void* aCtx)
{
    return RoomOf(aCtx)->iOpen;
}

static const wh_chat_hooks KChatHooks = {
    0,
    WhminiChatLoad, WhminiChatStore,
    WhminiChatNext, WhminiChatSending, WhminiChatSent, WhminiChatFailed, WhminiChatReceived,
    WhminiChatTrouble, WhminiChatStep,
    WhminiChatOpen
};

static void RunChatJob(TJob* aJob)
{
    wh_chat_hooks hooks = KChatHooks;
    wh_paired_server server;

    hooks.ctx = aJob->iRoom;
    ServerOf(server);
    aJob->iState = EJobChatting;
    WhminiWakeArm();
    wh_chat_run(&gChat, &server, aJob->iRoom->iFirst, &aJob->iRoom->iMemory, &hooks,
                &gMailboxBufs, &gChatBufs);
    WhminiWakeDisarm();
    Finish(aJob, EJobDone, "");
}

TInt WhminiWorker(TAny* aPtr)
{
    TJob* job = (TJob*)aPtr;
    CTrapCleanup* cleanup = CTrapCleanup::New();

    gJob = job;
    wh_net_cancel_arm();
    WhminiLoadSettings(gSettings);
    wh_xfer_enable_direct(gSettings.iDirect);

    if (cleanup) {
        TRAPD(err,
              job->iKind == EJobKindReceive    ? RunJob(job) :
              job->iKind == EJobKindSendText   ? RunSendTextJob(job) :
              job->iKind == EJobKindPairHost   ? RunPairHostJob(job) :
              job->iKind == EJobKindPairJoin   ? RunPairJoinJob(job) :
              job->iKind == EJobKindChat       ? RunChatJob(job)
                                               : RunSendJob(job));
        if (err != KErrNone && job->iState != EJobFailed) {
            Finish(job, EJobFailed, "Unexpected error");
            job->iError = err;
        }
        delete cleanup;
    } else {
        Finish(job, EJobFailed, "Out of memory");
    }

    wh_net_shutdown();
    gJob = NULL;
    return KErrNone;
}
