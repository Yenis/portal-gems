#!/usr/bin/env python3
"""Two desktop apps chatting, each with a profile of its own.

It pairs them, then drives the chat of each over stdin (PG_SMOKE_CHAT in
packages/app-desktop/src/main.ts). Two pairs run beside each other, because one
case waits out the two minutes of a message nobody picks up; the whole takes
about three.

    cd native/wormhole-core && cargo build --example dev_mailbox
    cd packages/app-desktop && npm run build:bundles
    python3 scripts/chat-smoke.py

It opens windows on $DISPLAY; under Xvfb they stay out of the way. With
PG_RENDEZVOUS_URL set it uses that server, and leaves out the case in which the
server goes away.
"""

import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.path.join(ROOT, 'packages', 'app-desktop')
MAILBOX = os.path.join(ROOT, 'native/wormhole-core/target/debug/examples/dev_mailbox')
# Between two polls while nothing happens, and room for the rest: joining a
# slot is some ten round trips, which a slow network makes many seconds.
A_POLL = 60

failures = []


class Failed(Exception):
    pass


class App:
    """One instance, and the lines it has printed."""

    def __init__(self, profile, url, **env):
        env = {**os.environ, 'PG_SMOKE_PROFILE': profile, 'PG_SMOKE_RENDEZVOUS': url, **env}
        # Set inside an editor built on Electron, and makes this one plain Node.
        env.pop('ELECTRON_RUN_AS_NODE', None)
        self.process = subprocess.Popen(
            [os.path.join(APP, 'node_modules/electron/dist/electron'), APP, '--no-sandbox', '--lang=en-US'],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            text=True, env=env, start_new_session=True)
        self.lines = []
        threading.Thread(target=self.read, daemon=True).start()

    def read(self):
        for line in self.process.stdout:
            self.lines.append(line.rstrip('\n'))

    def say(self, line):
        self.process.stdin.write(line + '\n')
        self.process.stdin.flush()

    def wait(self, pattern, seconds=A_POLL, after=0):
        """The first line that matches, of those from number `after` on."""
        end = time.time() + seconds
        while time.time() < end:
            for line in self.lines[after:]:
                if re.search(pattern, line):
                    return line
            time.sleep(0.05)
        raise Failed(f'no {pattern!r} within {seconds} s; it printed {self.lines}')

    def kill(self):
        if self.process.poll() is None:
            os.killpg(self.process.pid, signal.SIGKILL)
        self.process.wait()


class Pair:
    def __init__(self, name, folder, url):
        self.name, self.url = name, url
        self.profiles = [os.path.join(folder, f'{name}-{side}') for side in ('a', 'b')]
        self.apps = []

    def ok(self, what):
        print(f'ok    {self.name}: {what}', flush=True)

    def app(self, side, **env):
        app = App(self.profiles[side], self.url, **env)
        self.apps.append(app)
        return app

    def pair(self):
        host = self.app(0, PG_SMOKE_PAIR_HOST='1')
        code = host.wait('^PAIR-CODE:', 60).split(':', 1)[1]
        join = self.app(1, PG_SMOKE_PAIR_JOIN=code)
        for app in (host, join):
            app.wait('^SMOKE:PAIRED-OK', 90)
            app.process.wait(20)

    def chat(self, side):
        app = self.app(side, PG_SMOKE_CHAT='1')
        app.wait('^READY', 30)
        return app

    def secrets(self):
        """The fingerprints of the secrets each side holds."""
        out = []
        for side in (0, 1):
            app = self.app(side, PG_SMOKE_DUMP_PAIRCODE='1')
            out.append(app.wait('^PAIR-SLOTS:', 30).split(':')[2])
            app.process.wait(20)
        return out

    def run(self, play):
        try:
            self.pair()
            self.ok('paired')
            play(self)
        except Exception as e:  # reported, and the other pair goes on
            failures.append(self.name)
            print(f'FAIL  {self.name}: {e}', flush=True)
        finally:
            for app in self.apps:
                app.kill()


def the_id(line):
    return line.split(':')[1]


