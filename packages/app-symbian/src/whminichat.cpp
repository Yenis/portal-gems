#include <coemain.h>
#include <eikenv.h>
#include <aknutils.h>
#include <avkon.hrh>
#include <e32keys.h>
#include <utf.h>

#include "whminichat.h"

const TInt KMargin = 4;
const TInt KScrollBarWidth = 3;
/* Room for the line above a message, the longest being a name and
 * KUnanswered. */
const TInt KMaxHead = 160;
/* Room for the notes around the messages. */
const TInt KNotesRoom = 700;

_LIT(KBothOpen, "Messages arrive only while both of you have this chat open.");
_LIT(KEmpty, "No messages yet. Press the centre key, or Options > Write a message.");
_LIT(KTrouble, "The connection server is not answering. Messages cannot arrive until "
               "it does; the chat keeps trying.");
_LIT(KPairAgain, "These two devices no longer recognize each other's pairing. Remove the "
                 "pairing on both devices and pair them again.");

void Utf8ToDes(const char* aUtf8, TDes& aOut)
    {
    TPtrC8 in((const TUint8*)aUtf8);
    if (CnvUtfConverter::ConvertToUnicodeFromUtf8(aOut, in) < 0)
        aOut.Copy(in.Left(aOut.MaxLength()));
    }

void CWhminiChatView::ConstructL(const TRect& aRect, TWhminiRoom* aRoom,
                                 const TCallBack& aWrite)
    {
    iRoom = aRoom;
    iWrite = aWrite;
    iAtEnd = ETrue;
    Utf8ToDes(aRoom->iPeerName, iName);
    iLines = new (ELeave) CArrayFixSeg<TLine>(64);
    CreateWindowL();
    SetRect(aRect);
    LayOutL();
    ActivateL();
    }

CWhminiChatView::~CWhminiChatView()
    {
    delete iLines;
    delete iText;
    }

/* --- what is shown ------------------------------------------------------- */

const CFont* CWhminiChatView::FontOf(TInt aKind) const
    {
    return AknLayoutUtils::FontFromId(aKind == EText ? EAknLogicalFontPrimarySmallFont
                                                     : EAknLogicalFontSecondaryFont);
    }

TInt CWhminiChatView::LineHeight() const
    {
    return Max(FontOf(EText)->HeightInPixels(), FontOf(ENote)->HeightInPixels()) + 3;
    }

TInt CWhminiChatView::VisibleLines() const
    {
    return Max(1, (Rect().Height() - 2) / LineHeight());
    }

/* Cut the text from `aStart` to the end of iText into lines that fit. */
void CWhminiChatView::AppendWrappedL(TInt aStart, TInt aKind)
    {
    const CFont* font = FontOf(aKind);
    TInt width = Max(20, Rect().Width() - 2 * KMargin - KScrollBarWidth);
    TInt at = aStart;
    TInt end = iText->Length();

    while (at < end)
        {
        TPtrC rest = iText->Mid(at, end - at);
        TInt stop = rest.Locate('\n');
        TPtrC line = stop < 0 ? rest : rest.Left(stop);
        TInt fits = font->TextCount(line, width);
        TInt next;

        if (fits >= line.Length())
            {
            fits = line.Length();
            next = at + fits + (stop < 0 ? 0 : 1);
            }
        else
            {
            /* At the last blank that fits, or in the middle of a word that
             * is longer than the line. */
            TInt blank = fits;
            while (blank > 0 && line[blank] != ' ') blank--;
            if (blank > 0)
                {
                fits = blank;
                next = at + blank + 1;
                }
            else
                {
                if (fits < 1) fits = 1;
                /* Not between the two halves of one character. */
                if (fits < line.Length() && (line[fits] & 0xfc00) == 0xdc00)
                    fits += (fits > 1) ? -1 : 1;
                next = at + fits;
                }
            }
        TLine shown;
        shown.iStart = at;
        shown.iLength = fits;
        shown.iKind = aKind;
        iLines->AppendL(shown);
        at = next;
        }
    }

void CWhminiChatView::AppendNoteL(const TDesC& aText, TInt aKind)
    {
    TPtr text = iText->Des();
    TInt start = text.Length();
    if (start + aText.Length() > text.MaxLength()) return;
    text.Append(aText);
    AppendWrappedL(start, aKind);
    }

