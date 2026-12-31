#!/usr/bin/env python3
"""Two Ubuntu Touch apps chat, by tapping: switching it on, writing, copying,
leaving and coming back, the app away with and without "Keep running", and why
there is no chat when there is none.

    cd native/wormhole-core && cargo build --example dev_mailbox
    cd packages/app-ubuntu-touch && node js/build.mjs && tools/dev.sh computer
    python3 scripts/ubuntu-touch-chat-smoke.py            a bit over a minute
    python3 scripts/ubuntu-touch-chat-smoke.py <folder>   and pictures in there

What the chat does on the wire is chat-smoke.py's, with --ubuntu-touch.
"""

import json
import re
import time

from smokeapps import Failed, UbuntuTouch
from tapruns import in_step, pair, play, state, stored, two

FIELD = 'Write a message'
ON = {'pg-chat': '1', 'pg-server-help-seen': '1'}


def check(what, right):
    if not right:
        raise Failed(what)


def open_chat(app, name):
    """From the home page, where the row of the device may be open already."""
    if not app.shows('Chat'):
        app.tap(name)
    app.tap('Chat')


def chatting(run, **more):
    a, b = two(run, **{**ON, **more})
    pair(run, a, b)
    for app, name in ((a, 'Berta'), (b, 'Ana')):
        app.tap('Done')
        open_chat(app, name)
    return a, b


def say(app, text):
    if app.ask('touch ' + FIELD, '^HELD|^NOT-THERE:|^ERROR') != 'HELD':
        raise Failed('the field cannot be tapped')
    app.command('type ' + text)
    app.tap('Send')


def says(app):
    """What is in the chat: who, what, and how it is."""
    return [(e['from'], e['text'], e.get('failure') or e.get('status'))
            for e in state(app)['conversation']['entries']]


def until(what, right, seconds=40):
    end = time.time() + seconds
    while not right():
        if time.time() > end:
            raise Failed(what)
        time.sleep(0.3)


def talking(run):
    a, b = two(run, **{'pg-server-help-seen': '1'})
    before = pair(run, a, b)
    for app in (a, b):
        app.tap('Done')
    a.tap('Berta')
    check('chat is offered before it is switched on', not a.shows('Chat'))
    a.command('open-page Chat ' + json.dumps({'device': stored(run, 'a')[0]}))
    a.sees('Chat is switched off')
    a.tap('Open Settings')
    a.sees('Before you switch on chat')
    a.picture('chat-warnings')
    check('the warnings speak of Android', a.ask('see Android', '^SEE:') == 'SEE:no')
    a.sees('The system can close an app in the background')
    a.tap('How chat works')
    a.sees('Two walkie-talkies')
    check('the page speaks of Android', a.ask('see Android', '^SEE:') == 'SEE:no')
    a.picture('chat-explained')
    a.tap('Done')
    a.tap('Switch on chat')
    a.command('back')
    a.sees('No messages yet')
    a.picture('chat-empty')
    b.command('open-page Settings {}')
    b.tap('Chat')
    b.tap('Switch on chat')
    b.command('back')
    run.ok('switched on, and the chat that was asked for is there')

    text = '\u00bfQu\u00e9 tal? \U0001f48e'
    say(a, text)
    check('the field is not empty, or lost the keyboard',
          a.ask('content', '^CONTENT:') == 'CONTENT:["",""]' and a.ask('keyboard', '^KEYBOARD:') == 'KEYBOARD:true')
    a.sees('Waiting for Berta')
    a.picture('chat-waiting')
    open_chat(b, 'Ana')
    b.sees(text, 40)
    a.sees('Sent')
    before = in_step(run, before)
    say(b, 'Bien, y t\u00fa')
    a.sees('Bien, y t\u00fa', 40)
    for word in ('uno', 'dos', 'tres'):
        say(a, word)
    until('three in a row did not arrive in order', lambda: says(b)[-3:] == [
        ('them', word, None) for word in ('uno', 'dos', 'tres')])
    in_step(run)
    a.picture('chat')
    b.command('theme emerald')
    b.picture('chat-other')
    run.ok('messages both ways, three in a row')

    if a.ask('hold Bien, y t\u00fa', '^HELD|^NOT-THERE:|^ERROR') != 'HELD':
        raise Failed('the message cannot be pressed')
    check('a message offers to be copied, and nothing else',
          [n for n in ('Cut', 'Copy', 'Paste', 'Select all') if a.shows(n)] == ['Copy'])
    a.picture('chat-copy')
    a.tap('Copy')
    check('it was not copied', a.ask('copied', '^COPIED:') == 'COPIED:Bien, y t\u00fa')
    check('the menu stays', not a.shows('Copy'))
    run.ok('a message is copied')

    a.write(FIELD, 'a medias')
    there = says(a)
    a.command('back')
    open_chat(a, 'Berta')
    check('what was typed or said is gone', says(a) == there and state(a)['draft'] == 'a medias'
          and a.shows('a medias'))
    a.write('a medias', 'x' * 360)
    a.sees('360 / 400')
    check('360 cannot be sent', a.shows('Send'))
    a.write('x' * 360, 'x' * 401)
    a.sees('at most 400')
    a.picture('chat-long')
    check('401 can be sent', not a.shows('Send'))
    a.write('x' * 401, '')
    run.ok('left and opened again, a draft, one that is too long')

    a.tap('More')
    a.picture('chat-more')
    a.tap('Forget this conversation')
    a.sees('Berta keeps theirs')
    a.tap('Forget')
    a.sees('No messages yet')
    say(b, 'sigo aqu\u00ed')
    a.sees('sigo aqu\u00ed', 40)
    check('the other side forgot too', len(says(b)) == 6)
    a.tap('More')
    a.tap('Remove this device')
    a.sees('Unpair this device?')
    a.tap('Remove')
    a.sees('Pair your phone and laptop once')
    check('it is still stored', stored(run, 'a') == [])
    b.command('open-page Settings {}')
    b.tap('Chat')
    b.command('back')
    b.sees('Chat is switched off')
    b.command('open-page Settings {}')
    b.tap('Chat')
    b.tap('Switch on chat')
    b.command('back')
    b.sees('No messages yet')
    run.ok('forgotten, removed, and switched off, which forgets too')


