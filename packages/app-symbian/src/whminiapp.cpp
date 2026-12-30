/* Minimal Avkon application.
 *
 * Exists for one reason: a text console on this phone has no FEP, so the
 * keys carrying a printed number arrive as digits and a wormhole code
 * cannot be typed at all. CAknTextQueryDialog is a real editor with real
 * input handling, and the Avkon font is legible.
 *
 * The transfer runs on a worker thread (see whminiengine.cpp) because the
 * protocol code blocks with User::WaitForRequest, which must not happen on
 * a thread running an active scheduler. The UI polls the shared TJob. */

#include <e32base.h>
#include <coecntrl.h>
#include <eikenv.h>
#include <eikstart.h>
#include <aknapp.h>
#include <akndoc.h>
#include <aknappui.h>
#include <aknquerydialog.h>
#include <aknlistquerydialog.h>
#include <aknmessagequerydialog.h>
#include <aknpopupheadingpane.h>
#include <aknnotewrappers.h>
#include <aknglobalnote.h>
#include <akntitle.h>
#include <akndef.h>
#include <apgtask.h>
#include <eikmenub.h>
#include <eikbtgpc.h>
#include <AknCommonDialogsDynMem.h>
#include <utf.h>
#include <avkon.hrh>
#include <avkon.rsg>
#include <whmini.rsg>

#include "whmini.hrh"
#include "whmini.h"
#include "whminichat.h"

extern "C" {
#include "../../../native/wormhole-mini/src/net.h"
#include "../../../native/wormhole-mini/src/xfer.h"
#include "../../../native/wormhole-mini/src/pair.h"
}

/* Implemented in the Symbian platform layer: raises the cancel flag the
 * protocol code checks, and completes a request in the worker so a blocked
 * read wakes up to notice. */
void WhminiCancelWorker(RThread& aWorker);
/* The same layer: a chat's worker looks at its conversation again. */
void WhminiWakeWorker(RThread& aWorker);

const TUid KUidWhminiApp = { 0xE1000001 };
const TInt KPollInterval = 250000;   /* microseconds */
const TInt KMaxLines = 7;
const TInt KTicksPerSecond = 1000000 / KPollInterval;
/* A chat that is closed gives back what it has claimed on the server, which
 * is a round trip or two. After this long it is stopped. */
const TInt KChatCloseTicks = 6 * KTicksPerSecond;
/* CHAT_BACKGROUND_MS in packages/core/src/chatbackground.ts: how long a chat
 * goes on in the background after its last message. */
const TInt KChatBackgroundTicks = 60 * 60 * KTicksPerSecond;
/* With no key pressed for this long, nobody is assumed to be looking. */
const TInt KNotLookingSeconds = 20;
/* Stack sizes to try, largest first.
 *
 * Zipping a folder recurses through the directory tree and each level holds
 * a few path descriptors, so more is better - but a thread stack on Symbian
 * is committed, not reserved, and the kernel is entitled to refuse a large
 * one. Asking for less rather than failing outright is the difference
 * between a slightly shallower folder limit and an application that cannot
 * transfer anything at all. */
static const TInt KWorkerStackSizes[] = { 65536, 32768, 16384, 8192 };

/* --- the view ----------------------------------------------------------- */

class CWhminiContainer : public CCoeControl
    {
public:
    void ConstructL(const TRect& aRect);
    ~CWhminiContainer();
    void SetLine(TInt aIndex, const TDesC& aText);
    void ClearLines();
private:
    void Draw(const TRect& aRect) const;
    TBuf<64> iLines[KMaxLines];
    };

void CWhminiContainer::ConstructL(const TRect& aRect)
    {
    CreateWindowL();
    ClearLines();
    SetRect(aRect);
    ActivateL();
    }

CWhminiContainer::~CWhminiContainer()
    {
    }

void CWhminiContainer::ClearLines()
    {
    for (TInt i = 0; i < KMaxLines; i++) iLines[i].Zero();
    }

void CWhminiContainer::SetLine(TInt aIndex, const TDesC& aText)
    {
    if (aIndex < 0 || aIndex >= KMaxLines) return;
    iLines[aIndex] = aText.Left(iLines[aIndex].MaxLength());
    }

void CWhminiContainer::Draw(const TRect& aRect) const
    {
    CWindowGc& gc = SystemGc();
    const CFont* font = iEikonEnv->NormalFont();

    gc.SetPenStyle(CGraphicsContext::ENullPen);
    gc.SetBrushColor(KRgbWhite);
    gc.SetBrushStyle(CGraphicsContext::ESolidBrush);
    gc.DrawRect(aRect);

    gc.SetPenStyle(CGraphicsContext::ESolidPen);
    gc.SetPenColor(KRgbBlack);
    gc.UseFont(font);

    TInt lineHeight = font->HeightInPixels() + 4;
    TInt y = Rect().iTl.iY + lineHeight + 2;
    for (TInt i = 0; i < KMaxLines; i++)
        {
        if (iLines[i].Length())
            gc.DrawText(iLines[i], TPoint(Rect().iTl.iX + 4, y));
        y += lineHeight;
        }

    gc.DiscardFont();
    }

/* --- the app ui --------------------------------------------------------- */

class CWhminiAppUi : public CAknAppUi
    {
public:
    void ConstructL();
    ~CWhminiAppUi();
private:
    void HandleCommandL(TInt aCommand);
    void StartReceiveL();
    void StartSendL();
    void StartSendFolderL();
    void CancelTransferL();
    void StartSendTextL();
    void ShowMessageL();
    void ShowPairAgainL();
    void ShowHelpL();
    void DynInitMenuPaneL(TInt aResourceId, CEikMenuPane* aMenuPane);
    void LaunchJobL();
    TBool RoomForPairingL();
    void StartPairHostL();
    void StartPairJoinL();
    void StartPairedSendL(TInt aIndex);
    void StartPairedReceiveL(TInt aIndex);
    void RemovePairL(TInt aIndex);
    void RenamePairL(TInt aIndex);
    void EditDeviceNameL();
    TBool UsePairL(TInt aIndex);
    TBool PickFileL();
    TBool PickFolderL();
    TBool AskTextL();
    void AskAboutEarlierPairingL();
    void OfferFirstStepL();
    TInt StartWorker();
    TBool PrepareJobL();
    void AskForServerL();
    void EditHostL(char* aTarget, TInt aCap, const TDesC& aPrompt);
    void EditPortL(TUint& aTarget, const TDesC& aPrompt);
    void ToggleDirectL();
    void ChooseServerL(TInt aChoice);
    void Refresh();
    void StepLine(TDes& aOut);
    static TInt Tick(TAny* aSelf);

    /* Chat. */
    void HandleForegroundEventL(TBool aForeground);
    void HandleResourceChangeL(TInt aType);
    void StartChatL(TInt aIndex);
    TWhminiRoom* RoomForL(const TWhminiPair& aPair);
    TInt RunChat();
    void ShowChatL();
    void LeaveChatView();
    void CloseChat();
    void ChatTickL();
    void ChatEndedL();
    void WriteChatL();
    void RetryChat();
    void CancelChat();
    void ForgetChatL();
    void ToggleChatL();
    TBool SwitchOnChatL();
    TBool ChatIsBusyL();
    TBool HoldsConversation() const;
    void DropRooms();
    void DropRoomOf(TUint aId);
    void ShowTextL(const TDesC& aHeading, const TDesC& aText);
    TBool AskL(const TDesC& aQuestion);
    void ExitL(TBool aAsk);
    static TInt WriteChatCallBack(TAny* aSelf);

    CWhminiContainer* iContainer;
    CPeriodic* iTimer;
    RThread iWorker;
    TInt iWorkerSeq;
    TBool iWorkerRunning;
    TInt iTicks;            /* polls since this job started - elapsed time */
    TInt iStackSize;        /* what the worker actually got, in bytes */
    TJob iJob;
    TBool iMessageShown;
    TBool iPairOffered;
    /* Reloaded whenever a paired-device menu opens, so a pairing made a
     * moment ago is there without restarting the app. */
    TWhminiPair iPairs[KMaxPairs];
    TInt iPairCount;
    TWhminiSettings iSettings;

    /* Conversations, one for each device chatted with, for as long as the
     * application runs. */
    TWhminiRoom* iRooms[KMaxPairs];
    CWhminiChatView* iChatView;   /* NULL unless a chat is on screen */
    TWhminiRoom* iRoom;           /* the one it shows */
    TBool iForeground;
    TBool iChatPaused;            /* left alone for an hour in the background */
    TInt iChatClosingTicks;       /* since it was closed, 0: it is not */
    TInt iChatQuietTicks;         /* since the last message */
    TUint iChatArrived;           /* TWhminiRoom::iArrived as last seen */
    };

void CWhminiAppUi::ConstructL()
    {
    BaseConstructL(EAknEnableSkin);

    iContainer = new (ELeave) CWhminiContainer;
    iContainer->SetMopParent(this);
    iContainer->ConstructL(ClientRect());
    AddToStackL(iContainer);

    iTimer = CPeriodic::NewL(CActive::EPriorityStandard);
    User::LeaveIfError(WhminiPairsInit());

    iJob.iState = EJobIdle;
    iJob.iDone = 0;
    iJob.iTotal = 0;
    iJob.iMessage[0] = '\0';
    iJob.iFileName[0] = '\0';
    iWorkerRunning = EFalse;
    iWorkerSeq = 0;
    iForeground = ETrue;

    WhminiLoadSettings(iSettings);
    Refresh();
    }

CWhminiAppUi::~CWhminiAppUi()
    {
    if (iTimer)
        {
        iTimer->Cancel();
        delete iTimer;
        }
    if (iWorkerRunning) iWorker.Close();
    if (iChatView)
        {
        RemoveFromStack(iChatView);
        delete iChatView;
        }
    /* The rooms are left to the process, which ends here: a worker still
     * running would be using one. */
    if (iContainer)
        {
        RemoveFromStack(iContainer);
        delete iContainer;
        }
    }

