#!/usr/bin/env python3
"""Two Ubuntu Touch apps send each other things with a code, by tapping: files
and folders ticked in the browser, a message, and what can go wrong on the way
to the download folder. What arrives is compared byte for byte.

    cd native/wormhole-core && cargo build --example dev_mailbox
    cd packages/app-ubuntu-touch && node js/build.mjs && tools/dev.sh computer
    python3 scripts/ubuntu-touch-transfer-smoke.py            about half a minute
    python3 scripts/ubuntu-touch-transfer-smoke.py <folder>   and pictures in there
"""

import os
import shutil
import stat

from smokeapps import Failed
from tapruns import play, tree


def picking(run):
    a, b = run.app('a'), run.app('b')
    everything = tree(run.path('a', 'Pictures'))
    a.tap('Choose files and folders')
    a.tap('Pictures')
    a.picture('browse')
    a.tick('\u00e1lbum')
    a.tap('\u00e1lbum')
    if a.ask('tick m\u00e1s', '^TICKED:') != 'TICKED:m\u00e1s:within':
        raise Failed('a folder in a ticked folder was ticked by itself')
    a.tap('Up to Pictures')
    a.tap('playa 2.png')
    a.tap('Documents')
    a.tick('carta.tar.gz')
    a.sees('2 files and 1 folder')
    a.tap('Pictures')
    a.picture('browse-picked')
    code = run.send(a)
    a.picture('send-code')
    a.tap('Copy code')
    a.sees('Copied!')
    if a.ask('copied', '^COPIED:') != 'COPIED:' + code:
        raise Failed('the code was not copied')
    if a.ask('busy', '^BUSY:') != 'BUSY:1':
        raise Failed('the screen may go off while a code waits')
    run.enter(b, code)
    b.sees('2 files and 1 folder')
    b.picture('receive-question')
    b.tap('Accept')
    b.sees('2 files and 1 folder saved to Downloads.', 30)
    b.picture('receive-done')
    a.sees('2 files and 1 folder sent.')
    a.picture('send-done')
    letter = tree(run.path('a', 'Documents'))
    expected = {k: v for k, v in everything.items() if k.startswith('\u00e1lbum') or k == 'playa 2.png'}
    run.got({**expected, **letter})
    if a.ask('busy', '^BUSY:') != 'BUSY:0':
        raise Failed('the screen stays on for nothing')
    run.ok('two files and a folder, from three folders')
    b.tap('Done')
    a.tap('Done')
    if b.ask('there Receive', '^THERE:').endswith('yes'):
        raise Failed('a used code is still in its field')

    # One that is there already: beside it, and then over it.
    for answer, names in (('Keep both', ['carta.tar.gz', 'carta.tar (1).gz']), ('Overwrite', None)):
        run.put('a', 'Documents/carta.tar.gz', 10)
        a.tap('Choose files and folders')
        a.tap('Documents')
        a.tap('carta.tar.gz')
        run.enter(b, run.send(a))
        b.tap_soon('Accept')
        b.sees('already exists')
        b.picture('receive-conflict')
        b.tap(answer)
        b.sees('Saved to Downloads as carta.tar', 30)
        new = tree(run.path('a', 'Documents'))['carta.tar.gz']
        old = tree(run.path('b', 'Downloads'))
        if old['carta.tar (1).gz' if names else 'carta.tar.gz'] != new:
            raise Failed(f'{answer}: the new one is not where it should be')
        if names and old['carta.tar.gz'] != letter['carta.tar.gz']:
            raise Failed('the old one was touched')
        a.sees('File sent successfully.')
        a.tap('Done')
        b.tap('Done')
        run.ok(f'one that is there already: {answer.lower()}')

    # A folder over a folder: nothing of the old one stays.
    run.put('b', 'Downloads/\u00e1lbum/old', 5)
    a.tap('Choose files and folders')
    a.tap('Pictures')
    a.tick('\u00e1lbum')
    run.enter(b, run.send(a))
    b.tap_soon('Accept')
    b.sees('A folder named')
    b.tap('Overwrite')
    b.sees('Saved to Downloads as \u00e1lbum', 30)
    if tree(run.path('b', 'Downloads/\u00e1lbum')) != tree(run.path('a', 'Pictures/\u00e1lbum')):
        raise Failed('the folder is not what was sent')
    left = [n for n in os.listdir(run.path('b', 'Downloads')) if n.startswith('.')]
    if left:
        raise Failed(f'left in Downloads: {left}')
    run.ok('a folder over one of the same name')


