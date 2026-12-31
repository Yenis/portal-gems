#!/usr/bin/env python3
"""packages/core's own tests in Qt's JavaScript engine, as the Ubuntu Touch app
runs that code. Several apps go beside each other, a group of tests each.

    cd packages/app-ubuntu-touch && node js/build.mjs --tests && tools/dev.sh computer
    python3 scripts/qt-core-tests.py            all but the last below, in about a minute
    python3 scripts/qt-core-tests.py --gc       with garbage collected at every allocation,
                                                the groups that can stand it
    python3 scripts/qt-core-tests.py chats.     the test files whose names begin so

--gc is what finds code that Qt's engine cannot run safely: such code works, or
crashes the app at some other time, by what the memory held before. It is
some thousand times slower, so it runs a few small groups; name others behind
it, or set QV4_MM_AGGRESSIVE_GC=1 for ubuntu-touch-smoke.py, which stands it.

Not run: chat-rotation-model.test.ts, which takes longer than 15 minutes here.
It passes in vitest.
"""

import os
import shutil
import sys
import tempfile
import threading

from smokeapps import Failed, UbuntuTouch

# Beginnings of file names, each group for one app.
GROUPS = [
    ['pair', 'files', 'servers', 'rotation-record', 'rotation.', 'devicestore', 'errors',
     'chat.', 'chatbackground', 'chatexchange', 'chatrotation', 'chatcodes'],
    ['chats.', 'conversation'],
    ['rotation-model'],
]
GC_GROUPS = [
    ['devicestore'],
    ['errors'],
    ['servers'],
    ['chatrotation'],
]

failures = []


def run(profile, group):
    app = UbuntuTouch(profile)
    try:
        for name in group:
            mark = len(app.lines)
            app.command('tests ' + name)
            total = app.wait('^TEST TOTAL', 300, mark)
            for line in app.lines[mark:]:
                if line.startswith('TEST ') and line != total:
                    print(line[5:][:300], flush=True)
            if '"failed":0' not in total or '"passed":0' in total:
                failures.append(name)
    except Failed as e:
        failures.append(name)
        print(f'FAIL  {name}: {str(e)[:600]}', flush=True)
    finally:
        app.kill()


def main():
    groups = GROUPS
    names = [a for a in sys.argv[1:] if a != '--gc']
    if '--gc' in sys.argv[1:]:
        os.environ['QV4_MM_AGGRESSIVE_GC'] = '1'
        groups = GC_GROUPS
    if names:
        groups = [[name] for name in names]
    folder = tempfile.mkdtemp(prefix='pg-qt-tests-')
    try:
        threads = [threading.Thread(target=run, args=(os.path.join(folder, str(n)), group))
                   for n, group in enumerate(groups)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
    finally:
        shutil.rmtree(folder, ignore_errors=True)
    print('FAILED: ' + ', '.join(failures) if failures else 'all ok')
    sys.exit(bool(failures))


if __name__ == '__main__':
    main()
