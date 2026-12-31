#!/usr/bin/env python3
"""Two Ubuntu Touch apps pair and send each other things without a code, by
tapping: both ways to pair, the row of a device on the home page, and what is
said when the other one does not come. After every exchange both hold the same
new secret, and nothing is left open.

    cd native/wormhole-core && cargo build --example dev_mailbox
    cd packages/app-ubuntu-touch && node js/build.mjs && tools/dev.sh computer
    python3 scripts/ubuntu-touch-pairing-smoke.py            a bit over a minute
    python3 scripts/ubuntu-touch-pairing-smoke.py <folder>   and pictures in there

Most of that is waiting for a device that never comes.
"""

import json
import os
import time

from smokeapps import Failed, UbuntuTouch
from tapruns import play, tree

ENTRY = 'Enter the code from the other device'


def state(app):
    return json.loads(app.ask('now', '^NOW:')[4:])


def two(run, **more):
    return (run.app('a', **{'pg-device-name': 'Ana', **more}),
            run.app('b', **{'pg-device-name': 'Berta', **more}))


def pair(run, a, b):
    a.tap('Pair a new device')
    a.tap('Pair using a code')
    a.sees('Waiting for the other device to enter the code')
    code = state(a)['code']
    a.picture('pair-code')
    b.tap('Pair a new device')
    b.picture('pair-menu')
    b.write(ENTRY, code)
    b.tap('Pair')
    a.sees('Paired with Berta!', 30)
    b.sees('Paired with Ana!', 30)
    return in_step(run)


def in_step(run, before=None):
    """Both hold the same secrets, and other ones than `before`."""
    a, b = (UbuntuTouch.secrets(run.path(app)) for app in ('a', 'b'))
    if a != b or a == before:
        raise Failed(f'secrets of a {a}, of b {b}, before {before}')
    return a


def stored(run, app):
    with open(UbuntuTouch.pairs(run.path(app))) as f:
        return json.load(f)


def pick(app, *names):
    app.tap('Pictures')
    for name in names:
        app.tick(name)
    app.tap('Send')


def by_code(run):
    a, b = two(run)
    before = pair(run, a, b)
    b.write('Ana', 'Casa')
    b.sees('Paired with Casa!')
    b.picture('pair-done')
    run.ok('paired with a code')

    # The first transfer, straight from there.
    a.tap('Send a file to Berta')
    a.sees('Send to Berta')
    pick(a, 'playa 2.png')
    a.sees('on Berta, open PortalGems and tap Receive')
    a.picture('paired-send')
    b.tap('Receive from Casa')
    b.sees('playa 2.png', 30)
    b.tap('Accept')
    b.sees('Saved to Downloads as playa 2.png', 30)
    a.sees('File sent successfully', 30)
    pictures = tree(run.path('a', 'Pictures'))
    run.got({'playa 2.png': pictures['playa 2.png']})
    before = in_step(run, before)
    run.ok('a file, and the secrets move on')
    for app in (a, b):
        app.tap('Done')

    if not b.shows('Casa'):
        raise Failed('the name it was given is not on the home page')
    a.tap('Berta')
    a.picture('home-device')
    a.tap('Send message')
    a.write('Write something\u2026', '\u00bfQu\u00e9 tal? \U0001f48e')
    a.tap('Send message')
    b.tap('Receive')
    b.sees('Message received', 30)
    if state(b)['message'] != '\u00bfQu\u00e9 tal? \U0001f48e':
        raise Failed('another message arrived')
    a.sees('Message sent.', 30)
    before = in_step(run, before)
    run.ok('a message')
    for app in (a, b):
        app.tap('Done')

    # The other way, several things; the receiver looks first.
    run.put('b', 'Pictures/uno.txt', 1000)
    run.put('b', 'Pictures/caja/dos.txt', 2000)
    a.tap('Receive')
    a.sees('Looking for a transfer from Berta')
    b.tap('Send')
    pick(b, 'uno.txt', 'caja')
    a.sees('1 file and 1 folder', 40)
    a.tap('Decline')
    b.sees('declined or cancelled', 30)
    a.tap('Done')
    run.ok('declined')
    b.tap('Try again')
    b.sees('on Casa, open PortalGems')
    a.tap('Receive')
    a.sees('1 file and 1 folder', 40)
    a.tap('Accept')
    a.sees('1 file and 1 folder saved to Downloads', 30)
    b.sees('1 file and 1 folder sent', 30)
    if tree(run.path('a', 'Downloads')) != tree(run.path('b', 'Pictures')):
        raise Failed('not what was sent')
    before = in_step(run, before)
    run.ok('and taken the second time, several things')
    for app in (a, b):
        app.tap('Done')

    # A send that was cancelled has used up its code: the next takes another.
    a.tap('Send')
    pick(a, 'playa 1.png')
    a.sees('on Berta, open')
    a.tap('Cancel')
    a.sees('Transfer cancelled')
    a.tap('Try again')
    a.sees('on Berta, open')
    b.tap('Receive')
    b.sees('playa 1.png', 40)
    b.command('back')
    a.sees('declined or cancelled', 30)
    run.ok('cancelled and sent again, and an offer left without an answer')
    a.tap('Done')