void CWhminiChatView::AppendEntryL(const wh_chat_entry& aEntry)
    {
    TBuf<KMaxHead> head;
    TInt kind = EMine;

    /* This phone's own clock and time zone. */
    TTime at(TDateTime(1970, EJanuary, 0, 0, 0, 0, 0));
    at += TTimeIntervalSeconds((TInt)aEntry.at);
    at += User::UTCOffset();
    TDateTime when = at.DateTime();
    if (aEntry.status == WH_CHAT_THEIRS)
        {
        kind = ETheirs;
        head.Format(_L("%S  %02d:%02d"), &iName, when.Hour(), when.Minute());
        }
    else
        {
        head.Format(_L("Me  %02d:%02d - "), when.Hour(), when.Minute());
        switch (aEntry.status)
            {
            case WH_CHAT_QUEUED:
                head.Append(_L("waiting for the message before it"));
                break;
            case WH_CHAT_SENDING:
                head.AppendFormat(_L("waiting for %S..."), &iName);
                break;
            case WH_CHAT_SENT:
                head.Append(_L("sent"));
                break;
            default:
                kind = ENotDelivered;
                if (aEntry.failure == WH_CHAT_UNANSWERED)
                    head.AppendFormat(_L("not delivered. %S did not pick it up within two minutes."),
                                      &iName);
                else if (aEntry.failure == WH_CHAT_OUT_OF_STEP)
                    head.Append(_L("not delivered. The two devices have to be paired again."));
                else if (aEntry.failure == WH_CHAT_CANCELLED)
                    head.Append(_L("cancelled"));
                else
                    head.Append(_L("not delivered. Check your connection and try again."));
                break;
            }
        }
    AppendNoteL(head, kind);

    {
    TPtr text = iText->Des();
    TInt start = text.Length();
    TPtrC8 utf8((const TUint8*)aEntry.text);
    if (start + utf8.Length() > text.MaxLength()) return;
    /* What is left of the buffer, as a descriptor of its own: a character is
     * never more UTF-16 units than it is bytes, so it fits. */
    TPtr rest((TUint16*)text.Ptr() + start, 0, text.MaxLength() - start);
    if (CnvUtfConverter::ConvertToUnicodeFromUtf8(rest, utf8) < 0) rest.Zero();
    text.SetLength(start + rest.Length());
    AppendWrappedL(start, EText);
    }
    }

/* With the conversation locked. */
void CWhminiChatView::LayOutLockedL()
    {
    const wh_chatlog& log = iRoom->iLog;
    TInt room = KNotesRoom;
    TInt i;

    for (i = 0; i < log.count; i++)
        room += KMaxHead + User::StringLength((const TUint8*)log.e[i].text);

    iLines->Reset();
    delete iText;
    iText = NULL;
    iText = HBufC::NewL(room);

    AppendNoteL(KBothOpen, ENote);
    if (log.dropped_older)
        {
        TBuf<80> dropped;
        dropped.Format(_L("Older messages are gone. This phone keeps the last %d."),
                       WH_CHATLOG_KEEPS);
        AppendNoteL(dropped, ENote);
        }
    for (i = 0; i < log.count; i++) AppendEntryL(log.e[i]);
    if (log.count == 0) AppendNoteL(KEmpty, ENote);
    if (iRoom->iOutOfStep) AppendNoteL(KPairAgain, ENotDelivered);
    else if (iRoom->iTrouble) AppendNoteL(KTrouble, ENotDelivered);

    iVersion = log.version;
    iTrouble = iRoom->iTrouble;
    iOutOfStep = iRoom->iOutOfStep;
    }

void CWhminiChatView::LayOutL()
    {
    WhminiChatLock();
    TRAPD(err, LayOutLockedL());
    WhminiChatUnlock();
    /* Not enough memory: show what there is rather than nothing, and try
     * again with the next change. */
    if (err != KErrNone && !iText) iLines->Reset();
    ScrollTo(iAtEnd ? iLines->Count() : iTop);
    User::LeaveIfError(err);
    }

