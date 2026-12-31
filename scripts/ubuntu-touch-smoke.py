#!/usr/bin/env python3
"""The Ubuntu Touch app and the desktop app sending each other things.

Paired and with codes, both ways, and what may go wrong: a transfer declined,
one cancelled, an app that dies in the middle, a list of pairings that cannot
be read. What arrives is compared byte for byte, and so are the secrets the two
hold. Three runs go beside each other; together they take about two minutes.
Its chat is tested by `chat-smoke.py --ubuntu-touch a`, and `b`.

    cd native/wormhole-core && cargo build --example dev_mailbox
    cd packages/app-desktop && npm run build:bundles
    cd packages/app-ubuntu-touch && node js/build.mjs && tools/dev.sh computer
    python3 scripts/ubuntu-touch-smoke.py

It opens windows on $DISPLAY; under Xvfb they stay out of the way.
"""

import hashlib
import os
import shutil
import sys
import tempfile
import threading

from smokeapps import App, Failed, Mailbox, UbuntuTouch

failures = []


def tree(folder):
    """What is in it: every file's path and the digest of its content."""
    out = {}
    for at, _, names in os.walk(folder):
        for name in names:
            path = os.path.join(at, name)
            with open(path, 'rb') as f:
                out[os.path.relpath(path, folder)] = hashlib.sha256(f.read()).hexdigest()
    return out


class Run:
    def __init__(self, name, folder, play):
        self.name, self.play = name, play
        self.folder = os.path.join(folder, name)
        self.apps, self.mailbox = [], Mailbox()
        self.url = f'ws://{self.mailbox.address}/v1'
        self.here, self.there = self.path('ut'), self.path('desktop')
        self.boxes = 0

        # To send: a file, and a folder with a folder in it.
        self.things = self.path('things')
        os.makedirs(os.path.join(self.things, 'Fotos de Yenis/\u00e1lbum'))
        self.file = os.path.join(self.things, 'una canci\u00f3n.bin')
        with open(self.file, 'wb') as f:
            f.write(os.urandom(3_000_000))
        for name, size in (('1.jpg', 200_000), ('\u00e1lbum/2.jpg', 100_000), ('\u00e1lbum/empty', 0)):
            with open(os.path.join(self.things, 'Fotos de Yenis', name), 'wb') as f:
                f.write(os.urandom(size))
        self.photos = os.path.join(self.things, 'Fotos de Yenis')

    def path(self, *names):
        return os.path.join(self.folder, *names)

    def box(self):
        """An empty folder to receive in."""
        self.boxes += 1
        path = self.path(f'box-{self.boxes}')
        os.makedirs(path)
        return path

    def ok(self, what):
        print(f'ok    {self.name}: {what}', flush=True)

    def keep(self, app):
        self.apps.append(app)
        return app

    def ut(self, *args):
        return self.keep(UbuntuTouch(self.here, self.url, *args))

    def desktop(self, downloads=None, **env):
        # It saves nothing in a temporary folder, unless that is Downloads.
        config = self.path('config')
        os.makedirs(config, exist_ok=True)
        if downloads:
            with open(os.path.join(config, 'user-dirs.dirs'), 'w') as f:
                f.write(f'XDG_DOWNLOAD_DIR="{downloads}"\n')
        return self.keep(App(self.there, self.url, XDG_CONFIG_HOME=config, **env))

    def run(self):
        try:
            self.play(self)
        except Exception as e:  # reported, and the others go on
            failures.append(self.name)
            print(f'FAIL  {self.name}: {type(e).__name__} {e}', flush=True)
        finally:
            for app in self.apps:
                app.kill()
            self.mailbox.stop()


def same(expected, got):
    if expected != got:
        raise Failed(f'arrived as {sorted(got)}, sent as {sorted(expected)}, or not the same bytes')