/* Redraw the whole status area from the job. Cheap enough to do wholesale
 * rather than track what changed. */
/* Copy a NUL-terminated UTF-8 string into a fixed job field. */
static void CopyToJobName(char* aDst, TInt aCap, const char* aSrc)
    {
    TInt i;
    for (i = 0; aSrc[i] && i < aCap - 1; i++) aDst[i] = aSrc[i];
    aDst[i] = '\0';
    }

_LIT(KStepInvitation,     "building invitation");
_LIT(KStepConnect,        "connecting to server");
_LIT(KStepAllocate,       "asking for a code");
_LIT(KStepSendInvitation, "sending invitation");
_LIT(KStepAwaitHandshake, "waiting for their name");
_LIT(KStepClaim,          "claiming the code");
_LIT(KStepReadInvitation, "reading invitation");
_LIT(KStepSendName,       "sending our name");

/* Paired devices meet on codes derived from the time, so a wrong clock -
 * or a right local time in the wrong time zone - silently breaks pairing.
 * Show the UTC the phone believes in, so a mismatch is visible. */
static void ClockLine(TDes& aOut)
    {
    TTime now;
    now.UniversalTime();
    TDateTime dt = now.DateTime();
    aOut.Format(_L("Phone clock: %02d:%02d UTC"), dt.Hour(), dt.Minute());
    }

/* Percent done. `done * 100` wraps a 32-bit TUint past 42 MB, which is
 * one video, so a large total is divided first; a hundredth of 16 MB is
 * still finer than a percent. No 64-bit division: GCC 3.4 would need
 * libgcc for it. */
static TUint Percent(TUint aDone, TUint aTotal)
    {
    if (aTotal == 0) return 0;
    if (aDone >= aTotal) return 100;
    return aTotal >= 0x01000000UL ? aDone / (aTotal / 100) : aDone * 100 / aTotal;
    }

/* What the worker is doing and for how long. A screen that cannot show the
 * difference between slow and stuck is the reason this exists. */
void CWhminiAppUi::StepLine(TDes& aOut)
    {
    const TDesC* what = &KNullDesC;
    switch (iJob.iStep)
        {
        case EStepInvitation:     what = &KStepInvitation; break;
        case EStepConnect:        what = &KStepConnect; break;
        case EStepAllocate:       what = &KStepAllocate; break;
        case EStepSendInvitation: what = &KStepSendInvitation; break;
        case EStepAwaitHandshake: what = &KStepAwaitHandshake; break;
        case EStepClaim:          what = &KStepClaim; break;
        case EStepReadInvitation: what = &KStepReadInvitation; break;
        case EStepSendName:       what = &KStepSendName; break;
        default: break;
        }
    TInt seconds = iTicks / (1000000 / KPollInterval);
    if (what->Length() == 0) aOut.Format(_L("%ds, stack %dk"), seconds, iStackSize / 1024);
    else aOut.Format(_L("%S %ds, stack %dk"), what, seconds, iStackSize / 1024);
    }

void CWhminiAppUi::Refresh()
    {
    TBuf<64> line;

    iContainer->ClearLines();
    /* The version is on screen because a build that misbehaves has to be
     * identifiable from a photograph of the phone. */
    iContainer->SetLine(0, _L("PortalGems  " WHMINI_VERSION));

    if (iSettings.iMailboxHost[0] == '\0')
        {
        iContainer->SetLine(2, _L("No server set."));
        iContainer->SetLine(3, _L("Options > Settings"));
        iContainer->DrawNow();
        return;
        }

    TBuf<64> host;
    host.Copy(TPtrC8((const TUint8*)iSettings.iMailboxHost));
    line.Format(_L("Server: %S:%u"), &host, iSettings.iMailboxPort);
    iContainer->SetLine(1, line);

    /* The relay only earns screen space when nothing else needs it. */
    if (iJob.iState == EJobIdle)
        {
        TBuf<64> relay;
        relay.Copy(TPtrC8((const TUint8*)iSettings.iRelayHost));
        line.Format(_L("Relay:  %S:%u"), &relay, iSettings.iRelayPort);
        iContainer->SetLine(2, line);
        /* Which server, beside the direct flag: the host is on line 1 for
         * diagnosis, this says which of the three it is. */
        {
        TBuf<32> choice;
        choice.Copy(TPtrC8((const TUint8*)WhminiServerChoiceName(iSettings.iServerChoice)));
        line.Format(iSettings.iDirect ? _L("direct: on   %S") : _L("direct: off   %S"),
                    &choice);
        iContainer->SetLine(6, line);
        }
        }

    switch (iJob.iState)
        {
        case EJobIdle:
            iContainer->SetLine(3, _L("Options > Receive file"));
            iContainer->SetLine(4, _L("Options > Send file"));
            break;
        case EJobConnecting:
            {
            TBuf<64> step;
            iContainer->SetLine(3, _L("Connecting..."));
            StepLine(step);
            iContainer->SetLine(4, step);
            break;
            }
        case EJobZipping:
            iContainer->SetLine(3, _L("Building archive..."));
            if (iJob.iTotal)
                {
                line.Format(_L("%u%%  (%u / %u bytes)"),
                            Percent(iJob.iDone, iJob.iTotal), iJob.iDone, iJob.iTotal);
                iContainer->SetLine(4, line);
                }
            break;
        case EJobUnpacking:
            iContainer->SetLine(3, _L("Unpacking..."));
            break;
        case EJobShowingCode:
            {
            iContainer->SetLine(2, iJob.iKind == EJobKindPairHost
                                       ? _L("Enter this code on the other device:")
                                       : _L("Give this code to the receiver:"));
            if (iJob.iCodeReady)
                {
                TBuf<64> code;
                code.Copy(TPtrC8((const TUint8*)iJob.iCode));
                iContainer->SetLine(3, code);
                }
            iContainer->SetLine(5, iJob.iKind == EJobKindPairHost
                                       ? _L("(Pair a device > Enter a pairing code)")
                                       : _L("Waiting for them..."));
            {
            TBuf<64> step;
            StepLine(step);
            iContainer->SetLine(6, step);
            }
            break;
            }
        case EJobChatting:
            iContainer->SetLine(3, _L("Closing the chat..."));
            break;
        case EJobPairing:
            {
            TBuf<64> clock;
            TBuf<64> step;
            iContainer->SetLine(3, _L("Finishing pairing..."));
            StepLine(step);
            iContainer->SetLine(4, step);
            ClockLine(clock);
            iContainer->SetLine(5, clock);
            break;
            }
        case EJobSending:
            {
            TBuf<64> name;
            name.Copy(TPtrC8((const TUint8*)iJob.iFileName));
            if (iJob.iKind == EJobKindSendText)
                {
                iContainer->SetLine(2, _L("Sending the message..."));
                break;
                }
            iContainer->SetLine(2, _L("Sending:"));
            iContainer->SetLine(3, name);
            TUint pct = Percent(iJob.iDone, iJob.iTotal);
            line.Format(_L("%u%%  (%u / %u bytes)"), pct, iJob.iDone, iJob.iTotal);
            iContainer->SetLine(4, line);
            if (iJob.iRoute == WH_ROUTE_DIRECT)
                iContainer->SetLine(5, _L("direct connection"));
            else if (iJob.iRoute == WH_ROUTE_RELAY)
                iContainer->SetLine(5, _L("via relay"));
            break;
            }
        case EJobWaitingForPeer:
            {
            if (iJob.iPaired || iJob.iKind == EJobKindPairJoin)
                {
                /* A derived code means nothing to a person, so show who
                 * we are waiting for - and the clock that code came from. */
                TBuf<40> peer;
                TBuf<64> clock;
                Utf8ToDes(iJob.iPeerName, peer);
                if (iJob.iKind == EJobKindPairJoin)
                    iContainer->SetLine(3, _L("Joining..."));
                else if (iJob.iKind == EJobKindReceive)
                    {
                    line.Format(_L("Looking for %S..."), &peer);
                    iContainer->SetLine(3, line);
                    iContainer->SetLine(4, _L("(they choose Send to you)"));
                    }
                else
                    {
                    line.Format(_L("Waiting for %S..."), &peer);
                    iContainer->SetLine(3, line);
                    iContainer->SetLine(4, _L("(they choose Receive from you)"));
                    }
                ClockLine(clock);
                iContainer->SetLine(5, clock);
                break;
                }
            iContainer->SetLine(3, _L("Waiting for sender..."));
            TBuf<32> np;
            TBuf<64> mb;
            np.Copy(TPtrC8((const TUint8*)iJob.iNameplate));
            mb.Copy(TPtrC8((const TUint8*)iJob.iMailbox));
            line.Format(_L("nameplate %S"), &np);
            iContainer->SetLine(4, line);
            line.Format(_L("mailbox %S"), &mb);
            iContainer->SetLine(5, line);
            break;
            }
        case EJobReceiving:
            {
            TBuf<64> name;
            name.Copy(TPtrC8((const TUint8*)iJob.iFileName));
            iContainer->SetLine(3, name);
            TUint pct = Percent(iJob.iDone, iJob.iTotal);
            line.Format(_L("%u%%  (%u / %u bytes)"), pct, iJob.iDone, iJob.iTotal);
            iContainer->SetLine(4, line);
            break;
            }
        case EJobDone:
            {
            TBuf<64> name;
            name.Copy(TPtrC8((const TUint8*)iJob.iFileName));
            if (iJob.iKind == EJobKindPairHost || iJob.iKind == EJobKindPairJoin)
                {
                TBuf<40> peer;
                Utf8ToDes(iJob.iPeerName, peer);
                line.Format(_L("Paired with %S."), &peer);
                iContainer->SetLine(3, line);
                iContainer->SetLine(4, _L("Options > Send to paired device"));
                }
            else if (iJob.iKind == EJobKindSendText)
                {
                iContainer->SetLine(3, _L("Message sent, and confirmed."));
                }
            else if (iJob.iIsText)
                {
                iContainer->SetLine(3, _L("Message received."));
                iContainer->SetLine(4, _L("Options > Show message"));
                }
            else if (iJob.iKind != EJobKindReceive)
                {
                iContainer->SetLine(3, _L("Sent, and confirmed:"));
                iContainer->SetLine(4, name);
                }
            else
                {
                iContainer->SetLine(3, _L("Received:"));
                iContainer->SetLine(4, name);
                iContainer->SetLine(5, _L("Saved to E:\\PortalGems\\"));
                }
            break;
            }
        case EJobFailed:
            {
            TBuf<64> msg;
            msg.Copy(TPtrC8((const TUint8*)iJob.iMessage));
            iContainer->SetLine(3, msg);
            if (iJob.iError != 0)
                {
                line.Format(_L("stage %d, error %d"), iJob.iStage, iJob.iError);
                iContainer->SetLine(4, line);
                }
            /* Bracket the host and give its length: a stray space is
             * otherwise invisible and looks like a network fault. */
            TBuf<64> h;
            h.Copy(TPtrC8((const TUint8*)iSettings.iMailboxHost));
            line.Format(_L("host [%S] len %d"), &h, h.Length());
            iContainer->SetLine(5, line);
            break;
            }
        default:
            break;
        }

    iContainer->DrawNow();
    }

