/* Shared declarations for the PortalGems Symbian application.
 *
 * The transfer runs on a worker thread, not the UI thread. This is not
 * decoration: the portable core is synchronous, and the platform layer
 * waits with User::WaitForRequest. Calling that on a thread with a running
 * active scheduler consumes completions belonging to active objects and
 * corrupts the scheduler's accounting. A plain thread has no scheduler, so
 * the blocking style is correct there.
 *
 * The two threads share one TJob. Only simple word-sized fields cross the
 * boundary and only one side writes each of them, so no locking is needed;
 * the UI polls with a timer rather than being signalled. */
#ifndef WHMINI_H
#define WHMINI_H

#include <e32base.h>

#include "chat.h"
#include "rotate.h"

enum TJobState
    {
    EJobIdle = 0,
    EJobConnecting,
    EJobShowingCode,      /* sending: the code is up, waiting to be typed */
    EJobWaitingForPeer,
    EJobReceiving,
    EJobUnpacking,        /* the archive is down; writing the files out */
    EJobZipping,          /* building the archive before a folder send */
    EJobSending,
    EJobPairing,          /* invitation delivered; exchanging names */
    EJobChatting,
    EJobDone,
    EJobFailed
    };

enum TJobKind
    {
    EJobKindReceive = 0,
    EJobKindSend,
    EJobKindSendFolder,
    EJobKindSendText,
    EJobKindPairHost,     /* show a code and send the invitation through it */
    EJobKindPairJoin,     /* receive an invitation over a typed code */
    EJobKindChat          /* until the chat is closed; see TWhminiRoom */
    };

/* Where a job has got to, for the screen. A transfer that stalls looks
 * exactly like one that died until the phone says which step it is on, and
 * there is no debugger on the other end of this - only a photograph of the
 * screen. */
enum TJobStep
    {
    EStepNone = 0,
    EStepInvitation,        /* building the pairing invitation */
    EStepConnect,           /* opening the connection to the server */
    EStepAllocate,          /* asking the server for a code */
    EStepSendInvitation,    /* delivering the invitation through it */
    EStepAwaitHandshake,    /* waiting for the other device's name */
    EStepClaim,             /* claiming the code that was typed in */
    EStepReadInvitation,    /* waiting for the invitation to arrive */
    EStepSendName           /* sending our name back */
    };

/* Stored pairings. One file in the application's private directory
 * (C:\private\e1000001\), which platform security keeps every other
 * application out of - the nearest thing S60 3rd edition has to the Android
 * Keystore or the desktop's safeStorage. */
const TInt KMaxPairs = 16;

class TWhminiPair
    {
public:
    /* What the device calls itself, as it gave it when pairing. */
    char iName[128];
    /* A local rename, shown instead of iName on this phone only. Empty means
     * there is none, and clearing one brings iName back - which is why the
     * two are kept apart. */
    char iLabel[128];
    /* The pairing's secrets, as rotation keeps them: iSlots.base is the one
     * this phone sends on, and each completed transfer moves it on. */
    wh_rot_slots iSlots;
    /* "first" if this phone showed the pairing code, "second" if it joined,
     * empty for a pairing made before roles were kept. */
    char iRole[8];
    /* The longest text the other device said it can receive; 0 unknown. */
    TUint iMaxText;
    /* Paired transfers in a row that never met the other device. */
    TInt iMisses;
    /* A number of the pairing's own, which stays the same while its secrets
     * move on and its place in the list changes: what a conversation belongs
     * to. 0 for a pairing from before chat, until it first needs one. */
    TUint iId;
    };

/* What to call a pairing on screen: the rename if there is one, else the
 * name it gave. Every screen and menu goes through this. */
const char* WhminiPairLabel(const TWhminiPair& aPair);

/* Once, before anything below: the lock every pairs.txt change takes, on
 * whichever thread it runs. */
TInt WhminiPairsInit();

