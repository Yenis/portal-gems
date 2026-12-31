#include "host.h"

#include <QClipboard>
#include <QDBusConnection>
#include <QDBusMessage>
#include <QDBusPendingCallWatcher>
#include <QDBusPendingReply>
#include <QDateTime>
#include <QDebug>
#include <QDir>
#include <QFile>
#include <QGuiApplication>
#include <QMessageAuthenticationCode>
#include <QProcess>
#include <QRandomGenerator>
#include <QSettings>
#include <QStandardPaths>
#include <QTimer>
#include <QTouchDevice>
#include <QTouchEvent>
#include <QUrl>

#include <cerrno>
#include <cstdio>
#include <cstring>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

// Where Lomiri's toolkit keeps the theme chosen in System Settings.
static QString themeFolder()
{
    return QStandardPaths::writableLocation(QStandardPaths::GenericConfigLocation)
        + "/lomiri-ui-toolkit";
}

Host::Host(QObject *parent) : QObject(parent)
{
    readTheme();
    connect(&m_themeFile, &QFileSystemWatcher::fileChanged, this, &Host::readTheme);
    connect(&m_themeFile, &QFileSystemWatcher::directoryChanged, this, &Host::readTheme);
    connect(qApp, &QCoreApplication::aboutToQuit, this, &Host::ending);
}

void Host::readTheme()
{
    // Every time: a file that was replaced is no longer watched.
    m_themeFile.addPaths({themeFolder(), themeFolder() + "/theme.ini"});
    const bool dark = QSettings(themeFolder() + "/theme.ini", QSettings::IniFormat)
        .value("theme").toString().endsWith("Dark");
    if (dark == m_dark)
        return;
    m_dark = dark;
    emit darkChanged();
}

static QDBusPendingCall power(const char *method, const QVariantList &arguments)
{
    QDBusMessage call = QDBusMessage::createMethodCall(
        "com.lomiri.Repowerd", "/com/lomiri/Repowerd", "com.lomiri.Repowerd", method);
    call.setArguments(arguments);
    return QDBusConnection::systemBus().asyncCall(call);
}

void Host::keepAwake(bool on)
{
    m_wake = on;
    askForWake();
}

// One request at a time. Its answer is what ends it, and may come only after
// it is not needed any more.
void Host::askForWake()
{
    if (m_wakeAsked || m_wake == !m_wakeCookie.isEmpty())
        return;
    if (!m_wake) {
        power("clearSysState", {m_wakeCookie});
        m_wakeCookie.clear();
        return;
    }
    m_wakeAsked = true;
    // 1: the processor runs. The screen may still go off.
    auto *watcher = new QDBusPendingCallWatcher(power("requestSysState", {QString(PG_PACKAGE), 1}), this);
    connect(watcher, &QDBusPendingCallWatcher::finished, this, [this, watcher] {
        const QDBusPendingReply<QString> reply = *watcher;
        watcher->deleteLater();
        m_wakeAsked = false;
        if (reply.isError()) {
            qWarning() << "the phone may sleep:" << reply.error().message();
            return;
        }
        m_wakeCookie = reply.value();
        askForWake();
    });
}

QString Host::deviceName() const
{
    QProcess ask;
    ask.start("device-info", {"get", "PrettyName"});
    const QString name = ask.waitForFinished(2000) && ask.exitCode() == 0
        ? QString::fromUtf8(ask.readAllStandardOutput()).trimmed() : QString();
    // The second is what it says of a phone it does not know.
    return name == "Generic Device" ? QString() : name;
}

bool Host::test() const
{
    return PG_TEST;
}

qreal Host::unit() const
{
    // Lomiri's grid unit is 8 dp.
    bool ok = false;
    const qreal grid = qEnvironmentVariable("GRID_UNIT_PX").toDouble(&ok);
    return ok && grid > 0 ? grid / 8 : 1;
}

QByteArray Host::randomBytes(int count) const
{
    // system() is the kernel's source, not Qt's seeded generator.
    QByteArray bytes(count, 0);
    QRandomGenerator *random = QRandomGenerator::system();
    for (int i = 0; i < count; i++)
        bytes[i] = char(random->bounded(256));
    return bytes;
}

void Host::startTimer(int id, int ms)
{
    auto *timer = new QTimer(this);
    timer->setSingleShot(true);
    m_timers.insert(id, timer);
    connect(timer, &QTimer::timeout, this, [this, id] {
        stopTimer(id);
        emit timeout(id);
    });
    timer->start(ms);
}

void Host::stopTimer(int id)
{
    if (QTimer *timer = m_timers.take(id))
        timer->deleteLater();
}