TInt CWhminiAppUi::Tick(TAny* aSelf)
    {
    CWhminiAppUi* self = (CWhminiAppUi*)aSelf;
    self->iTicks++;

    /* A worker that exits without reporting - a panic, most often - used to
     * leave the screen on its last state for ever, which looks exactly like
     * a server that never answers. Name it instead: the exit category and
     * reason are the panic ("KERN-EXEC 3"), which is the whole diagnosis. */
    if (self->iWorkerRunning &&
        self->iWorker.ExitType() != EExitPending &&
        self->iJob.iState != EJobDone && self->iJob.iState != EJobFailed)
        {
        TExitCategoryName category = self->iWorker.ExitCategory();
        TBuf<80> msg;
        TInt i;
        msg.Format(_L("Stopped: %S %d"), &category, self->iWorker.ExitReason());
        for (i = 0; i < msg.Length() && i < KJobTextLen - 1; i++)
            self->iJob.iMessage[i] = (char)msg[i];
        self->iJob.iMessage[i] = '\0';
        self->iJob.iState = EJobFailed;
        }

    if (self->iJob.iKind == EJobKindChat)
        {
        TRAP_IGNORE(self->ChatTickL());
        return 0;
        }

    self->Refresh();

    if (self->iJob.iState == EJobDone || self->iJob.iState == EJobFailed)
        {
        self->iTimer->Cancel();
        if (self->iWorkerRunning)
            {
            self->iWorker.Close();
            self->iWorkerRunning = EFalse;
            }
        /* A message is too long for the seven lines this screen has, so it
         * gets a scrollable dialog of its own the moment it lands. Shown
         * once; Options > Show message brings it back. */
        if (self->iJob.iIsText && self->iJob.iState == EJobDone &&
            !self->iMessageShown)
            {
            self->iMessageShown = ETrue;
            TRAP_IGNORE(self->ShowMessageL());
            }
        /* A paired transfer that failed in a way that pairing again would
         * fix says so in full: the screen's line holds only the start. A
         * completed one has already moved its device to the top of the
         * paired menus, on the worker, with the secret it stored. */
        if (self->iJob.iState == EJobFailed && self->iJob.iPairAgain != EPairAgainNo &&
            !self->iMessageShown)
            {
            self->iMessageShown = ETrue;
            TRAP_IGNORE(self->ShowPairAgainL());
            }
        /* A pairing that has just succeeded is the moment to use it: offer
         * the first transfer and the rename here, rather than leave them to
         * be found in the menu. Once per pairing. */
        if ((self->iJob.iKind == EJobKindPairHost ||
             self->iJob.iKind == EJobKindPairJoin) &&
            self->iJob.iState == EJobDone && !self->iPairOffered)
            {
            self->iPairOffered = ETrue;
            TRAP_IGNORE(self->OfferFirstStepL());
            }
        }
    return 0;
    }

/* Everything the application can do, for someone who has not gone through
 * every menu. The other apps have a User guide screen; this is the same
 * list, in the scrolling dialog a received message uses. A feature added to
 * the menus belongs here too. */
_LIT(KHelpText,
    "SEND\n"
    "Options > Send file, Send folder or Send message. A code appears - "
    "give it to the other person.\n\n"
    "RECEIVE\n"
    "Options > Receive file, then type the sender's code. Files are saved "
    "to E:\\PortalGems. Several files sent at once arrive there as "
    "separate files, not in a folder; a name already taken gets (1). If "
    "such a transfer fails, none of them are saved. This phone itself "
    "sends one file or one folder at a time.\n\n"
    "PAIR\n"
    "Options > Pair a device. One device shows a code and the other enters "
    "it. After that the two need no codes. Pairing a device again? Say "
    "it is the same device, and the old pairing goes.\n\n"
    "The two devices share a secret, and replace it with a new one once "
    "pairing is done and after every transfer. A copy of the pairing code, "
    "or of this phone's data, stops working after the next transfers.\n\n"
    "PAIRED DEVICES\n"
    "Options > Send to paired device, pick the device, then File, Folder or "
    "Message; the other side chooses Receive from you. To get something, "
    "use Receive from paired. PortalGems must be open on both. The device "
    "used last is listed first.\n\n"
    "CHAT\n"
    "Options > Chat with paired device. The first time, it says what chat does "
    "and does not do, and asks to switch it on. Have the other person open the "
    "chat too: messages arrive only while both of you have it open. Press the "
    "centre key, or Options > Write a message. The first message can take half a minute; after that "
    "they are quicker. If nobody picks a message up within two minutes, it "
    "says so, and Options > Try again sends it once more.\n\n"
    "You can use other applications meanwhile: the red key leaves the chat "
    "open, and the phone says when a message arrives. After an hour without "
    "one it stops until you come back. Nothing is saved: the conversation is "
    "gone when PortalGems closes, and Options > Forget this conversation "
    "clears it sooner. Chat works on the PortalGems server or your own, not "
    "on the public one.\n\n"
    "RENAME, REMOVE\n"
    "Options > Rename paired device, Remove paired device. A rename is "
    "only seen on this phone.\n\n"
    "SETTINGS\n"
    "Server, chat, device name and direct connections.\n\n"
    "SERVER\n"
    "The two devices meet on a server to set up a transfer; it never sees "
    "the file. Settings > Server: PortalGems server, Public server or "
    "Custom. Both devices must use the same one.\n\n"
    "OTHER WORMHOLE APPS\n"
    "Works with the wormhole terminal program and other magic-wormhole "
    "apps. They use the public server, so choose Settings > Server > "
    "Public server first, then exchange codes as usual. Pairing is "
    "PortalGems only.\n\n"
    "IF IT FAILS\n"
    "Check that both apps are open and that this phone's clock is right - "
    "paired devices find each other by the time. A large folder is packed "
    "before it goes: choose Receive on the other device once the sender "
    "says it is waiting. Update PortalGems on both, too: a paired device "
    "needs PortalGems 1.5.0 or newer, or PortalGems Mini 0.15.0. "
    "If transfers with a paired device keep failing "
    "although PortalGems is open on both, remove the pairing on both and "
    "pair again - this phone suggests it after a few tries.\n\n"
    "ABOUT\n"
    "PortalGems Mini is free software under the GNU General Public "
    "License, version 3 or later, with no warranty. Source code, "
    "licenses and the privacy page: github.com/Yenis/portal-gems. It "
    "includes TweetNaCl and the PGP word list, both in the public "
    "domain.");

void CWhminiAppUi::ShowHelpL()
    {
    ShowTextL(_L("Help"), KHelpText);
    }

/* Pairing the same device again used to leave the earlier pairing in the
 * list, looking the same and no longer working: every pairing makes a new
 * secret, and nothing on the wire says two of them are one device. The name
 * it gave is the only clue, and names are not unique, so this asks - and only
 * when exactly one earlier pairing has that name, as earlierPairingNamedLike
 * does in core. With two or more, someone already said they are different
 * devices. Yes removes the earlier one, and its rename moves to the new one. */
void CWhminiAppUi::AskAboutEarlierPairingL()
    {
    iPairCount = WhminiLoadPairs(iPairs, KMaxPairs);
    TPtrC8 added((const TUint8*)iPairs[0].iName);
    TInt earlier = -1;
    TInt i;
    for (i = 1; i < iPairCount; i++)
        {
        if (TPtrC8((const TUint8*)iPairs[i].iName).Compare(added) != 0) continue;
        if (earlier >= 0) return;   /* more than one: no telling which */
        earlier = i;
        }
    if (earlier < 0) return;

    TBuf<40> name;
    TBuf<128> prompt;
    Utf8ToDes(WhminiPairLabel(iPairs[earlier]), name);
    prompt.Format(_L("Already paired with %S. Same device? Yes removes the old pairing."),
                  &name);
    if (!AskL(prompt)) return;

    /* The engine works on its own copy of the list, so these labels are
     * still the ones just loaded. */
    if (iPairs[earlier].iLabel[0] && !iPairs[0].iLabel[0])
        WhminiRenamePair(0, iPairs[earlier].iLabel);
    DropRoomOf(iPairs[earlier].iId);
    TInt err = WhminiRemovePair(earlier);
    iPairCount = WhminiLoadPairs(iPairs, KMaxPairs);
    if (err != KErrNone)
        {
        CAknErrorNote* note = new (ELeave) CAknErrorNote(ETrue);
        note->ExecuteLD(_L("Could not remove it"));
        }
    }

/* What to do with the device that was just paired. The order of the cases is
 * the order of r_whmini_paired_next_items; cancelling leaves everything where
 * the menu has always had it. */