/* Returns how many were loaded, 0 if there is no file yet. */
TInt WhminiLoadPairs(TWhminiPair* aPairs, TInt aMax);
/* A new pairing, at the top of the list, on `aSecret`. */
TInt WhminiAddPair(const char* aName, const unsigned char aSecret[32],
                   const char* aRole, TUint aMaxText);
TInt WhminiRenamePair(TInt aIndex, const char* aLabel);
TInt WhminiRemovePair(TInt aIndex);

/* For a paired transfer, which finds its pairing by `aKey`, any secret the
 * pairing holds - an index goes stale, and rotation moves the secret it
 * started on. */
TInt WhminiFindPair(const unsigned char aKey[32], TWhminiPair& aOut);
/* The two met: store the slots the handshake left (rotation's store before
 * the payload), and clear the misses. */
TInt WhminiStorePairSlots(const unsigned char aKey[32], const wh_rot_slots& aSlots);
/* The transfer completed: store its completion, if it rotated, and move the
 * pairing to the top of the list. */
TInt WhminiFinishPair(const unsigned char aKey[32], const wh_rot_exchange& aExchange);
/* A paired transfer that never met the other device. Returns the misses in a
 * row now, or a negative error. */
TInt WhminiNotePairMiss(const unsigned char aKey[32]);

/* --- chat -------------------------------------------------------------- */

/* Whether the pairing has what a chat needs in its record. An old one does
 * not: the two devices have to be paired again. */
TBool WhminiCanChat(const TWhminiPair& aPair);

/* Give pairing `aIndex` a number of its own if it has none, and fill
 * `aPair`. */
TInt WhminiPairWithId(TInt aIndex, TWhminiPair& aPair);

/* A conversation with one paired device, for as long as the application runs:
 * about 110 KB, on the heap, one for every device chatted with. iLog is used
 * by both threads, under WhminiChatLock. The rest is written by one side
 * only, a word at a time. */
class TWhminiRoom
    {
public:
    /* Set before the worker starts: */
    TUint iId;                  /* TWhminiPair::iId */
    TInt iFirst;                /* this phone showed the pairing code */
    TUint iPeerMaxText;
    char iPeerName[128];
    /* By the UI, which then wakes the worker: */
    volatile TInt iOpen;        /* zero: leave */
    /* By the worker: */
    volatile TInt iTrouble;     /* the server does not answer */
    volatile TInt iOutOfStep;   /* the two have to be paired again */
    volatile TUint iArrived;    /* counts new messages */
    wh_chat_memory iMemory;     /* stays when the conversation is forgotten */
    wh_chatlog iLog;
    };

void WhminiChatLock();
void WhminiChatUnlock();

/* Longest message, in UTF-16 characters as typed. The wire limit is
 * WH_TEXT_MAX bytes of UTF-8 for the whole offer, and a character outside
 * ASCII costs two or three of those, so the typed limit is set well below it
 * and the byte length is checked again after conversion. */
const TInt KMaxMessageChars = 400;

const TInt KJobTextLen = 128;

class TJob
    {
public:
    volatile TInt iKind;          /* in: TJobKind */
    volatile TInt iState;
    /* Set only after iCode has been fully written, so the UI never shows a
     * half-built code. */
    volatile TInt iCodeReady;
    volatile TInt iStage;         /* WH_NET_STAGE_* on failure */
    volatile TInt iError;         /* Symbian error code on failure */
    volatile TInt iRoute;         /* WH_ROUTE_* once the transit is up */
    volatile TUint iDone;         /* bytes received */
    volatile TUint iTotal;        /* bytes expected */
    char iCode[64];               /* receive: in. send: out, once ready. */
    char iPath[256];              /* send: in, the file to send */
    char iNameplate[32];          /* out: the nameplate actually claimed */
    char iMailbox[64];            /* out: the mailbox the server named */
    char iMessage[KJobTextLen];   /* out: what happened */
    char iFileName[KJobTextLen];  /* out: what arrived */
    /* A text message, UTF-8: in when sending one, out when one arrives.
     * TJob lives on the heap (it is a member of the AppUi), so a kilobyte
     * here never touches the 8 KB worker stack. */
    char iText[1024];
    volatile TInt iIsText;        /* out: the offer was a message */
    /* A paired transfer: the wormhole is opened on a code derived from the
     * pairing's secrets and the clock, instead of one typed or allocated.
     * iSecret says which pairing - one of its secrets when the job was set
     * up - and the worker reads the pairing fresh from pairs.txt. */
    volatile TInt iPaired;
    unsigned char iSecret[32];
    /* out: a failed paired transfer that should suggest pairing again, one
     * of TPairAgain. */
    volatile TInt iPairAgain;
    /* Paired transfers: who, in. Pairing: who we paired with, out. */
    char iPeerName[128];
    /* A chat: the conversation, in. */
    TWhminiRoom* iRoom;
    /* out: one of TJobStep, updated as the worker goes. */
    volatile TInt iStep;
    };

