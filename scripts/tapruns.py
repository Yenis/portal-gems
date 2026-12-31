"""Runs of the Ubuntu Touch app that are played by tapping, two apps each and a
mailbox server of their own, several at once. Used by
ubuntu-touch-transfer-smoke.py, -pairing-, -chat- and -share-smoke.py.
"""

import hashlib
import json
import os
import shutil
import sys
import tempfile
import threading

from smokeapps import UT_PACKAGE, Failed, Mailbox, Pages, UbuntuTouch

failures = []



def tree(folder):
    out = {}
    for at, folders, names in os.walk(folder):
        for name in names:
            path = os.path.join(at, name)
            with open(path, 'rb') as f:
                out[os.path.relpath(path, folder)] = hashlib.sha256(f.read()).hexdigest()
        for name in folders:
            if not os.listdir(os.path.join(at, name)):
                out[os.path.relpath(os.path.join(at, name), folder) + '/'] = ''
    return out


class Run:
    def __init__(self, name, folder, play):
        self.name, self.play = name, play
        self.folder = os.path.join(folder, name)
        self.mailbox = Mailbox()
        self.url = f'ws://{self.mailbox.address}/v1'
        self.apps = []
        for app in ('a', 'b'):
            os.makedirs(self.path(app, 'Downloads'))
        self.put('a', 'Pictures/playa 1.png', None)
        self.put('a', 'Pictures/playa 2.png', None)
        self.put('a', 'Pictures/playa 10.png', None)
        self.put('a', 'Pictures/\u00e1lbum/uno.mp3', 90_000)
        self.put('a', 'Pictures/\u00e1lbum/m\u00e1s/dos.mp3', 40_000)
        self.put('a', 'Pictures/.hidden', 10)
        self.put('a', 'Documents/carta.tar.gz', 700_000)

    def path(self, *names):
        return os.path.join(self.folder, *names)

    def put(self, app, name, size):
        path = self.path(app, name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        if size is None:
            shutil.copy(os.path.join(os.path.dirname(__file__), '../assets/logo.png'), path)
            size = len(name)  # so that no two are the same
        with open(path, 'ab') as f:
            f.write(os.urandom(size))

    def app(self, name, **settings):
        if settings:
            stored = self.path(name, '.local/share', UT_PACKAGE)
            os.makedirs(stored, exist_ok=True)
            with open(os.path.join(stored, 'settings.json'), 'w') as f:
                json.dump(settings, f)
        app = Pages(self.path(name), self.url)
        self.apps.append(app)
        return app

    def send(self, a):
        a.tap('Send')
        return self.code(a)

    def code(self, a):
        a.sees('Share this code')
        return json.loads(a.ask('now', '^NOW:')[4:])['code']

    def enter(self, b, code):
        b.write('e.g. 7-crossover-clockwork', code)
        b.tap('Receive')

    def got(self, expected, folder='Downloads'):
        got = tree(self.path('b', folder))
        if got != expected:
            raise Failed(f'arrived: {sorted(got)}, expected: {sorted(expected)}, or not the same bytes')

    def ok(self, what):
        for app in self.apps:
            # An open chat keeps its connection to ask the server.
            chat = app.ask('page', '^PAGE:').startswith('PAGE:Chat:') and state(app)
            app.nothing_open(but='poll' if chat else '')
            if app.complaints():
                raise Failed(f'after "{what}" Qt says: {app.complaints()}')
        print(f'ok    {self.name}: {what}', flush=True)

    def run(self):
        try:
            self.play(self)
        except Exception as e:  # reported, and the others go on
            failures.append(self.name)
            print(f'FAIL  {self.name}: {type(e).__name__} {str(e)[:1500]}', flush=True)
            for app in self.apps:
                print('      ' + '\n      '.join(app.complaints()))
        finally:
            for app in self.apps:
                app.kill()
            self.mailbox.stop()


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


def play(*plays):
    """All of them at once, and out with whether they went well."""
    if len(sys.argv) > 1:
        Pages.pictures = os.path.abspath(sys.argv[1])
        os.makedirs(Pages.pictures, exist_ok=True)
    folder = tempfile.mkdtemp(prefix='pg-taps-')
    try:
        runs = [Run(part.__name__, folder, part) for part in plays]
        threads = [threading.Thread(target=run.run) for run in runs]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
    finally:
        shutil.rmtree(folder, ignore_errors=True)
    print('FAILED' if failures else 'all ok')
    sys.exit(bool(failures))