void CWhminiAppUi::OfferFirstStepL()
    {
    iPairCount = WhminiLoadPairs(iPairs, KMaxPairs);
    if (iPairCount == 0) return;
    TInt index = 0;   /* WhminiAddPair puts a new pairing first */

    AskAboutEarlierPairingL();

    TInt what = 0;
    CAknListQueryDialog* dlg = new (ELeave) CAknListQueryDialog(&what);
    if (!dlg->ExecuteLD(R_WHMINI_PAIRED_NEXT_QUERY)) return;

    switch (what)
        {
        case 0:
            StartPairedSendL(index);
            break;
        case 1:
            StartPairedReceiveL(index);
            break;
        case 2:
            StartChatL(index);
            break;
        case 3:
            RenamePairL(index);
            break;
        default:
            break;
        }
    }

/* Display a received message. The wire carries UTF-8 and the screen wants
 * UTF-16, so this is a real conversion - a byte-wise widening would turn
 * every accented character into two pieces of nonsense. */
/* The words the other apps use (errors.outOfStep and paired.pairAgainHint in
 * packages/core/src/i18n/en.json). */
void CWhminiAppUi::ShowPairAgainL()
    {
    HBufC* text = HBufC::NewLC(700);
    TPtr ptr = text->Des();
    if (iJob.iPairAgain == EPairAgainOutOfStep)
        {
        ptr.Copy(_L("These two devices no longer recognize each other's pairing, so "
                    "nothing was sent. Remove the pairing on both devices and pair "
                    "them again."));
        }
    else
        {
        TBuf<64> name;
        Utf8ToDes(iJob.iPeerName, name);
        ptr.Format(_L("Still nothing after several tries? First make sure both devices "
                      "are up to date: PortalGems 1.5.0 or newer, or PortalGems Mini "
                      "0.15.0 on a Nokia. A paired device on an older version is no "
                      "longer found. If PortalGems is open on %S, "
                      "the two devices may have lost track of each other - for example "
                      "after one of them was restored from a backup. Remove the pairing "
                      "on both and pair them again."), &name);
        }
    ShowTextL(_L("Paired devices"), ptr);
    CleanupStack::PopAndDestroy(text);
    }

void CWhminiAppUi::ShowMessageL()
    {
    if (iJob.iText[0] == '\0') return;

    TPtrC8 utf8((const TUint8*)iJob.iText);
    HBufC* text = HBufC::NewLC(utf8.Length() + 1);
    TPtr ptr = text->Des();
    if (CnvUtfConverter::ConvertToUnicodeFromUtf8(ptr, utf8) != 0)
        {
        /* Malformed UTF-8 from the peer: show what can be shown rather than
         * nothing, since the message has already been delivered. */
        ptr.Copy(utf8.Left(ptr.MaxLength()));
        }

    ShowTextL(_L("Message"), ptr);
    CleanupStack::PopAndDestroy(text);
    }

/* Hosts are trimmed on the way in. A stray space is invisible on screen and
 * turns a literal address into a name lookup that fails - which cost a long
 * evening once already. */
void CWhminiAppUi::EditHostL(char* aTarget, TInt aCap, const TDesC& aPrompt)
    {
    TBuf<64> value;
    if (aTarget[0]) value.Copy(TPtrC8((const TUint8*)aTarget));

    CAknTextQueryDialog* dlg = CAknTextQueryDialog::NewL(value);
    dlg->SetPromptL(aPrompt);
    if (!dlg->ExecuteLD(R_AVKON_DIALOG_QUERY_VALUE_TEXT)) return;

    TInt i;
    for (i = 0; i < value.Length() && i < aCap - 1; i++) aTarget[i] = (char)value[i];
    aTarget[i] = '\0';
    WhminiTrim(aTarget);

    WhminiSaveSettings(iSettings);
    Refresh();
    }

void CWhminiAppUi::EditPortL(TUint& aTarget, const TDesC& aPrompt)
    {
    TInt value = (TInt)aTarget;

    CAknNumberQueryDialog* dlg = CAknNumberQueryDialog::NewL(value);
    dlg->SetPromptL(aPrompt);
    if (!dlg->ExecuteLD(R_AVKON_DIALOG_QUERY_VALUE_NUMBER)) return;
    if (value < 1 || value > 65535)
        {
        CAknErrorNote* note = new (ELeave) CAknErrorNote(ETrue);
        note->ExecuteLD(_L("Port must be 1-65535"));
        return;
        }

    aTarget = (TUint)value;
    WhminiSaveSettings(iSettings);
    Refresh();
    }

/* Point the phone at one of the presets, or leave the addresses alone and
 * just call them custom. The four manual items below this in the menu still
 * work; editing any of them turns the choice back into custom, because the
 * addresses are what actually decide. */
void CWhminiAppUi::ChooseServerL(TInt aChoice)
    {
    WhminiApplyServerChoice(iSettings, aChoice);
    WhminiSaveSettings(iSettings);

    if (aChoice == EWhminiServerCustom)
        {
        /* Nothing to fill in, so send them where the addresses are typed. */
        AskForServerL();
        }
    else
        {
        TBuf<64> host;
        TBuf<80> msg;
        host.Copy(TPtrC8((const TUint8*)iSettings.iMailboxHost));
        msg.Format(_L("Using %S"), &host);
        CAknConfirmationNote* note = new (ELeave) CAknConfirmationNote(ETrue);
        note->ExecuteLD(msg);
        }
    Refresh();
    }

void CWhminiAppUi::ToggleDirectL()
    {
    iSettings.iDirect = iSettings.iDirect ? 0 : 1;
    WhminiSaveSettings(iSettings);
    {
    CAknInformationNote* note = new (ELeave) CAknInformationNote(ETrue);
    note->ExecuteLD(iSettings.iDirect
                        ? _L("Direct connections ON (faster on a local network)")
                        : _L("Direct connections OFF (always via the relay)"));
    }
    Refresh();
    }

void CWhminiAppUi::AskForServerL()
    {
    EditHostL(iSettings.iMailboxHost, (TInt)sizeof(iSettings.iMailboxHost),
              _L("Server address"));

    /* The relay usually lives on the same machine, so seed it - but only
     * when it has never been set. Once it has its own value, changing the
     * server must not silently overwrite it. */
    if (iSettings.iMailboxHost[0] && iSettings.iRelayHost[0] == '\0')
        {
        TInt i;
        for (i = 0; iSettings.iMailboxHost[i]; i++)
            iSettings.iRelayHost[i] = iSettings.iMailboxHost[i];
        iSettings.iRelayHost[i] = '\0';
        WhminiSaveSettings(iSettings);
        Refresh();
        }
    }

TBool CWhminiAppUi::PrepareJobL()
    {
    if (ChatIsBusyL()) return EFalse;
    if (iWorkerRunning)
        {
        CAknInformationNote* note = new (ELeave) CAknInformationNote(ETrue);
        note->ExecuteLD(_L("A transfer is already running"));
        return EFalse;
        }
    if (iSettings.iMailboxHost[0] == '\0')
        {
        AskForServerL();
        if (iSettings.iMailboxHost[0] == '\0') return EFalse;
        }

    iJob.iState = EJobIdle;
    iJob.iStage = 0;
    iJob.iError = 0;
    iJob.iDone = 0;
    iJob.iTotal = 0;
    iJob.iCodeReady = 0;
    iJob.iCode[0] = '\0';
    iJob.iPath[0] = '\0';
    iJob.iMessage[0] = '\0';
    iJob.iFileName[0] = '\0';
    iJob.iNameplate[0] = '\0';
    iJob.iMailbox[0] = '\0';
    iJob.iText[0] = '\0';
    iJob.iIsText = 0;
    iMessageShown = EFalse;
    iPairOffered = EFalse;
    /* Reset every time: a transfer that inherited the last one's secret
     * would quietly go to the wrong device. */
    iJob.iPaired = 0;
    iJob.iStep = EStepNone;
    iTicks = 0;
    iJob.iPeerName[0] = '\0';
    iJob.iRoom = NULL;
    Mem::FillZ(iJob.iSecret, sizeof(iJob.iSecret));
    iJob.iPairAgain = EPairAgainNo;
    return ETrue;
    }

/* Type a message into the job. The text is converted to UTF-8 here rather
 * than copied byte-wise: a phone keyboard produces the whole Latin-2 range,
 * and a naive narrowing turns every accented character into rubbish on the
 * other side. EFalse if there is nothing to send. */
TBool CWhminiAppUi::AskTextL()
    {
    HBufC* text = HBufC::NewLC(KMaxMessageChars);
    TPtr ptr = text->Des();
    CAknTextQueryDialog* dlg = CAknTextQueryDialog::NewL(ptr);
    dlg->SetPredictiveTextInputPermitted(ETrue);
    if (!dlg->ExecuteLD(R_WHMINI_TEXT_QUERY) || ptr.Length() == 0)
        {
        CleanupStack::PopAndDestroy(text);
        return EFalse;
        }

    TBuf8<1024> utf8;
    if (CnvUtfConverter::ConvertFromUnicodeToUtf8(utf8, ptr) != 0 ||
        utf8.Length() >= (TInt)sizeof(iJob.iText))
        {
        CleanupStack::PopAndDestroy(text);
        CAknErrorNote* note = new (ELeave) CAknErrorNote(ETrue);
        note->ExecuteLD(_L("That message is too long"));
        return EFalse;
        }
    Mem::Copy(iJob.iText, utf8.Ptr(), utf8.Length());
    iJob.iText[utf8.Length()] = '\0';
    CleanupStack::PopAndDestroy(text);
    return ETrue;
    }

