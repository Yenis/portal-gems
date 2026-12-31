#pragma once

#include <QFileSystemWatcher>
#include <QHash>
#include <QObject>
#include <QVariant>

class QTimer;

/*
 * What the app needs of the system and QML cannot do by itself. The first
 * part is what the shared code asks for (js/standins.js).
 */
class Host : public QObject {
    Q_OBJECT
    Q_PROPERTY(QString cache READ cache CONSTANT)
    // Whether this is a test build, which can be driven from outside.
    Q_PROPERTY(bool test READ test CONSTANT)
    // Pixels in one of Android's dp, the unit of the shared design.
    Q_PROPERTY(qreal unit READ unit CONSTANT)
    // Whether the system's theme is the dark one.
    Q_PROPERTY(bool dark READ dark NOTIFY darkChanged)

public:
    explicit Host(QObject *parent = nullptr);

    // From the system's random source; an ArrayBuffer in QML.
    Q_INVOKABLE QByteArray randomBytes(int count) const;
    Q_INVOKABLE void startTimer(int id, int ms);
    Q_INVOKABLE void stopTimer(int id);
    Q_INVOKABLE QByteArray hmacSha256(const QByteArray &key, const QByteArray &data) const;
    // {valid, hostname, port}, the port as text and empty when none is given.
    Q_INVOKABLE QVariantMap urlParts(const QString &text) const;

    // A file in the app's own folder that only its owner can read.
    // {found, text}, or {error} for one that is there and cannot be read.
    Q_INVOKABLE QVariantMap readStored(const QString &name) const;
    // Puts `text` in its place, whole or not at all, and on the disk when
    // this returns. Returns what went wrong, or nothing.
    Q_INVOKABLE QString writeStored(const QString &name, const QString &text) const;

    // What the phone calls itself, "Pixel 3a", or nothing.
    Q_INVOKABLE QString deviceName() const;

    // Keeps the phone from sleeping with its screen off, until told
    // otherwise or the app ends. Where there is no such service, nothing.
    Q_INVOKABLE void keepAwake(bool on);

    QString cache() const;
    bool test() const;
    qreal unit() const;
    bool dark() const { return m_dark; }

    // The clipboard.
    Q_INVOKABLE void copy(const QString &text) const;
    Q_INVOKABLE QString pasted() const;
    Q_INVOKABLE QString readText(const QString &path) const;
    // A line for the log file in the cache folder and for the system's log.
    Q_INVOKABLE void log(const QString &line) const;

#if PG_TEST
    // A finger put on the window, or lifted from it.
    Q_INVOKABLE void touch(QObject *window, qreal x, qreal y, bool down) const;
#endif

signals:
    void timeout(int id);
    void darkChanged();
    // The app is about to end: the last chance to store something.
    void ending();

private:
    static QString storage();

    void readTheme();
    void askForWake();

    bool m_wake = false;
    bool m_wakeAsked = false;
    QString m_wakeCookie;

    QHash<int, QTimer *> m_timers;
    QFileSystemWatcher m_themeFile;
    bool m_dark = false;
};