TBool CWhminiChatView::UpdateL()
    {
    /* A word each, so there is no need for the lock to look. */
    if (iVersion == iRoom->iLog.version && iTrouble == iRoom->iTrouble &&
        iOutOfStep == iRoom->iOutOfStep) return EFalse;
    LayOutL();
    DrawDeferred();
    return ETrue;
    }

void CWhminiChatView::SizeChanged()
    {
    if (iText) TRAP_IGNORE(LayOutL());
    }

/* --- scrolling ------------------------------------------------------------ */

void CWhminiChatView::ScrollTo(TInt aTop)
    {
    TInt last = Max(0, iLines->Count() - VisibleLines());
    iTop = Max(0, Min(aTop, last));
    iAtEnd = (iTop == last);
    }

void CWhminiChatView::ShowEnd()
    {
    ScrollTo(iLines->Count());
    DrawDeferred();
    }

TKeyResponse CWhminiChatView::OfferKeyEventL(const TKeyEvent& aKeyEvent, TEventCode aType)
    {
    if (aType != EEventKey) return EKeyWasNotConsumed;
    TInt step = Max(1, VisibleLines() / 2);
    switch (aKeyEvent.iCode)
        {
        case EKeyUpArrow:
            ScrollTo(iTop - step);
            break;
        case EKeyDownArrow:
            ScrollTo(iTop + step);
            break;
        case EKeyPageUp:
            ScrollTo(iTop - VisibleLines());
            break;
        case EKeyPageDown:
            ScrollTo(iTop + VisibleLines());
            break;
        case EKeyDevice3:       /* the centre key */
        case EKeyEnter:
            iWrite.CallBack();
            return EKeyWasConsumed;
        default:
            return EKeyWasNotConsumed;
        }
    DrawDeferred();
    return EKeyWasConsumed;
    }

/* --- drawing --------------------------------------------------------------- */

void CWhminiChatView::Draw(const TRect& /*aRect*/) const
    {
    CWindowGc& gc = SystemGc();
    TRect all = Rect();
    TInt height = LineHeight();
    TInt shown = VisibleLines();
    TInt y = all.iTl.iY;
    TInt i;

    gc.SetPenStyle(CGraphicsContext::ENullPen);
    gc.SetBrushStyle(CGraphicsContext::ESolidBrush);
    gc.SetBrushColor(KRgbWhite);
    gc.DrawRect(all);

    gc.SetBrushStyle(CGraphicsContext::ENullBrush);
    gc.SetPenStyle(CGraphicsContext::ESolidPen);
    for (i = iTop; iText && i < iLines->Count() && i < iTop + shown; i++)
        {
        const TLine& line = (*iLines)[i];
        const CFont* font = FontOf(line.iKind);
        switch (line.iKind)
            {
            case EText:         gc.SetPenColor(KRgbBlack); break;
            case EMine:         gc.SetPenColor(TRgb(0x20, 0x50, 0xb0)); break;
            case ETheirs:       gc.SetPenColor(TRgb(0x10, 0x70, 0x30)); break;
            case ENotDelivered: gc.SetPenColor(TRgb(0xb0, 0x20, 0x20)); break;
            default:            gc.SetPenColor(TRgb(0x60, 0x60, 0x60)); break;
            }
        gc.UseFont(font);
        gc.DrawText(iText->Mid(line.iStart, line.iLength),
                    TPoint(all.iTl.iX + KMargin, y + 1 + font->AscentInPixels()));
        gc.DiscardFont();
        y += height;
        }

    /* Where in the conversation this is, if it does not all fit. */
    if (iLines->Count() > shown)
        {
        TInt track = all.Height();
        TInt thumb = Max(8, track * shown / iLines->Count());
        TInt top = (track - thumb) * iTop / (iLines->Count() - shown);
        gc.SetPenStyle(CGraphicsContext::ENullPen);
        gc.SetBrushStyle(CGraphicsContext::ESolidBrush);
        gc.SetBrushColor(TRgb(0xa0, 0xa0, 0xa0));
        gc.DrawRect(TRect(TPoint(all.iBr.iX - KScrollBarWidth, all.iTl.iY + top),
                          TSize(KScrollBarWidth, thumb)));
        }
    }