/* Browse for a file and put its path in the job. EFalse if none was chosen. */
TBool CWhminiAppUi::PickFileL()
    {
    TFileName path;
    if (!AknCommonDialogsDynMem::RunSelectDlgLD(
            AknCommonDialogsDynMem::EMemoryTypePhone |
                AknCommonDialogsDynMem::EMemoryTypeMMC,
            path, R_WHMINI_MEMORY_SELECTION))
        {
        return EFalse;
        }
    if (path.Length() == 0) return EFalse;

    TInt i;
    for (i = 0; i < path.Length() && i < (TInt)sizeof(iJob.iPath) - 1; i++)
        iJob.iPath[i] = (char)path[i];
    iJob.iPath[i] = '\0';
    return ETrue;
    }

/* The same, for a folder. */
TBool CWhminiAppUi::PickFolderL()
    {
    TFileName path;
    if (!AknCommonDialogsDynMem::RunFolderSelectDlgLD(
            AknCommonDialogsDynMem::EMemoryTypePhone |
                AknCommonDialogsDynMem::EMemoryTypeMMC,
            path, KNullDesC, R_WHMINI_MEMORY_SELECTION,
            R_WHMINI_FILE_SELECTION, _L("Select folder")))
        {
        return EFalse;
        }
    if (path.Length() == 0) return EFalse;

    TInt i;
    for (i = 0; i < path.Length() && i < (TInt)sizeof(iJob.iPath) - 1; i++)
        iJob.iPath[i] = (char)path[i];
    iJob.iPath[i] = '\0';
    return ETrue;
    }

void CWhminiAppUi::StartSendTextL()
    {
    if (!PrepareJobL()) return;
    if (!AskTextL()) return;
    iJob.iKind = EJobKindSendText;
    LaunchJobL();
    }

void CWhminiAppUi::StartSendL()
    {
    if (!PrepareJobL()) return;
    if (!PickFileL()) return;
    iJob.iKind = EJobKindSend;
    LaunchJobL();
    }

void CWhminiAppUi::StartSendFolderL()
    {
    if (!PrepareJobL()) return;
    if (!PickFolderL()) return;
    iJob.iKind = EJobKindSendFolder;
    LaunchJobL();
    }

void CWhminiAppUi::StartReceiveL()
    {
    if (!PrepareJobL()) return;

    TBuf<64> code;
    CAknTextQueryDialog* dlg = CAknTextQueryDialog::NewL(code);
    dlg->SetPromptL(_L("Wormhole code"));
    if (!dlg->ExecuteLD(R_AVKON_DIALOG_QUERY_VALUE_TEXT)) return;
    if (code.Length() == 0) return;

    TInt i;
    for (i = 0; i < code.Length() && i < (TInt)sizeof(iJob.iCode) - 1; i++)
        iJob.iCode[i] = (char)code[i];
    iJob.iCode[i] = '\0';

    iJob.iKind = EJobKindReceive;

    TInt err = StartWorker();
    if (err != KErrNone)
        {
        /* The code matters: -4 is out of memory, -11 means a worker is
         * still alive from a previous transfer. A bare "could not start"
         * says nothing anyone can act on. */
        TBuf<64> msg;
        msg.Format(_L("Could not start the transfer (%d)"), err);
        CAknErrorNote* note = new (ELeave) CAknErrorNote(ETrue);
        note->ExecuteLD(msg);
        return;
        }
    Refresh();
    }

/* Returns KErrNone, or the last error the kernel gave us. */
TInt CWhminiAppUi::StartWorker()
    {
    TInt i;
    TInt err = KErrGeneral;
    TName name;

    /* A distinct name each time. Thread names are unique within a process,
     * and a worker that has finished its work but not yet been reaped would
     * otherwise make the next transfer fail with KErrAlreadyExists - a
     * failure that would appear only on the second transfer, which is the
     * worst kind to debug. */
    iWorkerSeq++;
    name.Format(_L("whmini_worker_%d"), iWorkerSeq);

    for (i = 0; i < (TInt)(sizeof(KWorkerStackSizes) / sizeof(TInt)); i++)
        {
        err = iWorker.Create(name, WhminiWorker,
                             KWorkerStackSizes[i], NULL, &iJob);
        if (err == KErrNone)
            {
            /* Which rung of the ladder we landed on. The protocol needs far
             * more than the smallest, so when something dies for no visible
             * reason this is the first thing worth knowing. */
            iStackSize = KWorkerStackSizes[i];
            iWorkerRunning = ETrue;
            iWorker.Resume();
            iTimer->Cancel();
            iTimer->Start(KPollInterval, KPollInterval, TCallBack(Tick, this));
            return KErrNone;
            }
        /* Only a memory refusal is worth retrying smaller; anything else
         * would fail identically at every size. */
        if (err != KErrNoMemory) break;
        }
    return err;
    }

void CWhminiAppUi::CancelTransferL()
    {
    if (!iWorkerRunning)
        {
        CAknInformationNote* note = new (ELeave) CAknInformationNote(ETrue);
        note->ExecuteLD(_L("Nothing to cancel"));
        return;
        }
    WhminiCancelWorker(iWorker);
    /* The worker unwinds on its own and reports the outcome; the polling
     * timer picks it up like any other ending. */
    }

/* Start the worker on the job already filled in, and say why if it cannot. */
void CWhminiAppUi::LaunchJobL()
    {
    TInt err = StartWorker();
    if (err != KErrNone)
        {
        /* The code matters: -4 is out of memory, -11 means a worker is
         * still alive from a previous transfer. A bare "could not start"
         * says nothing anyone can act on. */
        TBuf<64> msg;
        msg.Format(_L("Could not start the transfer (%d)"), err);
        CAknErrorNote* note = new (ELeave) CAknErrorNote(ETrue);
        note->ExecuteLD(msg);
        return;
        }
    Refresh();
    }

/* Fill the paired-device menus with one item per pairing, as they open. */
void CWhminiAppUi::DynInitMenuPaneL(TInt aResourceId, CEikMenuPane* aMenuPane)
    {
    TInt base;
    if (aResourceId == R_WHMINI_PAIRED_SEND_MENU) base = EWhminiCmdPairedSendBase;
    else if (aResourceId == R_WHMINI_PAIRED_RECEIVE_MENU) base = EWhminiCmdPairedReceiveBase;
    else if (aResourceId == R_WHMINI_PAIRED_REMOVE_MENU) base = EWhminiCmdPairedRemoveBase;
    else if (aResourceId == R_WHMINI_PAIRED_RENAME_MENU) base = EWhminiCmdPairedRenameBase;
    else if (aResourceId == R_WHMINI_PAIRED_CHAT_MENU) base = EWhminiCmdPairedChatBase;
    else if (aResourceId == R_WHMINI_CHAT_MENU && iRoom)
        {
        /* Only what there is something to do for. */
        TBool failed = EFalse, waiting = EFalse;
        TInt i, count;
        WhminiChatLock();
        count = iRoom->iLog.count;
        for (i = 0; i < count; i++)
            {
            TInt status = iRoom->iLog.e[i].status;
            if (status == WH_CHAT_FAILED) failed = ETrue;
            if (status == WH_CHAT_QUEUED || status == WH_CHAT_SENDING) waiting = ETrue;
            }
        WhminiChatUnlock();
        aMenuPane->SetItemDimmed(EWhminiCmdChatRetry, !failed);
        aMenuPane->SetItemDimmed(EWhminiCmdChatCancel, !waiting);
        aMenuPane->SetItemDimmed(EWhminiCmdChatForget, count == 0);
        return;
        }
    else return;

    iPairCount = WhminiLoadPairs(iPairs, KMaxPairs);
    if (iPairCount == 0) return;   /* the "No paired devices" placeholder stays */

    aMenuPane->DeleteMenuItem(EWhminiCmdNoDevices);
    for (TInt i = 0; i < iPairCount; i++)
        {
        CEikMenuPaneItem::SData item;
        item.iCommandId = base + i;
        item.iCascadeId = 0;
        item.iFlags = 0;
        item.iExtraText = KNullDesC;
        Utf8ToDes(WhminiPairLabel(iPairs[i]), item.iText);
        aMenuPane->AddMenuItemL(item);
        }
    }

/* Copy pairing `aIndex` into the job. EFalse if it has gone away since the
 * menu was built. */
TBool CWhminiAppUi::UsePairL(TInt aIndex)
    {
    iPairCount = WhminiLoadPairs(iPairs, KMaxPairs);
    if (aIndex < 0 || aIndex >= iPairCount) return EFalse;
    iJob.iPaired = 1;
    Mem::Copy(iJob.iSecret, iPairs[aIndex].iSlots.base, sizeof(iJob.iSecret));
    CopyToJobName(iJob.iPeerName, sizeof(iJob.iPeerName), WhminiPairLabel(iPairs[aIndex]));
    return ETrue;
    }

/* Pairing fills a slot on both devices, and the other device saves its end
 * before this one can. A full list has to be found out before anything is
 * sent: afterwards the other device would keep a pairing this phone had no
 * room for. */
TBool CWhminiAppUi::RoomForPairingL()
    {
    iPairCount = WhminiLoadPairs(iPairs, KMaxPairs);
    if (iPairCount < KMaxPairs) return ETrue;
    TBuf<96> text;
    text.Format(_L("%d devices are paired already. Remove one first."), KMaxPairs);
    CAknInformationNote* note = new (ELeave) CAknInformationNote(ETrue);
    note->ExecuteLD(text);
    return EFalse;
    }

void CWhminiAppUi::StartPairHostL()
    {
    if (!RoomForPairingL()) return;
    if (!PrepareJobL()) return;
    iJob.iKind = EJobKindPairHost;
    LaunchJobL();
    }

void CWhminiAppUi::StartPairJoinL()
    {
    if (!RoomForPairingL()) return;
    if (!PrepareJobL()) return;

    TBuf<64> code;
    CAknTextQueryDialog* dlg = CAknTextQueryDialog::NewL(code);
    dlg->SetPromptL(_L("Code from the other device"));
    if (!dlg->ExecuteLD(R_AVKON_DIALOG_QUERY_VALUE_TEXT)) return;
    if (code.Length() == 0) return;

    TInt i;
    for (i = 0; i < code.Length() && i < (TInt)sizeof(iJob.iCode) - 1; i++)
        iJob.iCode[i] = (char)code[i];
    iJob.iCode[i] = '\0';
    WhminiTrim(iJob.iCode);

    iJob.iKind = EJobKindPairJoin;
    LaunchJobL();
    }