def in_step(run, before=None):
    """Both hold the same secrets, and other ones than `before`."""
    desktop = run.desktop(PG_SMOKE_DUMP_PAIRCODE='1')
    theirs = desktop.wait('^PAIR-SLOTS:', 30).split(':')[2]
    desktop.process.wait(20)
    ours = UbuntuTouch.secrets(run.here)
    if ours != theirs or ours == before:
        raise Failed(f'secrets here {ours}, there {theirs}, before {before}')
    return ours


def pair(run, hosting):
    if hosting:
        ut = run.ut('pair-host')
        desktop = run.desktop(PG_SMOKE_PAIR_JOIN=ut.wait('^PAIR-CODE:').split(':', 1)[1])
    else:
        desktop = run.desktop(PG_SMOKE_PAIR_HOST='1')
        ut = run.ut('pair-join', desktop.wait('^PAIR-CODE:').split(':', 1)[1])
    ut.wait('^PAIR-OK')
    desktop.wait('^SMOKE:PAIRED-OK')
    desktop.process.wait(20)
    run.ok('paired, showing the code' if hosting else 'paired, typing the code')
    return ut, in_step(run)


def to_desktop(run, ut, command, expected):
    box, mark = run.box(), len(ut.lines)
    desktop = run.desktop(box, PG_SMOKE_PAIRED_RECEIVE='1')
    ut.command(command)
    desktop.wait('^SMOKE:PAIRED-RECEIVE-OK', 90)
    ut.wait('^SEND-OK', after=mark)
    same(expected, tree(box))


def to_ut(run, ut, file):
    box, mark = run.box(), len(ut.lines)
    ut.command('receive ' + box)
    desktop = run.desktop(PG_SMOKE_PAIRED_SEND=file)
    ut.wait('^RECEIVE-OK', 90, mark)
    desktop.wait('^SMOKE:PAIRED-SEND-OK')
    same({os.path.basename(file): tree(run.things)[os.path.basename(file)]}, tree(box))


def paired(run):
    ut, before = pair(run, hosting=True)
    things = tree(run.things)
    of_file = {k: v for k, v in things.items() if k.endswith('.bin')}
    of_photos = {k: v for k, v in things.items() if not k.endswith('.bin')}

    desktop = run.desktop(PG_SMOKE_PAIRED_RECEIVE='1')
    ut.command('send-text \u00bfQu\u00e9 tal? \U0001f48e')
    desktop.wait('^SMOKE:PAIRED-TEXT=\u00bfQu\u00e9 tal\\? \U0001f48e$', 90)
    ut.wait('^SEND-OK')
    before = in_step(run, before)
    run.ok('a text to the desktop')

    to_desktop(run, ut, 'send ' + run.file, of_file)
    run.ok('a file to the desktop')
    to_desktop(run, ut, 'send-folder ' + run.photos, of_photos)
    run.ok('a folder to the desktop')
    to_desktop(run, ut, f'send-files {run.file}|{run.photos}', things)
    before = in_step(run, before)
    run.ok('a file and a folder in one, and the secrets move on')
    left = os.listdir(os.path.join(run.here, '.cache', 'portal-gems-test.yenis', 'tmp'))
    if left:
        raise Failed(f'left in the temporary folder: {left}')
    run.ok('the archives are gone')