enum TPairAgain
    {
    EPairAgainNo = 0,
    EPairAgainHint,       /* several transfers in a row never met */
    EPairAgainOutOfStep   /* the two devices hold no secret in common */
    };

/* Worker thread entry point. aPtr is a TJob*. */
TInt WhminiWorker(TAny* aPtr);

/* Which server the phone is pointed at. The four fields below stay the
 * source of truth for connecting; this is a label over them, so a server.txt
 * written before 0.9.1 - which has no server_choice line - still works and
 * simply has its choice inferred from the host.
 *
 * The addresses differ from the other platforms on purpose: Symbian's TLS is
 * TLS 1.0 with a 2009 root store and cannot reach a modern wss:// mailbox,
 * so every preset here is cleartext ws:// on port 4000. The mailbox only
 * ever carries PAKE messages and ciphertext - see "What it does not do" in
 * docs/SYMBIAN.md. */
enum TWhminiServerChoice
    {
    EWhminiServerPublic = 0,
    EWhminiServerPortalGems,
    EWhminiServerCustom
    };

/* Settings, read from and written to E:\PortalGems\server.txt. */
class TWhminiSettings
    {
public:
    char iMailboxHost[64];
    TUint iMailboxPort;
    char iMailboxPath[32];
    char iRelayHost[64];
    TUint iRelayPort;
    /* Direct connections are off until they have been shown to work on this
     * phone. The relay is slower and always works; a fast path that hangs
     * is worse than a slow one that does not. */
    TInt iDirect;
    /* What paired devices see this phone as. */
    char iDeviceName[64];
    /* One of TWhminiServerChoice - a label over the addresses above. */
    TInt iServerChoice;
    /* Chat is off until it is switched on, once its limits have been read. */
    TInt iChat;
    };

/* Volunteers run the public server for file transfers, and a chat asks it far
 * more often than one: not available there, whatever the setting says. */
TBool WhminiIsPublicServer(const TWhminiSettings& aSettings);

/* Point the settings at one of the presets. Custom leaves them alone. */
void WhminiApplyServerChoice(TWhminiSettings& aSettings, TInt aChoice);

/* Which preset the current addresses match, or custom if none. */
TInt WhminiInferServerChoice(const TWhminiSettings& aSettings);

/* A short word for the current choice, for the screen. */
const char* WhminiServerChoiceName(TInt aChoice);

void WhminiDefaultSettings(TWhminiSettings& aSettings);
/* Strip surrounding blanks and control characters, in place. */
void WhminiTrim(char* aText);
TBool WhminiLoadSettings(TWhminiSettings& aSettings);
/* Writes server.txt. Takes a non-const reference because it re-derives the
 * server choice from the addresses first: the label follows the addresses,
 * so a host typed by hand can never leave a stale "PortalGems" on screen. */
void WhminiSaveSettings(TWhminiSettings& aSettings);

/* Shown in the app, and must match the version in sis/whmini.pkg. */
#define WHMINI_VERSION "v0.15.0"

#endif