/* Ask what to send, then the same pickers as a normal send; only the way
 * the wormhole is opened differs, and the engine handles that. The order of
 * the cases is the order of r_whmini_send_kind_items. */
void CWhminiAppUi::StartPairedSendL(TInt aIndex)
    {
    if (!PrepareJobL()) return;
    if (!UsePairL(aIndex)) return;

    TInt what = 0;
    CAknListQueryDialog* dlg = new (ELeave) CAknListQueryDialog(&what);
    if (!dlg->ExecuteLD(R_WHMINI_SEND_KIND_QUERY)) return;

    switch (what)
        {
        case 1:
            if (!PickFolderL()) return;
            iJob.iKind = EJobKindSendFolder;
            break;
        case 2:
            if (!AskTextL()) return;
            iJob.iKind = EJobKindSendText;
            break;
        default:
            if (!PickFileL()) return;
            iJob.iKind = EJobKindSend;
            break;
        }
    LaunchJobL();
    }

void CWhminiAppUi::StartPairedReceiveL(TInt aIndex)
    {
    if (!PrepareJobL()) return;
    if (!UsePairL(aIndex)) return;
    iJob.iKind = EJobKindReceive;
    LaunchJobL();
    }

/* A local rename: only this phone sees it, and an empty answer clears it so
 * the device goes back to the name it gave when pairing. */
void CWhminiAppUi::RenamePairL(TInt aIndex)
    {
    iPairCount = WhminiLoadPairs(iPairs, KMaxPairs);
    if (aIndex < 0 || aIndex >= iPairCount) return;

    TBuf<64> value;
    TBuf<64> prompt;
    TBuf<40> original;
    Utf8ToDes(iPairs[aIndex].iLabel, value);
    Utf8ToDes(iPairs[aIndex].iName, original);
    prompt.Format(_L("Name for %S"), &original);

    CAknTextQueryDialog* dlg = CAknTextQueryDialog::NewL(value);
    dlg->SetPromptL(prompt);
    if (!dlg->ExecuteLD(R_AVKON_DIALOG_QUERY_VALUE_TEXT)) return;

    TBuf8<160> utf8;
    if (CnvUtfConverter::ConvertFromUnicodeToUtf8(utf8, value) != 0) return;
    {
        char label[128];
        TInt n = utf8.Length();
        if (n > (TInt)sizeof(label) - 1) n = sizeof(label) - 1;
        Mem::Copy(label, utf8.Ptr(), n);
        label[n] = '\0';
        if (WhminiRenamePair(aIndex, label) != KErrNone)
            {
            CAknErrorNote* note = new (ELeave) CAknErrorNote(ETrue);
            note->ExecuteLD(_L("Could not save the name"));
            return;
            }
        }
    CAknConfirmationNote* note = new (ELeave) CAknConfirmationNote(ETrue);
    note->ExecuteLD(value.Length() ? _L("Renamed") : _L("Name cleared"));
    }

void CWhminiAppUi::RemovePairL(TInt aIndex)
    {
    iPairCount = WhminiLoadPairs(iPairs, KMaxPairs);
    if (aIndex < 0 || aIndex >= iPairCount) return;

    TBuf<40> name;
    TBuf<128> prompt;
    TBool talked = EFalse;
    TInt i;
    if (ChatIsBusyL()) return;
    for (i = 0; i < KMaxPairs; i++)
        {
        if (iRooms[i] && iRooms[i]->iId == iPairs[aIndex].iId && iRooms[i]->iLog.count > 0)
            talked = ETrue;
        }
    Utf8ToDes(WhminiPairLabel(iPairs[aIndex]), name);
    prompt.Format(talked ? _L("Remove %S? The conversation is forgotten too. You can pair again later.")
                         : _L("Remove %S? You can pair again later."), &name);
    if (!AskL(prompt)) return;
    DropRoomOf(iPairs[aIndex].iId);

    TInt err = WhminiRemovePair(aIndex);
    if (err == KErrNone)
        {
        CAknConfirmationNote* note = new (ELeave) CAknConfirmationNote(ETrue);
        note->ExecuteLD(_L("Removed"));
        }
    else
        {
        CAknErrorNote* note = new (ELeave) CAknErrorNote(ETrue);
        note->ExecuteLD(_L("Could not remove it"));
        }
    }

/* What paired devices see this phone as. UTF-8 on disk, so the name can be
 * anything the keyboard can type. */
void CWhminiAppUi::EditDeviceNameL()
    {
    TBuf<40> value;
    Utf8ToDes(iSettings.iDeviceName, value);

    CAknTextQueryDialog* dlg = CAknTextQueryDialog::NewL(value);
    dlg->SetPromptL(_L("Device name"));
    if (!dlg->ExecuteLD(R_AVKON_DIALOG_QUERY_VALUE_TEXT)) return;

    /* Room for all forty characters in UTF-8, so a long name in Cyrillic is
     * shortened rather than refused without a word, and then the same rule
     * the other apps apply: no control characters, at most
     * WH_PAIR_NAME_KEEP bytes, cut on a character boundary. */
    TBuf8<160> utf8;
    char clean[161];
    if (value.Length() == 0 ||
        CnvUtfConverter::ConvertFromUnicodeToUtf8(utf8, value) != 0)
        {
        return;
        }
    Mem::Copy(clean, utf8.Ptr(), utf8.Length());
    clean[utf8.Length()] = '\0';
    wh_pair_clean_name(clean);
    if (clean[0] == '\0') return;
    Mem::Copy(iSettings.iDeviceName, clean, User::StringLength((const TUint8*)clean) + 1);
    WhminiSaveSettings(iSettings);
    }

void CWhminiAppUi::HandleCommandL(TInt aCommand)
    {
    switch (aCommand)
        {
        case EWhminiCmdReceive:
            StartReceiveL();
            break;
        case EWhminiCmdSend:
            StartSendL();
            break;
        case EWhminiCmdSendFolder:
            StartSendFolderL();
            break;
        case EWhminiCmdCancel:
            CancelTransferL();
            break;
        case EWhminiCmdServerPublic:
            ChooseServerL(EWhminiServerPublic);
            break;
        case EWhminiCmdServerPortalGems:
            ChooseServerL(EWhminiServerPortalGems);
            break;
        case EWhminiCmdServerCustom:
            ChooseServerL(EWhminiServerCustom);
            break;
        case EWhminiCmdSetMailboxHost:
            AskForServerL();
            break;
        case EWhminiCmdSetMailboxPort:
            EditPortL(iSettings.iMailboxPort, _L("Server port"));
            break;
        case EWhminiCmdSetRelayHost:
            EditHostL(iSettings.iRelayHost, (TInt)sizeof(iSettings.iRelayHost),
                      _L("Relay address"));
            break;
        case EWhminiCmdSetRelayPort:
            EditPortL(iSettings.iRelayPort, _L("Relay port"));
            break;
        case EWhminiCmdToggleDirect:
            ToggleDirectL();
            break;
        case EWhminiCmdSendText:
            StartSendTextL();
            break;
        case EWhminiCmdShowMessage:
            ShowMessageL();
            break;
        case EWhminiCmdHelp:
            ShowHelpL();
            break;
        case EWhminiCmdPairHost:
            StartPairHostL();
            break;
        case EWhminiCmdPairJoin:
            StartPairJoinL();
            break;
        case EWhminiCmdSetDeviceName:
            EditDeviceNameL();
            break;
        case EWhminiCmdToggleChat:
            ToggleChatL();
            break;
        case EWhminiCmdChatWrite:
            WriteChatL();
            break;
        case EWhminiCmdChatRetry:
            RetryChat();
            break;
        case EWhminiCmdChatCancel:
            CancelChat();
            break;
        case EWhminiCmdChatForget:
            ForgetChatL();
            break;
        case EAknSoftkeyBack:
            CloseChat();
            break;
        case EAknSoftkeyExit:
            ExitL(ETrue);
            break;
        case EEikCmdExit:
            /* The red key, if we are in front; the phone, short of memory or
             * switching off, if not. The red key leaves a chat open. */
            if (iForeground && iRoom)
                {
                TApaTask task(iEikonEnv->WsSession());
                task.SetWgId(iCoeEnv->RootWin().Identifier());
                task.SendToBackground();
                break;
                }
            ExitL(iForeground);
            break;
        default:
            if (aCommand >= EWhminiCmdPairedSendBase &&
                aCommand < EWhminiCmdPairedSendBase + KMaxPairs)
                StartPairedSendL(aCommand - EWhminiCmdPairedSendBase);
            else if (aCommand >= EWhminiCmdPairedReceiveBase &&
                     aCommand < EWhminiCmdPairedReceiveBase + KMaxPairs)
                StartPairedReceiveL(aCommand - EWhminiCmdPairedReceiveBase);
            else if (aCommand >= EWhminiCmdPairedRemoveBase &&
                     aCommand < EWhminiCmdPairedRemoveBase + KMaxPairs)
                RemovePairL(aCommand - EWhminiCmdPairedRemoveBase);
            else if (aCommand >= EWhminiCmdPairedRenameBase &&
                     aCommand < EWhminiCmdPairedRenameBase + KMaxPairs)
                RenamePairL(aCommand - EWhminiCmdPairedRenameBase);
            else if (aCommand >= EWhminiCmdPairedChatBase &&
                     aCommand < EWhminiCmdPairedChatBase + KMaxPairs)
                StartChatL(aCommand - EWhminiCmdPairedChatBase);
            break;
        }
    }

