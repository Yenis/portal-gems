#include <QDir>
#include <QFont>
#include <QGuiApplication>
#include <QQmlApplicationEngine>
#include <QQmlContext>
#include <QSocketNotifier>
#include <QStandardPaths>

#include <csignal>
#include <fcntl.h>
#include <unistd.h>

#include "engine.h"
#include "files.h"
#include "host.h"

// How the system ends an app: it is asked to, and has a moment for it. A
// handler may do next to nothing, so it only passes the word on.
static int s_ended[2];

static void endOnSignal(QCoreApplication *app)
{
    if (::pipe2(s_ended, O_CLOEXEC) < 0)
        return;
    auto *told = new QSocketNotifier(s_ended[0], QSocketNotifier::Read, app);
    QObject::connect(told, &QSocketNotifier::activated, app, &QCoreApplication::quit);
    struct sigaction action = {};
    action.sa_handler = [](int) {
        if (::write(s_ended[1], "", 1) < 0)
            ::_exit(1);
    };
    ::sigaction(SIGTERM, &action, nullptr);
    ::sigaction(SIGINT, &action, nullptr);
}

int main(int argc, char *argv[])
{
    // The code Qt 5.15's compiler makes of JavaScript can leave its stack in
    // a state that collecting garbage crashes on. Interpreted, the same code
    // runs through a collection at every allocation (scripts/qt-core-tests.py
    // --gc). Before anything of QML: it is read once.
    if (!qEnvironmentVariableIsSet("QV4_FORCE_INTERPRETER"))
        qputenv("QV4_FORCE_INTERPRETER", "1");

    QGuiApplication app(argc, argv);
    endOnSignal(&app);
    // The system's font. Qt does not take it by itself here.
    app.setFont(QFont("Ubuntu"));
    // The package's name: the system gives an app its folders by it.
    app.setApplicationName(PG_PACKAGE);
    app.setApplicationVersion(PG_VERSION);

    // The engine packs folders in the temporary folder. The system's own can
    // be in memory, and an archive can be larger than that. What a run that
    // was ended left there goes now.
    const QString cache = QStandardPaths::writableLocation(QStandardPaths::CacheLocation);
    QDir temporary(cache + "/tmp");
    temporary.removeRecursively();
    temporary.mkpath(".");
    qputenv("TMPDIR", QFile::encodeName(temporary.absolutePath()));

    // Both before the QML, and so gone after it.
    Engine engine;
    Host host;
    Files files;
    QQmlApplicationEngine qml;
    qml.rootContext()->setContextProperty("engine", &engine);
    qml.rootContext()->setContextProperty("host", &host);
    qml.rootContext()->setContextProperty("files", &files);
    qml.load(QUrl::fromLocalFile(QDir(PG_QML_DIR).absoluteFilePath("Main.qml")));
    if (qml.rootObjects().isEmpty())
        return 1;
    const int result = app.exec();
    // The window is gone already.
    engine.finish();
    return result;
}