def by_text(run):
    a, b = two(run)
    a.tap('Pair a new device')
    a.tap('Show a QR code')
    a.sees('Scan this QR code')
    a.picture('pair-qr')
    a.tap('Copy pairing code')
    text = a.ask('copied', '^COPIED:')[7:]
    if text != state(a)['invitation'] or not text.startswith('PGPAIR2:'):
        raise Failed(f'copied: {text[:12]}')
    b.tap('Pair a new device')
    b.write(ENTRY, text)
    b.tap('Pair')
    a.sees('Paired with Berta!', 30)
    b.sees('Paired with Ana!', 30)
    first = in_step(run)
    run.ok('paired with the text of the QR code')
    b.write('Ana', 'Casa')
    for app in (a, b):
        app.tap('Done')

    # The same two again: only the user can say that it is the same device.
    a.tap('Pair a new device')
    a.tap('Pair using a code')
    a.sees('Waiting for the other device to enter')
    b.tap('Pair a new device')
    b.write(ENTRY, state(a)['code'])
    b.tap('Pair')
    b.sees('already paired with a device called Casa', 30)
    b.picture('pair-again')
    b.tap('Same device - remove the earlier pairing')
    b.sees('Paired with Casa!')
    a.sees('already paired with a device called Berta', 30)
    a.tap('Different device - keep both')
    for app in (a, b):
        app.tap('Done')
    if [d.get('label') for d in stored(run, 'b')] != ['Casa'] or len(stored(run, 'a')) != 2:
        raise Failed('the earlier pairings are not as was answered')
    if UbuntuTouch.secrets(run.path('b')) == first:
        raise Failed('the earlier pairing was kept, and not the new one')
    run.ok('paired again: replaced on one, kept on the other')

    # The row on the home page.
    b.tap('Casa')
    b.tap('Rename')
    b.picture('rename')
    b.write('Ana', 'Oficina')
    b.tap('Save')
    b.sees('Oficina')
    b.tap('Rename')
    b.write('Ana', '')
    b.tap('Save')
    if not b.soon('there Ana', ':yes$'):
        raise Failed('its own name did not come back')
    b.tap('Remove')
    b.picture('remove')
    b.tap('Cancel')
    if len(stored(run, 'b')) != 1:
        raise Failed('removed without an answer')
    b.tap('Remove')
    # The question's own button, which is asked last and so found first.
    b.tap('Remove')
    b.sees('Pair your phone and laptop once')
    if stored(run, 'b'):
        raise Failed('it is still stored')
    run.ok('renamed, renamed back, and removed')


