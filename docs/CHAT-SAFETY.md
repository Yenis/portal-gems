# Chat: the risks, and why messages are not inspected

Last updated: 2026-12-29

This page is for anyone who asks how the chat in PortalGems could be misused,
what limits that, and why nobody checks what is written in it. It was written
by the project, not by a lawyer, and it tries to be honest about what is left
open.

## What the chat is

- Text messages between two devices, up to 400 characters each. Paired devices
  can also send each other files, which is a separate part of the app.
- Only between devices that were paired first: one shows a code or a QR code,
  and the other enters or scans it. A code works once.
- There is no way to look for people, no list of users, no invitations, no
  groups and nothing public.
- Off until it is switched on in Settings.
- No conversation is stored, on the devices or on a server. A message is handed over
  while both devices have the chat open, or it is not delivered.
- Free, without accounts, advertising or statistics.

How it works is described in the app under "How chat works", and what a server
can see in [PRIVACY.md](../PRIVACY.md).

## What could go wrong

| Risk | What limits it | What is left |
|---|---|---|
| Someone sends illegal content | Text only in the chat; one recipient, who has paired with the sender; nothing can be published or passed to many | Two people who agree to it can exchange anything, as over any private channel, and files outside the chat. We would not know |
| A stranger makes contact with a child or another vulnerable person | Strangers cannot find or write to anyone. Pairing takes a code that has to be passed on in some other way | Someone who has gained trust elsewhere can ask for a pairing. The app does not know anyone's age |
| Harassment or threats | "Remove this device" is in the chat's own menu (on the Nokia, in the main menu) and ends contact at once. Writing again takes a new pairing, which the other person has to agree to | What was said is not saved, so there is no record unless the person makes one |
| Fraud | No unknown senders, no links that open, no payments | Deceit between people who have paired |
| Someone else uses the device or a copy of the pairing | The secret behind a pairing keeps changing, so a stolen copy stops working; a lost device can be removed on the other one | Whoever holds the unlocked device can write as its owner |
| The server is misused, or taken over | It never holds a key, a name or a conversation | It could refuse to work, or note which addresses are in contact and when |

Overall we consider the risk low compared with other messengers. The reasons
are that nobody can be contacted who has not agreed to it with the device in
hand, and that nothing can reach more than one person. The largest risk that
remains is that two people use a private channel for something illegal, and that
nobody outside can see it.

## Why messages cannot be inspected

For every message the two devices agree on a new key, encrypt the message with
it, and throw it away. The server passes on the encrypted message. It has no
key and cannot get one, so neither the person who runs the server nor anyone
who demands access to it can read, filter or scan what passes through.

That would only change in one of two ways, and we do neither:

- **A key for a third party.** Whoever obtained it could read everyone's
  messages. It would make every user less safe because of a few.
- **Scanning on the device before a message is encrypted.** The app would then
  work against the person who uses it, and would have to report to someone what
  it found. It would not work against those it is aimed at either: the source
  code is public, and anyone can build the app without the scan.

## What is done instead

- The limits above are part of the design: no strangers, no groups, nothing
  public, nothing stored.
- Removing a device is a block. It is in the chat's own menu (on the Nokia, in
  the main menu) and takes effect at once.
- Before chat is switched on, the app says what it does not protect against.
- [TERMS.md](../TERMS.md) says what PortalGems must not be used for.
- The code and the design are public and can be checked.

There is no button to report a message. We could not verify a report, and there
is no account to act against. Someone who is threatened or harmed is better
served by the police, with a copy or a photograph of the conversation.

<!-- TODO: a private contact for complaints and legal requests
     (docs/BACKLOG.md), named here and in TERMS.md. -->

## If an authority asks for data

There is none to hand over about a conversation. The PortalGems server knows
an internet address only while it is connected, and holds an encrypted message
only until it is picked up or expires. It keeps no log of either. The company
that hosts the server may keep network records of its own.

## When this page is reviewed

Before anything is added that would change the answers above: pictures or
files inside the chat, more than two people, any way to find people, stored
history, or anything that has to be paid for. And whenever a law that applies
to the project calls for it.