def scrolling(run):
    """A folder that is longer than the screen, and more places than fit."""
    for n in range(40):
        run.put('a', f'Music/song {n:02}.mp3', 10)
    run.put('a', 'Music/album/one.mp3', 10)
    a = run.app('a')

    def where(text):
        return [int(n) for n in a.ask('where ' + text, '^WHERE:|^NOT-THERE:').split(':')[-2:]]

    a.command('size 360x640')
    a.tap('Choose files and folders')
    a.tap('Music')
    top = where('Up to Home')[1]
    if top < where('By name')[1] + 30:
        raise Failed(f'the way up is hidden, at {top}')
    if not a.soon('where Music', ':([0-9]|[1-9][0-9]|2[0-9][0-9]|1[0-9][0-9]):[0-9]+$'):
        raise Failed('the button of the open folder is out of sight')
    a.picture('browse-long')
    a.command('scroll 60')
    moved = where('Up to Home')[1]
    a.tap('album')
    if where('Up to Music')[1] != top:
        raise Failed('a folder is not shown from its top')
    a.tap('Up to Music')
    if moved != top - 60 or where('Up to Home')[1] != moved:
        raise Failed(f'going up does not find the place again: {top}, {moved}, {where("Up to Home")[1]}')
    a.tap('By name')
    if where('Up to Home')[1] != top:
        raise Failed('another order is not shown from its top')
    run.ok('a long folder, its way up, and its place when coming back')


def trouble(run):
    a, b = run.app('a'), run.app('b')
    a.tap('Write a message to send')
    a.write('Write something\u2026', '\u00bfQu\u00e9 tal? \U0001f48e')
    a.picture('compose')
    a.tap('Send message')
    run.enter(b, run.code(a))
    b.sees('\u00bfQu\u00e9 tal? \U0001f48e')
    b.picture('receive-message')
    b.tap('Copy message')
    a.sees('Message sent.')
    a.tap('Done')
    b.tap('Done')
    run.ok('a message')

    a.tap('Choose files and folders')
    a.tap('Documents')
    a.tap('carta.tar.gz')
    run.enter(b, run.send(a))
    b.tap_soon('Decline')
    b.sees('You declined the transfer.')
    a.sees('declined or cancelled by the other side')
    b.tap('Done')
    a.tap('Try again')
    code = run.code(a)
    run.enter(b, code)
    b.sees('Do you want to receive this file?')
    b.command('back')
    a.sees('declined or cancelled by the other side')
    run.ok('one declined, and one left without an answer')

    a.tap('Try again')
    run.code(a)
    a.tap('Cancel')
    a.sees('Transfer cancelled.')
    a.picture('send-cancelled')
    run.ok('one cancelled while the code was shown')

    # Into a new folder, and one that is not there any more.
    b.tap('Settings')
    b.tap('Choose folder')
    b.picture('folder')
    b.tap('New folder')
    b.write('Name of the folder', 'De Pixel')
    b.tap('New folder')
    b.sees('De Pixel')
    b.tap('Save here')
    b.sees('Downloads/De Pixel')
    b.picture('settings-downloads')
    b.command('back')
    a.tap('Try again')
    run.enter(b, run.code(a))
    b.tap_soon('Accept')
    b.sees('Saved as carta.tar.gz in De Pixel.', 30)
    run.got({'De Pixel/carta.tar.gz': tree(run.path('a', 'Documents'))['carta.tar.gz']})
    b.tap('Done')
    a.sees('File sent')
    run.ok('into a new folder')

    shutil.rmtree(run.path('b', 'Downloads/De Pixel'))
    a.command('back')
    run.enter(b, run.send(a))
    b.tap_soon('Accept')
    b.sees('Saved to Downloads as carta.tar.gz.', 30)
    b.sees('The chosen download folder was not available')
    b.tap('Done')
    a.sees('File sent')
    run.ok('to Downloads, as that folder is gone')

    os.chmod(run.path('b', 'Downloads'), stat.S_IRUSR | stat.S_IXUSR)
    a.command('back')
    run.enter(b, run.send(a))
    b.tap_soon('Accept')
    b.sees('Nothing can be saved in the download folder.')
    a.sees('declined or cancelled by the other side')
    os.chmod(run.path('b', 'Downloads'), 0o755)
    b.tap('Done')
    run.ok('nowhere to save it, and the sender hears of it')

    run.enter(b, '99-crossover-clockwork')
    b.sees('No file is being offered under this code.')
    b.picture('receive-wrong-code')
    b.tap('Done')
    if not b.shows('99-crossover-clockwork'):
        raise Failed('a wrong code cannot be put right, it is gone')
    run.mailbox.stop()
    a.tap('Try again')
    a.sees('Could not reach the connection server', 40)
    a.picture('send-no-server')
    a.tap('Change server')
    a.command('back')
    run.mailbox.start()
    a.tap('Try again')
    run.enter(b, run.code(a))
    b.tap_soon('Accept')
    b.sees('Saved to Downloads as', 30)
    a.sees('File sent')
    run.ok('a wrong code, and a server that was away')


if __name__ == '__main__':
    play(picking, trouble, scrolling)
