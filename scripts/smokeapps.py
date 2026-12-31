"""The apps the smoke tests drive, each as a class with the same few methods,
and the mailbox server they meet on. Used by chat-smoke.py,
ubuntu-touch-smoke.py and qt-core-tests.py.

The desktop app opens windows on $DISPLAY; under Xvfb they stay out of the way.

The Ubuntu Touch app runs in Clickable's image for the computer, which has its
Qt, without a screen. To build it, once and after every change:

    cd packages/app-ubuntu-touch && node js/build.mjs && tools/dev.sh computer

With PG_UT_APP it is that program, started as it is: on Ubuntu 24.04, whose Qt
is the phone's (.github/workflows/test.yml).
"""

import base64
import hashlib
import hmac
import json
import os
import re
import shutil
import signal
import socket
import stat
import subprocess
import threading
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.path.join(ROOT, 'packages', 'app-desktop')
MINI = os.path.join(ROOT, 'native/wormhole-mini/build/wh-mini')
UT = os.path.join(ROOT, 'packages/app-ubuntu-touch/build/desktop/portal-gems')
UT_IMAGE = 'clickable/amd64-ut24.04-2.x-amd64'
UT_PACKAGE = 'portal-gems-test.yenis'
MAILBOX = os.path.join(ROOT, 'native/wormhole-core/target/debug/examples/dev_mailbox')


class Failed(Exception):
    pass


class App:
    """One instance, and the lines it has printed."""

    PATIENCE = 60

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

    def wait(self, pattern, seconds=PATIENCE, after=0):
        """The first line that matches, of those from number `after` on."""
        end = time.time() + seconds
        while time.time() < end:
            # Asked first: what it printed before it ended still counts.
            ended = self.process.poll()
            if ended is not None:
                time.sleep(0.3)
            for line in self.lines[after:]:
                if re.search(pattern, line):
                    return line
            if ended is not None:
                raise Failed(f'it ended with {ended} before {pattern!r}, and printed {self.lines}')
            time.sleep(0.05)
        raise Failed(f'no {pattern!r} within {seconds} s; it printed {self.lines}')

    def finish(self):
        """Pairing is over, and ends the program."""
        self.process.wait(20)

    def kill(self):
        if self.process.poll() is None:
            os.killpg(self.process.pid, signal.SIGKILL)
        self.process.wait()


class Mini(App):
    """The C client, which prints the same lines in a chat."""

    def __init__(self, profile, url, *args):
        host, port = re.match(r'ws://([^:/]+):(\d+)', url).groups()
        self.process = subprocess.Popen(
            [MINI, '--host', host, '--port', port, '--pairs', profile + '.txt', '--name', 'Mini', *args],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            text=True, start_new_session=True)
        self.lines = []
        threading.Thread(target=self.read, daemon=True).start()

    @staticmethod
    def secrets(profile):
        """What the desktop's PAIR-SLOTS says, from the C client's own file."""
        with open(profile + '.txt') as f:
            fields = f.readline().rstrip('\n').split('\t')
        return fingerprints((fields[0], fields[3], fields[4]))


