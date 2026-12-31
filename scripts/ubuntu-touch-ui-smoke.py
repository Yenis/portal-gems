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

from smokeapps import Failed, Mailbox, Pages


APP = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../packages/app-ubuntu-touch')


def check(what, right):
    if not right:
        raise Failed(what)
    print('ok    ' + what, flush=True)


def editing(profile):
    """The menu of a long press, in each kind of field, by a finger on the window."""
    app = Pages(profile)

    def hold(field):
        if app.ask('hold ' + field, '^HELD|^NOT-THERE:|^ERROR') != 'HELD':
            raise Failed(f'no field with {field!r}')

    def touch(field):
        """A short tap, after which one can type."""
        app.command('unfocus')
        if app.ask('content', '^CONTENT:') != 'CONTENT:[null,null]':
            raise Failed('something was being typed in already')
        if app.ask('touch ' + field, '^HELD|^NOT-THERE:|^ERROR') != 'HELD':
            raise Failed(f'no field with {field!r}')
        check(f'a tap begins typing in {field!r}', content() == ['', ''] and offers() == []
              or print(app.ask('content', '^CONTENT:')))

    def content():
        return json.loads(app.ask('content', '^CONTENT:')[8:])

    def offers():
        return [name for name in ('Cut', 'Copy', 'Paste', 'Select all') if app.shows(name)]

    try:
        app.command('size 360x640')
        app.command('copy uno dos')
        app.tap('Write a message to send')
        message = 'Write something\u2026'
        touch(message)
        hold(message)
        check('an empty box offers to paste', offers() == ['Paste'] or print(offers()))
        app.picture('menu-paste')
        app.tap('Paste')
        check('and it is pasted', content() == ['uno dos', ''] or print(content()))
        check('the menu goes', offers() == [])
        hold('uno dos')
        check('a word is selected, and all is offered', content()[1] == 'uno'
              and offers() == ['Cut', 'Copy', 'Paste', 'Select all'] or print(content(), offers()))
        app.picture('menu-all')
        app.tap('Cut')
        check('cut', content()[0] == ' dos' and app.ask('copied', '^COPIED:') == 'COPIED:uno')
        hold(' dos')
        app.tap('Select all')
        check('all of it selected', content()[1] == ' dos' and offers() == ['Cut', 'Copy', 'Paste'])
        app.tap('Paste')
        check('what is pasted takes its place', content() == ['uno', ''] or print(content()))
        app.command('back')

        app.command('copy  7-crossover-clockwork ')
        app.command('scroll 5000')
        touch('e.g. 7-crossover-clockwork')
        hold('e.g. 7-crossover-clockwork')
        app.picture('menu-code')
        app.tap('Paste')
        check('a code is pasted, without the spaces around it', content() == ['7-crossover-clockwork', ''])
        app.tap('Receive')
        check('and counts as typed', app.ask('page', '^PAGE:') == 'PAGE:Receive:2')
        app.command('back')

        app.command('copy Mi m\u00f3vil')
        app.command('open-page Settings {}')
        touch('PortalGems phone')
        hold('PortalGems phone')
        app.tap('Paste')
        check('a name too', content()[0] == 'Mi m\u00f3vil' or print(content()))
        app.command('unfocus')
        app.command('back')

        app.command('open-page Pair {}')
        touch('Enter the code from the other device')
        app.command('back')

        app.command('copy recibidos')
        app.command('open-page Browse {"saving": true}')
        app.tap('New folder')
        touch('Name of the folder')
        hold('Name of the folder')
        app.picture('menu-folder')
        app.tap('Paste')
        check('and the name of a folder', content()[0] == 'recibidos')
        hold('recibidos')
        app.command('back')
        check('no menu is left when its page is', offers() == [])
        app.finish()
        check('no complaints about it', not app.complaints() or print('\n'.join(app.complaints())))
    except Failed:
        print('\n'.join(app.complaints()))
        raise
    finally:
        app.kill()


def reading(app):
    """The pages to read: the way there and back, and what is true here only."""
    def page():
        return app.ask('page', '^PAGE:')[5:]

    def says(key, part, without):
        """The text is on the page, with `part` and not `without`."""
        text = app.ask('says ' + key, '^SAYS:')[5:]
        app.sees(text)
        return part in text and without not in text or print(text)

    app.tap('How it works & security')
    check('how it works, and where the secrets are here',
          page() == 'Explain:2' and says('explain.pairingBody', 'not encrypted', 'protected storage'))
    app.picture('explain')
    app.tap('How chat works')
    check('from there to how chat works', page() == 'Explain:3')
    app.sees('Two walkie-talkies, not a phone line')
    app.command('back')
    app.tap('Done')
    app.tap('User guide')
    check('the guide, without what this phone does not have', page() == 'Explain:2'
          and says('guide.settingsBody', 'Keep running', 'notification')
          and says('guide.pairBody', 'cannot scan', 'scan it with the other')
          and says('guide.chatBody', 'Keep running', 'notification'))
    app.picture('guide')
    app.command('scroll 1700')
    app.picture('guide-middle')
    app.tap('Done')
    app.tap('About & licenses')
    with open(os.path.join(APP, 'CMakeLists.txt')) as f:
        version = re.search(r'^project\(portal-gems VERSION ([\d.]+)', f.read(), re.M).group(1)
    app.sees('Version ' + version)
    check('About, with the version that is built', page() == 'About:2')
    app.picture('about')
    app.command('scroll 700')
    app.picture('about-components')
    app.tap('Done')
    check('and home again', page() == 'Home:1')


def play(profile):
    app = Pages(profile)
    try:
        app.picture('home')
        reading(app)
        app.tap('Settings')
        check('settings open from home', app.ask('page', '^PAGE:') == 'PAGE:Settings:2')
        app.picture('settings')
        app.command('scroll 700')
        app.picture('settings-servers')

        app.command('scroll 5000')
        before = app.ask('scrolled', '^SCROLLED:')
        app.ask('touch-at 200 40', '^HELD')
        check('the title stays over what is scrolled, and is not tapped through',
              app.ask('page', '^PAGE:') == 'PAGE:Settings:2' and app.ask('scrolled', '^SCROLLED:') == before)
        app.picture('settings-end')
        app.ask('touch-at 32 40', '^HELD')
        check('and the arrow back beside it is there', app.ask('page', '^PAGE:') == 'PAGE:Home:1')
        app.tap('Settings')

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
        for about in ('explain', 'explainChat', 'guide'):
            app.command('open-page Explain {"about": "%s"}' % about)
            app.ask('says %s.title' % about, '^SAYS:')
            app.picture(about + '-spanish')
            app.command('back')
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
        os.makedirs(os.path.join(folder, 'fields/Downloads'))
        editing(os.path.join(folder, 'fields'))
        play(os.path.join(folder, 'phone'))
        print('all ok')
    except Failed as e:
        print(f'FAIL  {str(e)[:1500]}\nFAILED')
        sys.exit(1)
    finally:
        shutil.rmtree(folder, ignore_errors=True)


if __name__ == '__main__':
    main()
