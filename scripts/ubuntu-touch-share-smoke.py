#!/usr/bin/env python3
"""What another app shares with the Ubuntu Touch app, sent on by tapping: to a
paired device or with a code, over a chat or a code that waits, and given back
to the system when it is not needed any more.

    cd native/wormhole-core && cargo build --example dev_mailbox
    cd packages/app-ubuntu-touch && node js/build.mjs && tools/dev.sh computer
    python3 scripts/ubuntu-touch-share-smoke.py            under a minute
    python3 scripts/ubuntu-touch-share-smoke.py <folder>   and pictures in there

The system's part, Content Hub, is only on the phone.
"""

import json
import os
import shutil
import time
from urllib.parse import quote

from smokeapps import UT_PACKAGE, Failed
from tapruns import in_step, pair, play, state, tree, two

CODE = 'Someone else - use a one-time code'


def share(app, *items):
    """As links to files, which is how they come, or as {url, text}."""
    items = [i if isinstance(i, dict) else {'url': 'file://' + quote(i), 'text': ''} for i in items]
    app.command('share ' + json.dumps(items))


def given_back(app):
    return sum(line.startswith('SHARE-DONE:') for line in app.lines)


def expect(what, right):
    if not right:
        raise Failed(what)


def page(app):
    return app.ask('page', '^PAGE:')[5:]


def to_device(run):
    a, b = two(run, **{'pg-chat': '1'})
    before = pair(run, a, b)
    for app in (a, b):
        app.tap('Done')

    # Two at once, while a chat is open and something is typed.
    hub = run.path('a', '.cache/HubIncoming/1')
    os.makedirs(hub)
    shutil.copy(run.path('a', 'Pictures/playa 1.png'), os.path.join(hub, 'playa 1.png'))
    with open(os.path.join(hub, '100% ma\u00f1ana #2?.txt'), 'w') as f:
        f.write('hola')
    a.tap('Berta')
    a.tap('Chat')
    a.write('Write a message', 'a medias')
    share(a, *(os.path.join(hub, name) for name in sorted(os.listdir(hub))))
    a.sees('Choose where to send 2 files.')
    a.picture('share')
    expect('something is sent before that was chosen', page(a) == 'Share:3')
    a.tap('Berta')
    a.sees('on Berta, open PortalGems')
    # Back to choose another way, and forth again: they are still there.
    a.command('back')
    a.sees('Choose where to send 2 files.')
    expect('given back too soon', given_back(a) == 0)
    a.tap('Berta')
    a.sees('on Berta, open PortalGems')
    b.tap('Receive')
    b.sees('2 files', 40)
    b.tap('Accept')
    b.sees('2 files saved to Downloads', 30)
    a.sees('2 files sent', 30)
    run.got(tree(hub))
    in_step(run, before)
    a.tap('Done')
    a.sees('Messages arrive only while')
    expect('the chat was not left as it was', page(a) == 'Chat:2' and state(a)['draft'] == 'a medias')
    expect('they were not given back', given_back(a) == 1)
    a.command('back')
    expect('home is not below it', page(a) == 'Home:1')
    b.tap('Done')
    run.ok('two files to a paired device, over an open chat')

    # Its own name is said, and a cancelled one can be tried again.
    share(a, run.path('a', 'Pictures/playa 2.png'))
    a.sees('Choose where to send playa 2.png.')
    a.tap('Berta')
    a.sees('on Berta, open PortalGems')
    a.tap('Cancel')
    a.sees('Transfer cancelled')
    a.tap('Try again')
    a.sees('on Berta, open PortalGems')
    b.tap('Receive')
    b.sees('playa 2.png', 40)
    b.tap('Accept')
    a.sees('File sent', 30)
    a.tap('Done')
    expect('not back home', page(a) == 'Home:1' and given_back(a) == 2)
    b.tap('Done')

    share(a, {'url': 'https://example.org/a?b=1', 'text': 'Una p\u00e1gina'})
    a.sees('Una p\u00e1gina')
    a.picture('share-link')
    a.tap('Berta')
    b.tap('Receive')
    b.sees('Message received', 40)
    expect('another message arrived', state(b)['message'] == 'Una p\u00e1gina\nhttps://example.org/a?b=1')
    a.sees('Message sent.', 30)
    run.ok('one file, cancelled and tried again, and a link')


def left_behind(run):
    """What a run that was killed never gave back goes at the next start."""
    hub = run.path('a', '.cache', UT_PACKAGE, 'HubIncoming')
    original = run.path('a', 'Pictures/playa 1.png')
    for name in ('1', '2'):
        os.makedirs(os.path.join(hub, name))
        os.link(original, os.path.join(hub, name, 'playa 1.png'))
    two_hours_ago = time.time() - 7200
    os.utime(os.path.join(hub, '1'), (two_hours_ago, two_hours_ago))
    a = run.app('a')
    end = time.time() + 10
    while os.path.exists(os.path.join(hub, '1')) and time.time() < end:
        time.sleep(0.1)
    expect('the old one is still there', os.listdir(hub) == ['2'])
    expect('a new one is gone, or the original', os.listdir(os.path.join(hub, '2')) == ['playa 1.png']
           and os.path.exists(original))
    run.ok('what was shared and never given back')


def by_code(run):
    a, b = run.app('a'), run.app('b')
    # A code waits already, and goes on waiting.
    a.tap('Write a message to send')
    a.write('Write something\u2026', 'el primero')
    a.tap('Send message')
    first = run.code(a)
    share(a, run.path('a', 'Documents/carta.tar.gz'))
    a.sees('Choose where to send carta.tar.gz.')
    a.picture('share-nobody')
    a.tap(CODE)
    second = run.code(a)
    expect('the same code', first != second)
    run.enter(b, second)
    b.sees('carta.tar.gz', 30)
    b.tap('Accept')
    b.sees('Saved to Downloads', 30)
    a.sees('File sent', 30)
    run.got({'carta.tar.gz': tree(run.path('a', 'Documents'))['carta.tar.gz']})
    a.tap('Done')
    b.tap('Done')
    expect('the first code is gone', run.code(a) == first)
    run.enter(b, first)
    b.sees('Message received', 30)
    expect('another message arrived', state(b)['message'] == 'el primero')
    a.sees('Message sent.', 30)
    a.tap('Done')
    expect('not back home', page(a) == 'Home:1')
    b.tap('Done')
    run.ok('a file with a code, while another code waits')

    # Not answered, and the next one comes.
    share(a, run.path('a', 'Pictures/playa 1.png'))
    a.sees('playa 1.png')
    share(a, {'url': '', 'text': 'solo texto'})
    a.sees('solo texto')
    expect('both are asked about', page(a) == 'Share:2' and given_back(a) == 2)
    a.command('back')
    expect('not given back when it is left', page(a) == 'Home:1' and given_back(a) == 3)

    share(a, run.path('a', 'Pictures/\u00e1lbum'))
    a.sees('Choose where to send \u00e1lbum.')
    a.tap(CODE)
    run.enter(b, run.code(a))
    b.sees('\u00e1lbum', 30)
    b.tap('Decline')
    a.sees('declined or cancelled', 30)
    a.tap('Done')

    share(a, run.path('a', 'Pictures/playa 1.png'), run.path('a', 'no hay.png'))
    a.sees('Could not read the selected file')
    a.picture('share-gone')
    a.tap('Done')
    expect('not given back', page(a) == 'Home:1' and given_back(a) == 5)
    run.ok('one after the other, a folder, and one that is gone')


if __name__ == '__main__':
    play(left_behind, to_device, by_code)