class UbuntuTouch(App):
    """The Ubuntu Touch app, driven by the commands of its qml/Drive.qml."""

    CHAT = {'/leave': 'chat-leave', '/open': 'chat', '/forget': 'chat-forget',
            '/cancel': 'chat-cancel', '/retry': 'chat-retry', '/quit': 'quit'}
    started = 0

    def __init__(self, profile, url=None, *args):
        cache = os.path.join(profile, '.cache', UT_PACKAGE)
        os.makedirs(cache, exist_ok=True)
        os.makedirs(os.path.join(profile, 'run'), mode=0o700, exist_ok=True)
        self.commands, self.log = os.path.join(cache, 'remote.txt'), os.path.join(cache, 'log.txt')
        for path in (self.commands, self.log):
            open(path, 'w').close()
        UbuntuTouch.started += 1
        self.name = f'pg-smoke-{os.getpid()}-{UbuntuTouch.started}'
        # QV4_*: switches of Qt's JavaScript engine.
        env = {**{k: v for k, v in os.environ.items() if k.startswith('QV4_')},
               'HOME': profile, 'XDG_RUNTIME_DIR': os.path.join(profile, 'run'),
               'QT_QPA_PLATFORM': 'offscreen', 'QT_QUICK_BACKEND': 'software'}
        here = os.environ.get('PG_UT_APP')
        self.inside = not here
        command = ['dbus-run-session', '--', here or UT]
        if self.inside:
            command = ['docker', 'run', '--rm', '--init', '--name', self.name, '--network', 'host',
                       '-u', f'{os.getuid()}:{os.getgid()}', '-v', f'{ROOT}:{ROOT}:ro',
                       '-v', f'{os.path.dirname(profile)}:{os.path.dirname(profile)}',
                       *(f'-e{k}={v}' for k, v in env.items()), UT_IMAGE, *command]
        # Not the folders of who runs the test: GitHub sets XDG_CONFIG_HOME.
        outside = {k: v for k, v in os.environ.items() if not re.match('XDG_[A-Z]+_HOME$', k)}
        self.process = subprocess.Popen(
            command, env={**outside, **({} if self.inside else env)}, start_new_session=True,
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
            stderr=open(os.path.join(profile, 'stderr.txt'), 'w'))
        self.profile = profile
        self.lines = []
        threading.Thread(target=self.read, daemon=True).start()
        try:
            self.wait('^START ', 30)
        except Failed as e:
            with open(os.path.join(profile, 'stderr.txt')) as f:
                raise Failed(f'{e}\n{f.read()[-1500:]}') from None
        if url:
            self.command('server ' + url)
        if args:
            self.command(' '.join(a for a in args if a != '--code'))

    def read(self):
        """Its log, whose lines begin with the time."""
        with open(self.log) as log:
            rest = ''
            ended = False
            while not ended:
                ended = self.process.poll() is not None
                rest += log.read()
                *lines, rest = rest.split('\n')
                self.lines += [line[13:] for line in lines]
                time.sleep(0.05)

    def command(self, line):
        with open(self.commands, 'a') as commands:
            commands.write(line + '\n')

    def say(self, line):
        self.command(self.CHAT.get(line) or 'say ' + line)

    def finish(self):
        self.command('quit')
        self.process.wait(20)

    def complaints(self):
        """What Qt has to say about the app's own QML."""
        with open(os.path.join(self.profile, 'stderr.txt')) as f:
            return [line.rstrip() for line in f if re.search(r'/qml/.*(Error|Warning|Unable|Cannot|loop)|\.js:\d+', line)
                    and '/qml/platform/' not in line and 'module "' not in line]

    def nothing_open(self, seconds=15, but=''):
        """It has closed all it opened, `but` what an open chat holds. A moment
        is allowed: some of it is closed behind what the test saw."""
        end = time.time() + seconds
        while True:
            mark = len(self.lines)
            self.command('open')
            now = self.wait('^OPEN:', after=mark)
            if now in ('OPEN:0:', 'OPEN:0:' + but):
                return
            if time.time() > end:
                raise Failed(f'left open, as running:kept: {now[5:]}')
            time.sleep(0.5)

    def kill(self):
        if not self.inside:
            super().kill()
            return
        if self.process.poll() is None:
            subprocess.run(['docker', 'kill', self.name], stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL)
        self.process.wait()

    def freeze(self, on):
        """As the phone does it to an app that was left."""
        if self.inside:
            subprocess.run(['docker', 'pause' if on else 'unpause', self.name], check=True,
                           stdout=subprocess.DEVNULL)
        else:
            os.killpg(self.process.pid, signal.SIGSTOP if on else signal.SIGCONT)

    @staticmethod
    def pairs(profile):
        return os.path.join(profile, '.local/share', UT_PACKAGE, 'pairs.json')

    @classmethod
    def secrets(cls, profile):
        path = cls.pairs(profile)
        mode = stat.S_IMODE(os.stat(path).st_mode)
        if mode != 0o600:
            raise Failed(f'{path} has mode {mode:o}')
        with open(path) as f:
            device = json.load(f)[0]
        return fingerprints(device.get(k) for k in ('secret', 'candidate', 'old'))


class Pages(UbuntuTouch):
    """`tap`, `type` and the other commands of qml/Remote.qml."""

    pictures = None

    def ask(self, command, answer):
        mark = len(self.lines)
        self.command(command)
        return self.wait(answer, 10, mark)

    def soon(self, command, answer):
        """It takes the page a moment."""
        for _ in range(10):
            if re.search(answer, self.ask(command, '^' + command.split()[0].upper() + ':')):
                return True
        return False

    def tap(self, text):
        if not self.ask('tap ' + text, '^TAPPED:|^NOT-THERE:').startswith('TAPPED'):
            raise Failed(f'there is no {text!r} to tap')

    def tap_soon(self, text):
        self.sees(text)
        self.tap(text)

    def tick(self, name):
        if not self.ask('tick ' + name, '^TICKED:|^NOT-THERE:').startswith('TICKED'):
            raise Failed(f'there is no {name!r} to tick')

    def sees(self, text, seconds=10):
        """This can be read on the page, now or soon."""
        end = time.time() + seconds
        while time.time() < end:
            if self.ask('see ' + text, '^SEE:') == 'SEE:yes':
                return
            time.sleep(0.2)
        raise Failed(f'{text!r} is not to be read; {self.ask("now", "^NOW:|^ERROR")}')

    def shows(self, text):
        """Something to tap or type in says this."""
        return self.ask('there ' + text, '^THERE:').endswith('yes')

    def write(self, field, text):
        if not self.ask('focus ' + field, '^FOCUSED:|^NOT-THERE:').startswith('FOCUSED'):
            raise Failed(f'there is no field with {field!r}')
        self.command('type ' + text)
        self.command('unfocus')

    def picture(self, name):
        if self.pictures:
            path = os.path.join(self.profile, name + '.png')
            if self.ask('picture ' + path, '^PICTURE:') != 'PICTURE:true':
                raise Failed(f'no picture of {name}')
            shutil.copy(path, self.pictures)

    def settings(self):
        path = os.path.join(self.profile, '.local/share', UT_PACKAGE, 'settings.json')
        if not os.path.exists(path):
            return {}
        with open(path) as f:
            return json.load(f)


def fingerprints(secrets):
    """What the desktop's PAIR-SLOTS prints of a pairing's secrets."""
    prints = []
    for secret in secrets:
        key = base64.urlsafe_b64decode((secret or '') + '=' * (-len(secret or '') % 4))
        mac = hmac.new(key, b'portalgems-base-v1', hashlib.sha256).hexdigest()
        prints.append(mac[:16] if secret else '-')
    return ','.join(prints)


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
