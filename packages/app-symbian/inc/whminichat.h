/* The screen of a chat: the conversation, wrapped and scrolled. It only
 * shows; what the user does goes through the application's commands. */
#ifndef WHMINICHAT_H
#define WHMINICHAT_H

#include <coecntrl.h>

#include "whmini.h"

/* UTF-8 from the wire or the pairings file, for the screen. A byte-wise
 * widening would split every accented character in a device name. */
void Utf8ToDes(const char* aUtf8, TDes& aOut);

class CWhminiChatView : public CCoeControl
    {
public:
    /* `aWrite` is called when the user presses the centre key. */
    void ConstructL(const TRect& aRect, TWhminiRoom* aRoom, const TCallBack& aWrite);
    ~CWhminiChatView();
    /* Show what has changed, if anything has. ETrue if so. */
    TBool UpdateL();
    /* Down to the newest message, now and as more arrive. */
    void ShowEnd();
    TKeyResponse OfferKeyEventL(const TKeyEvent& aKeyEvent, TEventCode aType);
private:
    enum TKind
        {
        EText = 0,      /* a message */
        EMine,          /* the line above one of ours */
        ETheirs,        /* and above one of theirs */
        ENotDelivered,
        ENote
        };
    /* One line on screen: a piece of iText. */
    struct TLine
        {
        TInt iStart;
        TInt iLength;
        TInt iKind;
        };
    void Draw(const TRect& aRect) const;
    void SizeChanged();
    void LayOutL();
    void LayOutLockedL();
    void AppendWrappedL(TInt aStart, TInt aKind);
    void AppendNoteL(const TDesC& aText, TInt aKind);
    void AppendEntryL(const wh_chat_entry& aEntry);
    const CFont* FontOf(TInt aKind) const;
    TInt LineHeight() const;
    TInt VisibleLines() const;
    void ScrollTo(TInt aTop);

    TWhminiRoom* iRoom;         /* not owned */
    TCallBack iWrite;
    TBuf<40> iName;
    HBufC* iText;
    CArrayFixSeg<TLine>* iLines;
    TInt iTop;                  /* the first line shown */
    TBool iAtEnd;
    /* What is on screen now. */
    TUint iVersion;
    TInt iTrouble;
    TInt iOutOfStep;
    };

#endif