def talking(pair):
    before = pair.secrets()
    a, b = pair.chat(0), pair.chat(1)

    a.say('hello: with a colon')
    b.wait(':hello: with a colon$')
    a.wait('^SENT:')
    pair.ok('a message, acknowledged')

    started, sent = time.time(), len(b.lines)
    for i in range(4):
        a.say(f'burst {i}')
    b.wait(':burst 3$')
    got = [line[-1] for line in b.lines[sent:] if ':burst' in line]
    if got != list('0123'):
        raise Failed(f'a burst arrived as {got}')
    pair.ok(f'four in a row, in order, in {time.time() - started:.0f} s')

    a.say('from a')
    b.say('from b')
    a.wait(':from b$')
    b.wait(':from a$')
    pair.ok('both at once')

    b.say('/leave')
    a.say('are you there')
    waiting = the_id(a.wait('^SENDING:.*:are you there$'))
    time.sleep(3)
    a.say('/cancel')
    a.wait(f'^FAILED:{waiting}:cancelled', 5)
    b.say('/open')
    a.say('/retry')
    b.wait(f'^RECEIVED:{waiting}:are you there$')
    a.wait(f'^SENT:{waiting}')
    pair.ok('one leaves, a message is cancelled; back again, the retry arrives as the same one')

    b.say('/forget')
    b.wait('^FORGOTTEN', 10)
    a.say('and now')
    b.wait(':and now$')
    pair.ok('one side is forgotten while it is open, and goes on')

    b.say('/forget')
    time.sleep(1)
    for app in (a, b):
        app.say('/quit')
        app.process.wait(20)
    asked = [any(line.startswith('ASKED:Close') for line in app.lines) for app in (a, b)]
    if asked != [True, False]:
        raise Failed(f'asked before closing: {asked}')
    pair.ok('closing asks where there is something to lose, and only there')
    after = pair.secrets()
    if after[0] != after[1] or after[0] == before[0]:
        raise Failed(f'secrets before {before}, after {after}')
    pair.ok('both hold the same secrets, and new ones')


def waiting(pair, mailbox):
    a = pair.chat(0)
    started = time.time()
    a.say('nobody home')
    a.say('queued behind it')
    failed = [the_id(a.wait(rf'^FAILED:\w+:unanswered', 130))]
    took = time.time() - started
    if not 115 < took < 125:
        raise Failed(f'gave up after {took:.0f} s')
    a.wait(rf'^FAILED:(?!{failed[0]})\w+:unanswered', 2)
    pair.ok(f'nobody there: it fails after {took:.0f} s, and the queue with it')

    # Closing gives the slot back, which only the server's database shows.
    a.say('closed on')
    a.wait('^SENDING:.*:closed on$')
    time.sleep(2)
    a.say('/quit')
    a.process.wait(20)
    a = pair.chat(0)
    a.say('cut short')
    a.wait('^SENDING:.*:cut short$')
    time.sleep(2)
    a.kill()
    a, b = pair.chat(0), pair.chat(1)
    a.say('after the crash')
    b.wait(':after the crash$', A_POLL + 15)
    if any('cut short' in line for line in b.lines):
        raise Failed('a message arrived from an app that was killed')
    pair.ok('killed with a message on its way: the next one gets through')

    if not mailbox:
        return
    mark = len(b.lines)
    mailbox.stop()
    b.wait('^NOTICE:server-trouble:true', 75)
    mailbox.start()
    b.wait('^NOTICE:server-trouble:false', 75, mark)
    a.say('and we are back')
    b.wait(':and we are back$', 75)
    pair.ok('the server goes away and comes back')


class Mailbox:
    def __init__(self):
        with socket.socket() as s:
            s.bind(('127.0.0.1', 0))
            self.address = f'127.0.0.1:{s.getsockname()[1]}'
        self.start()

    def start(self):
        self.process = subprocess.Popen(
            [MAILBOX, self.address], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def stop(self):
        self.process.kill()
        self.process.wait()


def main():
    url = os.environ.get('PG_RENDEZVOUS_URL')
    # A mailbox each: the second is stopped on purpose.
    mailboxes = [] if url else [Mailbox(), Mailbox()]
    urls = [url, url] if url else [f'ws://{m.address}/v1' for m in mailboxes]
    folder = tempfile.mkdtemp(prefix='pg-chat-smoke-')
    try:
        plays = [
            (Pair('talking', folder, urls[0]), talking),
            (Pair('waiting', folder, urls[1]),
             lambda p: waiting(p, mailboxes[1] if mailboxes else None)),
        ]
        threads = [threading.Thread(target=pair.run, args=(play,)) for pair, play in plays]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
    finally:
        for m in mailboxes:
            m.stop()
        shutil.rmtree(folder, ignore_errors=True)
    print('FAILED' if failures else 'all ok')
    sys.exit(bool(failures))


if __name__ == '__main__':
    main()
