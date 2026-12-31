#include <QDir>
#include <QGuiApplication>
#include <QQmlApplicationEngine>
#include <QQmlContext>
#include <QStandardPaths>

#include "engine.h"
#include "host.h"

int main(int argc, char *argv[])
{
    // The code Qt 5.15's compiler makes of JavaScript can leave its stack in
    // a state that collecting garbage crashes on. Interpreted, the same code
    // runs through a collection at every allocation (scripts/qt-core-tests.py
    // --gc). Before anything of QML: it is read once.
    if (!qEnvironmentVariableIsSet("QV4_FORCE_INTERPRETER"))
        qputenv("QV4_FORCE_INTERPRETER", "1");

    QGuiApplication app(argc, argv);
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
    QQmlApplicationEngine qml;
    qml.rootContext()->setContextProperty("engine", &engine);
    qml.rootContext()->setContextProperty("host", &host);
    qml.load(QUrl::fromLocalFile(QDir(PG_QML_DIR).absoluteFilePath("Main.qml")));
    if (qml.rootObjects().isEmpty())
        return 1;
    return app.exec();
}