/* --- chat ----------------------------------------------------------------
 *
 * A chat is one long job: the worker runs it (RunChatJob in whminiengine.cpp)
 * from when it is opened until it is closed, and what is said is kept in a
 * TWhminiRoom that both threads use. So nothing else can be sent or received
 * while a chat is open. It is on screen as long as it is open, but the
 * application may be in the background. */

/* Every text too long for a note goes through here. The dialog is Avkon's own
 * resource, not one of ours, because it must have a heading: when it opens,
 * CAknMessageQueryDialog uses its heading line without checking that there is
 * one, and a resource without it ends the application with KERN-EXEC 3. */
void CWhminiAppUi::ShowTextL(const TDesC& aHeading, const TDesC& aText)
    {
    HBufC* text = aText.AllocLC();
    CAknMessageQueryDialog* dlg = CAknMessageQueryDialog::NewL(*text);
    dlg->PrepareLC(R_AVKON_MESSAGE_QUERY_DIALOG);
    /* There is nothing to choose, only to read. */
    dlg->ButtonGroupContainer().MakeCommandVisible(EAknSoftkeyCancel, EFalse);
    dlg->QueryHeading()->SetTextL(aHeading);
    dlg->RunLD();
    CleanupStack::PopAndDestroy(text);
    }

TBool CWhminiAppUi::AskL(const TDesC& aQuestion)
    {
    CAknQueryDialog* dlg = CAknQueryDialog::NewL();
    CleanupStack::PushL(dlg);
    dlg->SetPromptL(aQuestion);
    CleanupStack::Pop(dlg);
    return dlg->ExecuteLD(R_WHMINI_CONFIRM_QUERY) != 0;
    }

/* The words are the other apps', settings.chat and chat in
 * packages/core/src/i18n/en.json, but for what is different here. */
_LIT(KChatWarnings,
    "Before you switch on chat\n\n"
    "Both of you need the chat open. A message waits two minutes for the "
    "other device, then tells you it was not delivered. Do not rely on it for "
    "anything urgent.\n\n"
    "Nothing is saved. The conversation is gone when PortalGems closes. The "
    "phone can close an application when it runs out of memory, and the "
    "conversation goes with it.\n\n"
    "The other person can keep what you write. They can copy it or take a "
    "photo of the screen.\n\n"
    "Anyone who can use your unlocked phone can chat as you. If you lose a "
    "device, remove its pairing on the other one.\n\n"
    "The connection server cannot read your messages. It can see that two "
    "internet addresses are in contact, and when.");

_LIT(KChatPublicServer,
    "Chat is not available on the public server. Volunteers run it for file "
    "transfers, and we do not want to overload it. Choose the PortalGems "
    "server or your own: Options > Settings > Server.");

_LIT(KChatOldPairing,
    "This pairing was made with an older version of PortalGems and cannot be "
    "used to chat. Update PortalGems on both devices, remove the pairing on "
    "both, and pair them again.");

/* What it does and does not do comes first, once. */
TBool CWhminiAppUi::SwitchOnChatL()
    {
    ShowTextL(_L("Chat"), KChatWarnings);
    if (!AskL(_L("Switch on chat?"))) return EFalse;
    iSettings.iChat = 1;
    WhminiSaveSettings(iSettings);
    return ETrue;
    }

void CWhminiAppUi::ToggleChatL()
    {
    if (ChatIsBusyL()) return;
    if (iSettings.iChat)
        {
        if (HoldsConversation() &&
            !AskL(_L("Switch off chat? Your conversations will be forgotten."))) return;
        iSettings.iChat = 0;
        WhminiSaveSettings(iSettings);
        DropRooms();
        CAknInformationNote* note = new (ELeave) CAknInformationNote(ETrue);
        note->ExecuteLD(_L("Chat is off"));
        return;
        }
    if (WhminiIsPublicServer(iSettings))
        {
        ShowTextL(_L("Chat"), KChatPublicServer);
        return;
        }
    if (!SwitchOnChatL()) return;
    CAknInformationNote* note = new (ELeave) CAknInformationNote(ETrue);
    note->ExecuteLD(_L("Chat is on: Options > Chat with paired device"));
    }

/* A chat that was closed a moment ago still has its conversation in use. */
TBool CWhminiAppUi::ChatIsBusyL()
    {
    if (!iWorkerRunning || iJob.iKind != EJobKindChat) return EFalse;
    CAknInformationNote* note = new (ELeave) CAknInformationNote(ETrue);
    note->ExecuteLD(_L("The chat is still closing. Try again in a moment."));
    return ETrue;
    }

TBool CWhminiAppUi::HoldsConversation() const
    {
    for (TInt i = 0; i < KMaxPairs; i++)
        if (iRooms[i] && iRooms[i]->iLog.count > 0) return ETrue;
    return EFalse;
    }

/* Only with no chat running, which ChatIsBusyL has made sure of. */
void CWhminiAppUi::DropRooms()
    {
    for (TInt i = 0; i < KMaxPairs; i++)
        {
        delete iRooms[i];
        iRooms[i] = NULL;
        }
    }

void CWhminiAppUi::DropRoomOf(TUint aId)
    {
    for (TInt i = 0; aId != 0 && i < KMaxPairs; i++)
        {
        if (!iRooms[i] || iRooms[i]->iId != aId) continue;
        delete iRooms[i];
        iRooms[i] = NULL;
        }
    }

/* The conversation with this device, a new one if there is none. */
TWhminiRoom* CWhminiAppUi::RoomForL(const TWhminiPair& aPair)
    {
    TWhminiRoom* room = NULL;
    TInt i, empty = -1;
    for (i = 0; i < KMaxPairs; i++)
        {
        if (!iRooms[i]) { if (empty < 0) empty = i; }
        else if (iRooms[i]->iId == aPair.iId) room = iRooms[i];
        }
    if (!room)
        {
        /* As many as there can be pairings, and one that is removed takes
         * its conversation along. */
        User::LeaveIfError(empty);
        room = new (ELeave) TWhminiRoom;
        Mem::FillZ(room, sizeof(*room));
        room->iId = aPair.iId;
        iRooms[empty] = room;
        }
    room->iFirst = TPtrC8((const TUint8*)aPair.iRole) == _L8("first");
    room->iPeerMaxText = aPair.iMaxText;
    CopyToJobName(room->iPeerName, sizeof(room->iPeerName), WhminiPairLabel(aPair));
    return room;
    }

void CWhminiAppUi::StartChatL(TInt aIndex)
    {
    if (!PrepareJobL()) return;
    if (WhminiIsPublicServer(iSettings))
        {
        ShowTextL(_L("Chat"), KChatPublicServer);
        return;
        }
    if (!iSettings.iChat && !SwitchOnChatL()) return;

    TWhminiPair* pair = new (ELeave) TWhminiPair;
    CleanupStack::PushL(pair);
    User::LeaveIfError(WhminiPairWithId(aIndex, *pair));
    if (!WhminiCanChat(*pair))
        {
        CleanupStack::PopAndDestroy(pair);
        ShowTextL(_L("Chat"), KChatOldPairing);
        return;
        }
    iRoom = RoomForL(*pair);
    CleanupStack::PopAndDestroy(pair);

    TInt err = RunChat();
    if (err == KErrNone)
        {
        TRAP(err, ShowChatL());
        if (err == KErrNone) return;
        CloseChat();
        }
    iRoom = NULL;
    TBuf<64> msg;
    msg.Format(_L("Could not open the chat (%d)"), err);
    CAknErrorNote* note = new (ELeave) CAknErrorNote(ETrue);
    note->ExecuteLD(msg);
    }

/* Start the worker on iRoom. */
TInt CWhminiAppUi::RunChat()
    {
    iRoom->iOpen = 1;
    iRoom->iTrouble = 0;
    iRoom->iOutOfStep = 0;
    iChatArrived = iRoom->iArrived;
    iChatQuietTicks = 0;
    iChatClosingTicks = 0;
    iChatPaused = EFalse;
    iJob.iKind = EJobKindChat;
    iJob.iRoom = iRoom;
    iJob.iState = EJobChatting;
    TInt err = StartWorker();
    if (err != KErrNone) iJob.iState = EJobIdle;
    return err;
    }

/* The conversation takes the place of the status screen, and its own menu
 * and softkeys that of the application's. */
void CWhminiAppUi::ShowChatL()
    {
    CWhminiChatView* view = new (ELeave) CWhminiChatView;
    CleanupStack::PushL(view);
    view->SetMopParent(this);
    view->ConstructL(ClientRect(), iRoom, TCallBack(WriteChatCallBack, this));
    AddToStackL(view);
    CleanupStack::Pop(view);
    iChatView = view;
    iContainer->MakeVisible(EFalse);

    iEikonEnv->AppUiFactory()->MenuBar()->SetMenuTitleResourceId(R_WHMINI_CHAT_MENUBAR);
    Cba()->SetCommandSetL(R_AVKON_SOFTKEYS_OPTIONS_BACK);
    Cba()->DrawDeferred();
    /* Who it is, where S60 says such things. */
    CAknTitlePane* title = (CAknTitlePane*)StatusPane()->ControlL(TUid::Uid(EEikStatusPaneUidTitle));
    TBuf<40> name;
    Utf8ToDes(iRoom->iPeerName, name);
    title->SetTextL(name);
    }

static void ShowDefaultsL(CEikStatusPane* aPane, CEikButtonGroupContainer* aCba)
    {
    aCba->SetCommandSetL(R_AVKON_SOFTKEYS_OPTIONS_EXIT);
    aCba->DrawDeferred();
    ((CAknTitlePane*)aPane->ControlL(TUid::Uid(EEikStatusPaneUidTitle)))->SetTextToDefaultL();
    }

