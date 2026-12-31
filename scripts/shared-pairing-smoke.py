#!/usr/bin/env python3
"""The Android app's pairing code as the Ubuntu Touch app runs it: two of these
apps pairing, sending each other things and chatting, in Qt's own engine.

packages/app-mobile/src/pairing.ts and packages/core are written for Android
and run here unchanged, so a change to them can break this app only. The type
check and the bundle refuse what Qt's engine does not have; this finds what
they cannot see. After each part both apps are asked what they still have
open: Android closes a forgotten connection by itself, nothing does here, and
the other device would wait for it.

    cd native/wormhole-core && cargo build --example dev_mailbox
    cd packages/app-ubuntu-touch && node js/build.mjs && tools/dev.sh computer
    python3 scripts/shared-pairing-smoke.py

About a minute. It needs no display, and no desktop app: how the two get along
is tested by ubuntu-touch-smoke.py.
"""

import os
import shutil
import sys
import tempfile
import threading

from smokeapps import Failed, Mailbox, UbuntuTouch

failures = []


class Run:
    def __init__(self, name, folder, play):
        self.name, self.play = name, play
        self.folder = os.path.join(folder, name)
        os.makedirs(self.folder)
        self.mailbox = Mailbox()
        self.apps = []
        self.file = os.path.join(self.folder, 'una canci\u00f3n.bin')
        with open(self.file, 'wb') as f:
            f.write(os.urandom(1_000_000))
        self.boxes = 0

    def app(self, name):
        app = UbuntuTouch(os.path.join(self.folder, name), f'ws://{self.mailbox.address}/v1')
        app.home = os.path.join(self.folder, name)
        app.command('name ' + name)
        self.apps.append(app)
        return app

    def pair(self):
        a, b = self.app('a'), self.app('b')
        a.command('pair-host')
        b.command('pair-join ' + a.wait('^PAIR-CODE:').split(':', 1)[1])
        a.wait('^PAIRED-WITH:b$')
        b.wait('^PAIRED-WITH:a$')
        self.in_step()
        self.ok('paired')
        return a, b

    def in_step(self, before=None):
        """Both hold the same secrets, and other ones than `before`."""
        a, b = (UbuntuTouch.secrets(app.home) for app in self.apps)
        if a != b or a == before:
            raise Failed(f'secrets of a {a}, of b {b}, before {before}')
        return a

    def between(self, sender, send, sent, receiver, receive, received):
        """One command to each, and the line that each is to print."""
        marks = len(sender.lines), len(receiver.lines)
        sender.command(send)
        # So that there is something to find, and no pause before looking again.
        sender.wait('^WAITING|^CODE:|^SEND-FAILED', after=marks[0])
        receiver.command(receive)
        receiver.wait(received, 60, marks[1])
        sender.wait(sent, 60, marks[0])

    def file_arrives(self, sender, receiver):
        self.boxes += 1
        box = os.path.join(self.folder, f'box-{self.boxes}')
        os.makedirs(box)
        self.between(sender, 'send ' + self.file, '^SEND-OK', receiver, 'receive ' + box, '^RECEIVE-OK')
        with open(self.file, 'rb') as f, open(os.path.join(box, os.path.basename(self.file)), 'rb') as g:
            if f.read() != g.read():
                raise Failed('the file arrived with other bytes')

    def ok(self, what):
        """This part went well, unless something is still open."""
        for app in self.apps:
            try:
                app.nothing_open()
            except Failed as e:
                raise Failed(f'after "{what}", in app {os.path.basename(app.home)}: {e}')
        print(f'ok    {self.name}: {what}', flush=True)

    def run(self):
        try:
            self.play(self)
        except Exception as e:  # reported, and the others go on
            failures.append(self.name)
            print(f'FAIL  {self.name}: {type(e).__name__} {str(e)[:1500]}', flush=True)
        finally:
            for app in self.apps:
                app.kill()
            self.mailbox.stop()


