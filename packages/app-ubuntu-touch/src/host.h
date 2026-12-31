#pragma once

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
    Q_PROPERTY(QString home READ home CONSTANT)
    Q_PROPERTY(QString downloads READ downloads CONSTANT)
    Q_PROPERTY(QString cache READ cache CONSTANT)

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

    QString home() const;
    QString downloads() const;
    QString cache() const;

    // [{name, path, folder, size, modified}], without hidden entries.
    Q_INVOKABLE QVariantList list(const QString &folder) const;
    Q_INVOKABLE QString readText(const QString &path) const;
    // A line for the log file in the cache folder and for the system's log.
    Q_INVOKABLE void log(const QString &line) const;

signals:
    void timeout(int id);

private:
    static QString storage();

    QHash<int, QTimer *> m_timers;
};