QByteArray Host::hmacSha256(const QByteArray &key, const QByteArray &data) const
{
    return QMessageAuthenticationCode::hash(data, key, QCryptographicHash::Sha256);
}

QVariantMap Host::urlParts(const QString &text) const
{
    const QUrl url(text, QUrl::StrictMode);
    return {
        {"valid", url.isValid() && !url.scheme().isEmpty() && !url.host().isEmpty()},
        {"hostname", url.host()},
        {"port", url.port() < 0 ? QString() : QString::number(url.port())},
    };
}

QString Host::storage()
{
    const QString folder = QStandardPaths::writableLocation(QStandardPaths::AppDataLocation);
    QDir().mkpath(folder);
    ::chmod(QFile::encodeName(folder).constData(), 0700);
    return folder;
}

QVariantMap Host::readStored(const QString &name) const
{
    const QByteArray path = QFile::encodeName(storage() + '/' + name);
    const int fd = ::open(path.constData(), O_RDONLY | O_CLOEXEC);
    if (fd < 0) {
        if (errno == ENOENT)
            return {{"found", false}};
        return {{"error", QString("%1: %2").arg(name, strerror(errno))}};
    }
    QFile file;
    if (!file.open(fd, QIODevice::ReadOnly, QFileDevice::AutoCloseHandle)) {
        ::close(fd);
        return {{"error", QString("%1: %2").arg(name, file.errorString())}};
    }
    const QByteArray text = file.readAll();
    if (file.error() != QFileDevice::NoError)
        return {{"error", QString("%1: %2").arg(name, file.errorString())}};
    return {{"found", true}, {"text", QString::fromUtf8(text)}};
}

QString Host::writeStored(const QString &name, const QString &text) const
{
    const QString folder = storage();
    const QByteArray path = QFile::encodeName(folder + '/' + name);
    const QByteArray fresh = path + ".new";
    const auto failed = [&](int fd) {
        const QString why = QString("%1: %2").arg(name, strerror(errno));
        if (fd >= 0)
            ::close(fd);
        ::unlink(fresh.constData());
        return why;
    };

    // What a run that was cut short left there may have other permissions.
    ::unlink(fresh.constData());
    const int fd = ::open(fresh.constData(), O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
    if (fd < 0)
        return failed(fd);
    const QByteArray data = text.toUtf8();
    for (qint64 done = 0; done < data.size();) {
        const ssize_t written = ::write(fd, data.constData() + done, size_t(data.size() - done));
        if (written < 0 && errno != EINTR)
            return failed(fd);
        done += qMax<ssize_t>(written, 0);
    }
    if (::fsync(fd) < 0)
        return failed(fd);
    if (::close(fd) < 0)
        return failed(-1);
    if (::rename(fresh.constData(), path.constData()) < 0)
        return failed(-1);

    // The new name is on the disk once the folder is. If that fails, the old
    // list may be back after a power cut, but one of the two is there.
    const int dir = ::open(QFile::encodeName(folder).constData(), O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (dir >= 0) {
        ::fsync(dir);
        ::close(dir);
    }
    return {};
}

QString Host::cache() const
{
    return QStandardPaths::writableLocation(QStandardPaths::CacheLocation);
}

void Host::copy(const QString &text) const
{
    QGuiApplication::clipboard()->setText(text);
}

QString Host::pasted() const
{
    return QGuiApplication::clipboard()->text();
}

#if PG_TEST
void Host::touch(QObject *window, qreal x, qreal y, bool down) const
{
    static QTouchDevice device;
    device.setType(QTouchDevice::TouchScreen);
    QTouchEvent::TouchPoint point(1);
    const auto state = down ? Qt::TouchPointPressed : Qt::TouchPointReleased;
    point.setState(state);
    point.setPos({x, y});
    point.setStartPos({x, y});
    point.setScenePos({x, y});
    point.setScreenPos({x, y});
    QTouchEvent event(down ? QEvent::TouchBegin : QEvent::TouchEnd, &device, Qt::NoModifier, state, {point});
    event.setTimestamp(ulong(QDateTime::currentMSecsSinceEpoch()));
    QCoreApplication::sendEvent(window, &event);
}
#endif

QString Host::readText(const QString &path) const
{
    QFile file(path);
    return file.open(QIODevice::ReadOnly) ? QString::fromUtf8(file.readAll()) : QString();
}

void Host::log(const QString &line) const
{
    const QString stamped = QDateTime::currentDateTime().toString("HH:mm:ss.zzz ") + line;
    qInfo().noquote() << stamped;
    QFile file(cache() + "/log.txt");
    if (file.open(QIODevice::Append))
        file.write(stamped.toUtf8() + '\n');
}