def away(run):
    a, b = chatting(run)
    say(a, 'antes')
    b.sees('antes', 40)
    a.sees('Sent')

    # Frozen a moment from now: the message on its way ends, and its code with it.
    b.command('back')
    say(a, 'interrumpido')
    a.sees('Waiting for Berta')
    a.command('state frozen')
    until('it is still on its way', lambda: says(a)[-1][2] == 'cancelled', 5)
    a.nothing_open()
    a.picture('chat-cancelled')
    open_chat(b, 'Ana')
    say(b, 'vuelve')
    b.sees('Waiting for Ana')
    time.sleep(3)
    check('a chat that is closed has received', says(a)[-1][1] == 'interrumpido')
    a.command('state back')
    a.sees('vuelve', 15)
    b.sees('Sent')
    a.tap('Try again')
    b.sees('interrumpido', 40)
    run.ok('closed when the app is left, and the server is asked at once on coming back')

    # The panel is pulled down, and later "Keep running" is on.
    a.command('state inactive')
    say(b, 'con el panel')
    a.sees('con el panel', 40)
    a.command('state back')
    a.command('runs-on 1')
    a.command('state inactive')
    say(b, 'de fondo')
    a.sees('de fondo', 40)
    a.command('state back')
    say(a, 'aqu\u00ed estoy')
    b.sees('aqu\u00ed estoy', 40)
    in_step(run)
    run.ok('open under the panel, and in the background with "Keep running"')


def long_list(run):
    a, b = chatting(run)
    b.command('back')
    for i in range(25):
        say(a, f'mensaje {i}')
    a.sees('Waiting for the message before it')
    if not a.soon('at-end', 'true$'):
        raise Failed('the last one is not seen')
    a.tap('Cancel')   # the last one, which only waits its turn
    until('it was not cancelled', lambda: says(a)[-1][2] == 'cancelled', 5)
    check('more were cancelled than that', says(a)[0][2] == 'sending' and says(a)[1][2] == 'queued')
    open_chat(b, 'Ana')
    until('they did not all arrive', lambda: len(says(b)) == 24, 90)
    check('or not in order', [t for _, t, _ in says(b)] == [f'mensaje {i}' for i in range(24)])
    for app in (a, b):
        if not app.soon('at-end', 'true$'):
            raise Failed('the last one is not seen any more')
    b.picture('chat-list')
    a.command('size 640x330')
    if not a.soon('at-end', 'true$'):
        raise Failed('not when it is turned either')
    time.sleep(0.5)
    a.picture('chat-wide')
    run.ok('more than fit: in order, and the last one in sight')


def trouble(run):
    a, b = chatting(run)
    run.mailbox.stop()
    a.sees('The connection server is not answering', 40)
    say(a, 'hola')
    a.sees('Not delivered. Check your connection', 40)
    a.picture('chat-trouble')
    run.mailbox.start()
    a.tap('Try again')
    b.sees('hola', 90)
    a.sees('Sent')
    until('it still says there is trouble', lambda: not state(a)['serverTrouble'], 70)
    run.ok('the server away, and back')


def none(run):
    """Why there is no chat, though it is switched on."""
    a, b = two(run, **ON)
    pair(run, a, b)
    a.tap('Done')
    a.command('open-page Settings {}')
    a.tap('Public server')
    a.sees('Not available')
    check('it can be switched there', not a.shows('Chat'))
    a.command('back')
    open_chat(a, 'Berta')
    a.sees('Chat is not available on the public server')
    a.picture('chat-public')
    a.tap('Open Settings')
    a.tap('Custom server')
    a.command('back')
    a.sees('No messages yet')
    run.ok('not on the public server, and there again on another')

    b.finish()
    devices = stored(run, 'b')
    del devices[0]['role']
    with open(UbuntuTouch.pairs(run.path('b')), 'w') as f:
        json.dump(devices, f)
    b = run.app('b')
    run.apps.remove(run.apps[1])
    open_chat(b, 'Ana')
    b.sees('older version of PortalGems and cannot be used to chat')
    b.picture('chat-old')
    run.ok('not with an old pairing')


if __name__ == '__main__':
    play(talking, away, long_list, trouble, none)