def troubled(run):
    ut, before = pair(run, hosting=False)

    ut.command('receive')
    desktop = run.desktop(PG_SMOKE_PAIRED_TEXT='hello from the desktop')
    ut.wait('^TEXT:hello from the desktop$', 90)
    ut.wait('^RECEIVE-OK')
    desktop.wait('^SMOKE:PAIRED-TEXT-OK')
    to_ut(run, ut, run.file)
    before = in_step(run, before)
    run.ok('a text and a file from the desktop')

    mark = len(ut.lines)
    ut.command('decline')
    desktop = run.desktop(PG_SMOKE_PAIRED_SEND=run.file)
    ut.wait('^RECEIVE-OK:declined', 90, mark)
    desktop.wait('^SMOKE:ERROR')
    run.ok('one declined, and the desktop hears of it')

    mark = len(ut.lines)
    ut.command('send ' + run.file)
    ut.wait('^WAITING', after=mark)
    ut.command('cancel')
    ut.wait('^SEND-FAILED:the transfer was cancelled', 10, mark)
    to_desktop(run, ut, 'send ' + run.file, {'una canci\u00f3n.bin': tree(run.things)['una canci\u00f3n.bin']})
    run.ok('one cancelled while it waited, and the next arrives')

    # The handshake is stored and the transfer never completes.
    mark = len(ut.lines)
    desktop = run.desktop(PG_SMOKE_PAIRED_RECEIVE='1')
    ut.command('send ' + run.file)
    ut.wait('^MET', 90, mark)
    ut.kill()
    desktop.kill()
    ut = run.ut()
    to_ut(run, ut, run.file)
    in_step(run, before)
    run.ok('the app is killed in the middle, and the two still find each other')

    ut.command('quit')
    ut.process.wait(20)
    with open(UbuntuTouch.pairs(run.here), 'w') as f:
        f.write('[{"id": "half a li')
    ut = run.ut('devices')
    ut.wait('^DEVICES:0')
    ut.command('remove-devices')
    ut.wait('^REMOVE-FAILED')
    with open(UbuntuTouch.pairs(run.here)) as f:
        if f.read() != '[{"id": "half a li':
            raise Failed('a list that could not be read was written over')
    run.ok('a list of pairings that cannot be read is left alone')


def with_codes(run):
    ut = run.ut()
    things = tree(run.things)
    of_file = {k: v for k, v in things.items() if k.endswith('.bin')}
    of_photos = {k: v for k, v in things.items() if not k.endswith('.bin')}
    for what, command, expected in (
            ('a file', 'code-send ' + run.file, of_file),
            ('a folder', 'code-folder ' + run.photos, of_photos),
            ('both in one', f'code-files {run.file}|{run.photos}', things)):
        box, mark = run.box(), len(ut.lines)
        ut.command(command)
        code = ut.wait('^CODE:', after=mark).split(':', 1)[1]
        desktop = run.desktop(box, PG_SMOKE_RECEIVE=code)
        desktop.wait('^SMOKE:RECEIVE-OK', 90)
        ut.wait('^SEND-OK', after=mark)
        same(expected, tree(box))
        run.ok(what + ' to the desktop')

    for what, code, env, expected in (
            ('a folder', '71-crossover-clockwork', {'PG_SMOKE_SEND_FOLDER': run.photos}, of_photos),
            ('both in one', '72-crossover-clockwork',
             {'PG_SMOKE_SEND_FILES': f'{run.file}:{run.photos}'}, things)):
        box, mark = run.box(), len(ut.lines)
        desktop = run.desktop(PG_SMOKE_CODE=code, **env)
        desktop.wait('^SMOKE-EV:code')
        ut.command(f'code-receive {code} {box}')
        ut.wait('^RECEIVE-OK', 90, mark)
        desktop.wait('^SMOKE:SEND-FOLDER-OK|^SMOKE:SEND-FILES-OK')
        got = tree(box)
        if what == 'both in one':
            # A selection arrives in a folder of its own. Putting its items
            # straight into Downloads comes with the screen for it.
            got = {k.split('/', 1)[1]: v for k, v in got.items()}
        same(expected, got)
        run.ok(what + ' from the desktop')

    mark = len(ut.lines)
    ut.command('code-send ' + run.file)
    ut.wait('^CODE:', after=mark)
    ut.command('cancel')
    ut.wait('^SEND-FAILED:the transfer was cancelled', 10, mark)
    run.ok('cancelled while the code was shown')


def main():
    folder = tempfile.mkdtemp(prefix='pg-ut-smoke-')
    try:
        runs = [Run('paired', folder, paired), Run('troubled', folder, troubled),
                Run('with codes', folder, with_codes)]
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