def transfers(run):
    a, b = run.pair()
    before = run.in_step()
    run.between(a, 'send-text \u00bfQu\u00e9 tal? \U0001f48e', '^SEND-OK',
                b, 'receive', '^TEXT:\u00bfQu\u00e9 tal\\? \U0001f48e$')
    b.wait('^RECEIVE-OK')
    before = run.in_step(before)
    run.ok('a text, and the secrets move on')
    run.file_arrives(b, a)
    before = run.in_step(before)
    run.ok('a file the other way')
    run.between(a, 'send ' + run.file, '^SEND-FAILED', b, 'decline', '^RECEIVE-OK:declined')
    run.ok('one declined')
    run.file_arrives(a, b)
    run.in_step(before)
    run.ok('and one after it')


def trouble(run):
    a, b = run.pair()

    mark = len(a.lines)
    a.command('send ' + run.file)
    a.wait('^WAITING', after=mark)
    a.command('cancel')
    a.wait('^SEND-FAILED', 10, mark)
    run.ok('a send cancelled while it waited')

    mark = len(b.lines)
    b.command('receive')
    try:
        b.wait('^RECEIVE-', 3, mark)
        raise Failed('something was received, or the wait ended')
    except Failed as e:
        if 'within' not in str(e):
            raise
    b.command('cancel')
    b.wait('^RECEIVE-FAILED', 20, mark)
    run.ok('a receive cancelled while it looked')

    # The two meet, and one of them cannot store that: where its new list goes
    # there is a folder. It tells the other, and nothing is sent.
    for app, other, what in ((a, b, 'the sender'), (b, a, 'the receiver')):
        in_the_way = UbuntuTouch.pairs(app.home) + '.new'
        os.mkdir(in_the_way)
        marks = {x: len(x.lines) for x in (a, b)}
        a.command('send ' + run.file)
        a.wait('^WAITING', after=marks[a])
        b.command('receive ' + run.folder)
        app.wait('^(SEND|RECEIVE)-FAILED:.*pairs.json', 30, marks[app])
        if app is a:
            # The receiver looks for another try.
            b.command('cancel')
        other.wait('^(SEND|RECEIVE)-FAILED', 30, marks[other])
        os.rmdir(in_the_way)
        run.ok(f'{what} cannot store its pairings')

    run.file_arrives(a, b)
    run.in_step()
    run.ok('and the next one arrives')


def invitations_and_chat(run):
    a, b = run.app('a'), run.app('b')
    for what, send in (('a text', 'code-text no invitation'), ('a file', 'code-send ' + run.file)):
        marks = len(a.lines), len(b.lines)
        a.command(send)
        b.command('pair-join ' + a.wait('^CODE:', after=marks[0]).split(':', 1)[1])
        b.wait('^PAIR-FAILED', 30, marks[1])
        a.wait('^SEND-', 30, marks[0])
        run.ok(f'a code with {what} on it is no invitation')
    mark = len(a.lines)
    a.command('pair-host')
    a.wait('^PAIR-CODE:', after=mark)
    a.command('cancel')
    a.wait('^PAIR-FAILED', 20, mark)
    run.ok('an invitation cancelled')
    for app in (a, b):
        app.kill()
    run.apps = []

    a, b = run.pair()
    for app in (a, b):
        app.command('chat')
        app.wait('^READY')
    a.say('\u00bfQu\u00e9 tal? \U0001f48e')
    b.wait('^RECEIVED:.*:\u00bfQu\u00e9 tal\\? \U0001f48e$', 60)
    a.wait('^SENT:')
    b.say('Bien')
    a.wait('^RECEIVED:.*:Bien$', 60)
    b.wait('^SENT:')
    for app in (a, b):
        app.command('chat-leave')
    run.in_step()
    run.ok('a chat, both ways')


def main():
    folder = tempfile.mkdtemp(prefix='pg-shared-')
    try:
        runs = [Run('transfers', folder, transfers), Run('trouble', folder, trouble),
                Run('invitations and chat', folder, invitations_and_chat)]
        threads = [threading.Thread(target=run.run) for run in runs]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
    finally:
        shutil.rmtree(folder, ignore_errors=True)
    print('FAILED' if failures else 'all ok')
    sys.exit(bool(failures))


if __name__ == '__main__':
    main()