void CWhminiAppUi::LeaveChatView()
    {
    if (iChatView)
        {
        RemoveFromStack(iChatView);
        delete iChatView;
        iChatView = NULL;
        iContainer->MakeVisible(ETrue);
        iEikonEnv->AppUiFactory()->MenuBar()->SetMenuTitleResourceId(R_WHMINI_MENUBAR);
        TRAP_IGNORE(ShowDefaultsL(StatusPane(), Cba()));
        }
    iRoom = NULL;
    }

/* Close the chat that is open. What was still to be sent is not, and the
 * conversation stays. The worker needs a moment more; ChatTickL waits for
 * it. */
void CWhminiAppUi::CloseChat()
    {
    if (!iRoom) return;
    WhminiChatLock();
    wh_chatlog_stop(&iRoom->iLog);
    WhminiChatUnlock();
    iRoom->iOpen = 0;
    iChatPaused = EFalse;
    if (iWorkerRunning)
        {
        WhminiWakeWorker(iWorker);
        iChatClosingTicks = 1;
        }
    LeaveChatView();
    Refresh();
    }

/* Four times a second while a chat is open, and until its worker has ended. */
void CWhminiAppUi::ChatTickL()
    {
    if (iJob.iState == EJobDone || iJob.iState == EJobFailed)
        {
        /* It says so just before it lets go of the network, and the next one
         * may be started right away. */
        if (iWorker.ExitType() != EExitPending) ChatEndedL();
        return;
        }
    if (iChatClosingTicks > 0 && ++iChatClosingTicks == KChatCloseTicks)
        WhminiCancelWorker(iWorker);
    if (!iRoom || !iChatView) return;

    /* Any change is a message, or something that happened to one. */
    iChatQuietTicks++;
    if (iChatView->UpdateL()) iChatQuietTicks = 0;

    if (iChatArrived != iRoom->iArrived)
        {
        iChatArrived = iRoom->iArrived;
        /* That there is one, not who from or what: anyone may be looking. */
        if (!iForeground || User::InactivityTime().Int() >= KNotLookingSeconds)
            {
            CAknGlobalNote* note = CAknGlobalNote::NewLC();
            note->ShowNoteL(EAknGlobalInformationNote, _L("PortalGems: new message"));
            CleanupStack::PopAndDestroy(note);
            }
        }
    if (!iForeground && !iChatPaused && iChatQuietTicks > KChatBackgroundTicks)
        {
        /* It asks the server every half minute, which costs battery. */
        iChatPaused = ETrue;
        WhminiChatLock();
        wh_chatlog_stop(&iRoom->iLog);
        WhminiChatUnlock();
        iRoom->iOpen = 0;
        iChatClosingTicks = 1;
        WhminiWakeWorker(iWorker);
        }
    }

/* The worker is through: the chat was closed, or left alone - or something
 * went wrong, and then the status screen says what. */
void CWhminiAppUi::ChatEndedL()
    {
    TBool failed = (iJob.iState == EJobFailed);

    iTimer->Cancel();
    iWorker.Close();
    iWorkerRunning = EFalse;
    iChatClosingTicks = 0;
    if (iRoom && iChatPaused && !failed)
        {
        iJob.iState = EJobIdle;
        if (iForeground) User::LeaveIfError(RunChat());
        return;
        }
    if (iRoom) CloseChat();
    if (!failed || iJob.iMessage[0] == '\0') iJob.iState = EJobIdle;
    iJob.iKind = EJobKindReceive;
    Refresh();
    }

void CWhminiAppUi::HandleForegroundEventL(TBool aForeground)
    {
    CAknAppUi::HandleForegroundEventL(aForeground);
    iForeground = aForeground;
    iChatQuietTicks = 0;
    /* If its worker is still ending, ChatEndedL starts it again. */
    if (aForeground && iRoom && iChatPaused && !iWorkerRunning)
        User::LeaveIfError(RunChat());
    }

/* The screen was turned, or its layout changed. */
void CWhminiAppUi::HandleResourceChangeL(TInt aType)
    {
    CAknAppUi::HandleResourceChangeL(aType);
    if (aType != KEikDynamicLayoutVariantSwitch) return;
    if (iContainer) iContainer->SetRect(ClientRect());
    if (iChatView)
        {
        iChatView->SetRect(ClientRect());
        iChatView->DrawDeferred();
        }
    }

TInt CWhminiAppUi::WriteChatCallBack(TAny* aSelf)
    {
    TRAP_IGNORE(((CWhminiAppUi*)aSelf)->WriteChatL());
    return 0;
    }

/* Write a message, in the editor every other message on this phone is
 * written in. One that cannot be sent comes back to be shortened. */
void CWhminiAppUi::WriteChatL()
    {
    HBufC* text = HBufC::NewLC(KMaxMessageChars);
    HBufC8* utf8 = HBufC8::NewLC(3 * KMaxMessageChars + 1);
    HBufC8* clean = HBufC8::NewLC(3 * KMaxMessageChars + 1);
    TPtr typed = text->Des();

    while (iRoom)
        {
        CAknTextQueryDialog* dlg = CAknTextQueryDialog::NewL(typed);
        dlg->SetPredictiveTextInputPermitted(ETrue);
        if (!dlg->ExecuteLD(R_WHMINI_TEXT_QUERY)) break;
        /* The chat may have ended while that was on screen. */
        if (!iRoom) break;

        TPtr8 bytes = utf8->Des();
        TInt rc = WH_CHAT_TYPED_TOO_LONG;
        if (CnvUtfConverter::ConvertFromUnicodeToUtf8(bytes, typed) == 0)
            {
            rc = wh_chat_check_typed((const char*)bytes.PtrZ(), iRoom->iPeerMaxText,
                                     (char*)clean->Des().Ptr(), 3 * KMaxMessageChars + 1);
            }
        if (rc == WH_CHAT_TYPED_EMPTY) break;
        if (rc == WH_CHAT_TYPED_OK)
            {
            char id[WH_CHAT_ID_LEN + 1];
            wh_chat_new_id(id);
            WhminiChatLock();
            rc = wh_chatlog_typed(&iRoom->iLog, id, (const char*)clean->Ptr(),
                                  wh_net_unix_time());
            WhminiChatUnlock();
            if (rc == 0)
                {
                if (iWorkerRunning) WhminiWakeWorker(iWorker);
                iChatView->UpdateL();
                iChatView->ShowEnd();
                break;
                }
            CAknInformationNote* full = new (ELeave) CAknInformationNote(ETrue);
            full->ExecuteLD(_L("Too many messages are waiting"));
            continue;
            }
        TBuf<40> name;
        TBuf<128> msg;
        Utf8ToDes(iRoom->iPeerName, name);
        msg.Format(_L("This is too long for %S. Shorten it or send it in parts."), &name);
        CAknInformationNote* note = new (ELeave) CAknInformationNote(ETrue);
        note->ExecuteLD(msg);
        }
    CleanupStack::PopAndDestroy(3, text);
    }

/* Every message that failed, in the order they are in. */
void CWhminiAppUi::RetryChat()
    {
    TInt i, left = 0;
    if (!iRoom) return;
    WhminiChatLock();
    wh_chatlog& log = iRoom->iLog;
    for (i = 0; i < log.count; i++) if (log.e[i].status == WH_CHAT_FAILED) left++;
    while (left-- > 0)
        {
        /* Each goes to the end, so the first that is left is the next. */
        char id[WH_CHAT_ID_LEN + 1];
        for (i = 0; i < log.count && log.e[i].status != WH_CHAT_FAILED; i++) { }
        if (i == log.count) break;
        CopyToJobName(id, sizeof(id), log.e[i].id);
        wh_chatlog_retry(&log, id, wh_net_unix_time());
        }
    WhminiChatUnlock();
    if (iWorkerRunning) WhminiWakeWorker(iWorker);
    if (iChatView) iChatView->ShowEnd();
    }

void CWhminiAppUi::CancelChat()
    {
    if (!iRoom) return;
    WhminiChatLock();
    wh_chatlog_stop(&iRoom->iLog);
    WhminiChatUnlock();
    if (iWorkerRunning) WhminiWakeWorker(iWorker);
    }

void CWhminiAppUi::ForgetChatL()
    {
    TBuf<40> name;
    TBuf<128> prompt;
    if (!iRoom) return;
    Utf8ToDes(iRoom->iPeerName, name);
    prompt.Format(_L("Forget this conversation? This clears only your side; %S keeps theirs."),
                  &name);
    if (!AskL(prompt) || !iRoom) return;
    WhminiChatLock();
    wh_chatlog_clear(&iRoom->iLog);
    WhminiChatUnlock();
    if (iWorkerRunning) WhminiWakeWorker(iWorker);
    }

/* `aAsk`: the user did this, so there is somebody to answer. */
void CWhminiAppUi::ExitL(TBool aAsk)
    {
    if (aAsk && HoldsConversation() &&
        !AskL(_L("Close PortalGems? Your conversations are not saved and will be forgotten.")))
        return;
    if (iWorkerRunning && iJob.iKind == EJobKindChat)
        {
        /* Give the server back what the chat has claimed, if that does not
         * take long. */
        TInt i;
        if (iRoom) iRoom->iOpen = 0;
        WhminiWakeWorker(iWorker);
        for (i = 0; i < 15 && iWorker.ExitType() == EExitPending; i++) User::After(100000);
        }
    Exit();
    }

/* --- boilerplate -------------------------------------------------------- */

class CWhminiDocument : public CAknDocument
    {
public:
    CWhminiDocument(CEikApplication& aApp) : CAknDocument(aApp) {}
private:
    CEikAppUi* CreateAppUiL() { return new (ELeave) CWhminiAppUi; }
    };

class CWhminiApplication : public CAknApplication
    {
private:
    CApaDocument* CreateDocumentL() { return new (ELeave) CWhminiDocument(*this); }
    TUid AppDllUid() const { return KUidWhminiApp; }
    };

LOCAL_C CApaApplication* NewApplication()
    {
    return new CWhminiApplication;
    }

GLDEF_C TInt E32Main()
    {
    return EikStart::RunApplication(NewApplication);
    }