def mistakes(run):
    a, b = two(run)
    b.tap('Pair a new device')
    b.write(ENTRY, 'hola')
    if b.shows('Pair'):
        raise Failed('anything is taken for a code')
    a.tap('Write a message to send')
    a.write('Write something\u2026', 'hola')
    a.tap('Send message')
    b.write(ENTRY, run.code(a))
    b.tap('Pair')
    b.sees("didn't carry a pairing invitation", 30)
    a.tap('Done')
    b.tap('Try again')
    run.ok('a code that is for something else')

    a.tap('Pair a new device')
    a.tap('Pair using a code')
    a.sees('Waiting for the other device to enter')
    a.tap('Cancel')
    run.ok('pairing cancelled')
    a.tap('Pair a new device')
    a.tap('Show a QR code')
    a.sees('Scan this QR code')
    a.command('back')
    run.ok('left with the QR code shown')
    b.finish()

    # Never written over, whatever is done.
    path = UbuntuTouch.pairs(run.path('b'))
    with open(path, 'w') as f:
        f.write('{"not": "a list')
    b = run.app('b')
    run.apps.remove(run.apps[1])
    b.sees('list of paired devices cannot be read')
    b.picture('unreadable')
    a.tap('Pair a new device')
    a.tap('Pair using a code')
    a.sees('Waiting for the other device to enter')
    b.tap('Pair a new device')
    b.write(ENTRY, state(a)['code'])
    b.tap('Pair')
    b.sees('Something went wrong', 30)
    with open(path) as f:
        if f.read() != '{"not": "a list':
            raise Failed('the list was written over')
    a.command('back')
    run.ok('a list that cannot be read')


def missed(run, app, act):
    """Two before this one already: the third suggests to pair again."""
    a, b = two(run)
    pair(run, a, b)
    for each in (a, b):
        each.tap('Done')
    names = {'a': a, 'b': b}
    names[app].finish()
    run.apps.remove(names[app])
    devices = stored(run, app)
    devices[0]['missedInARow'] = 2
    with open(UbuntuTouch.pairs(run.path(app)), 'w') as f:
        json.dump(devices, f)
    names[app] = run.app(app)
    act(names[app])
    names[app].sees('Still nothing after several tries?', 75)
    names[app].picture('missed-' + run.name)
    run.ok('nobody comes, for the third time')
    return names['a'], names['b']


def nobody_receives(run):
    def send(a):
        a.tap('Send')
        pick(a, 'playa 2.png')
        a.sees('on Berta, open')
    a, b = missed(run, 'a', send)
    a.tap('Try again')
    a.sees('on Berta, open')
    b.tap('Receive')
    b.sees('playa 2.png', 40)
    b.tap('Accept')
    b.sees('Saved to Downloads', 30)
    a.sees('File sent', 30)
    if 'missedInARow' in stored(run, 'a')[0] and stored(run, 'a')[0]['missedInARow']:
        raise Failed('the misses are still counted')
    run.ok('and then it does')


def nobody_sends(run):
    missed(run, 'b', lambda b: b.tap('Receive'))


def frozen(run):
    """The app was left while it waited, and the other came and went meanwhile."""
    a, b = two(run)
    before = pair(run, a, b)
    for app in (a, b):
        app.tap('Done')
    a.tap('Send')
    pick(a, 'playa 2.png')
    a.sees('on Berta, open')
    a.freeze(True)
    b.tap('Receive')
    time.sleep(18)
    a.freeze(False)
    b.sees('playa 2.png', 40)
    b.tap('Accept')
    b.sees('Saved to Downloads', 30)
    a.sees('File sent', 30)
    in_step(run, before)
    run.ok('a send that was frozen while it waited')


def frozen_receiver(run):
    """Frozen for all of the time it looks, and found when it is back."""
    a, b = two(run)
    before = pair(run, a, b)
    for app in (a, b):
        app.tap('Done')
    b.tap('Receive')
    b.sees('Looking for a transfer from Ana')
    b.freeze(True)
    time.sleep(62)
    b.freeze(False)
    a.tap('Send')
    pick(a, 'playa 2.png')
    b.sees('playa 2.png', 40)
    b.tap('Accept')
    a.sees('File sent', 30)
    in_step(run, before)
    run.ok('a receive that was frozen')


if __name__ == '__main__':
    play(by_code, by_text, mistakes, nobody_receives, nobody_sends, frozen, frozen_receiver)
