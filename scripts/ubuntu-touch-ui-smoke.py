#!/usr/bin/env python3
"""The Ubuntu Touch app's pages, used as a finger would: what is chosen shows at
once and is still there after a restart, and Qt has nothing to complain about.

    cd native/wormhole-core && cargo build --example dev_mailbox
    cd packages/app-ubuntu-touch && node js/build.mjs && tools/dev.sh computer
    python3 scripts/ubuntu-touch-ui-smoke.py            under a minute
    python3 scripts/ubuntu-touch-ui-smoke.py <folder>   and pictures of the pages in there
"""

import json
import os
import re
import shutil
import sys
import tempfile

from smokeapps import UT_PACKAGE, Failed, Mailbox, UbuntuTouch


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
            if re.search(answer, self.ask(command, '^' + command.upper() + ':')):
                return True
        return False

    def tap(self, text):
        if not self.ask('tap ' + text, '^TAPPED:|^NOT-THERE:').startswith('TAPPED'):
            raise Failed(f'there is no {text!r} to tap')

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


def check(what, right):
    if not right:
        raise Failed(what)
    print('ok    ' + what, flush=True)


def play(profile):
    app = Pages(profile)
    try:
        app.picture('home')
        app.tap('Settings')
        check('settings open from home', app.ask('page', '^PAGE:') == 'PAGE:Settings:2')
        app.picture('settings')
        app.command('scroll 700')
        app.picture('settings-servers')

        app.tap('Public server')
        app.tap('Custom server')
        app.write('wss://relay.example/v1', 'ws://192.168.1.5:4000/v1')
        app.command('scroll 5000')
        app.picture('settings-custom')
        app.write('PortalGems phone', '  Mi tel\u00e9fono  ')
        app.tap('English')
        app.picture('languages')
        app.tap('Espa\u00f1ol')
        check('the page changes its language at once', app.shows('Hecho'))
        app.command('theme emerald')
        app.command('scroll 0')
        app.picture('settings-spanish-emerald')
        app.tap('Hecho')
        check('back at home', app.ask('page', '^PAGE:') == 'PAGE:Home:1')
        app.command('back')
        check('home has nothing behind it', app.ask('page', '^PAGE:') == 'PAGE:Home:1')
        app.command('size 800x380')
        app.picture('home-wide')
        # Right after the last change, before it is stored by itself.
        app.command('theme ruby')
        app.finish()
        check('it ends by itself', app.process.returncode == 0)
        check('no complaints from Qt', not app.complaints() or print('\n'.join(app.complaints())))
        kept = app.settings()
        server = json.loads(kept.get('pg-server', '{}'))
        check('all of it was stored', (kept.get('language'), kept.get('theme'), kept.get('pg-device-name')) ==
              ('es', 'ruby', 'Mi tel\u00e9fono') or print(kept))
        check('the server too', server.get('choice') == 'custom'
              and server.get('customRendezvousUrl') == 'ws://192.168.1.5:4000/v1' or print(server))

        app = Pages(profile)
        app.command('open-page Settings {"section": "server"}')
        check('settings open at the servers when asked to', app.soon('scrolled', '^SCROLLED:[1-9]..'))
        app.picture('settings-at-servers')
        app.command('back')
        app.tap('Ajustes')
        check('and is there again after a restart', app.shows('Hecho') and app.shows('ws://192.168.1.5:4000/v1')
              and app.shows('Mi tel\u00e9fono'))
        app.finish()

        os.makedirs(os.path.join(profile, '.config/lomiri-ui-toolkit'))
        theme = os.path.join(profile, '.config/lomiri-ui-toolkit/theme.ini')
        app = Pages(profile)
        light = app.ask('colors', '^COLORS:')
        with open(theme, 'w') as f:
            f.write('[General]\ntheme=Lomiri.Components.Themes.SuruDark\n')
        check('it turns dark with the system', app.soon('colors', f'^(?!{light}$)'))
        app.picture('home-dark')
        app.finish()

        mailbox = Mailbox()
        try:
            other = Pages(profile + '-2', f'ws://{mailbox.address}/v1')
            app = Pages(profile, f'ws://{mailbox.address}/v1')
            code = app.ask('code-text hi', '^CODE:')[5:]
            check('a code is taken', other.ask('claimed', '^CLAIMED:') == 'CLAIMED:' + code.split('-')[0])
            app.finish()
            check('and given back when the app ends', other.ask('claimed', '^CLAIMED:') == 'CLAIMED:')
            other.finish()
        finally:
            mailbox.stop()
        check('still no complaints', not app.complaints() or print('\n'.join(app.complaints())))
    except Failed:
        print('\n'.join(app.complaints()))
        raise
    finally:
        app.kill()


def main():
    if len(sys.argv) > 1:
        Pages.pictures = os.path.abspath(sys.argv[1])
        os.makedirs(Pages.pictures, exist_ok=True)
    folder = tempfile.mkdtemp(prefix='pg-ui-')
    try:
        play(os.path.join(folder, 'phone'))
        print('all ok')
    except Failed as e:
        print(f'FAIL  {str(e)[:1500]}\nFAILED')
        sys.exit(1)
    finally:
        shutil.rmtree(folder, ignore_errors=True)


if __name__ == '__main__':
    main()
