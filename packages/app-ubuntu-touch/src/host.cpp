#include "host.h"

#include <QDateTime>
#include <QDebug>
#include <QDir>
#include <QFile>
#include <QMessageAuthenticationCode>
#include <QRandomGenerator>
#include <QStandardPaths>
#include <QTimer>
#include <QUrl>

Host::Host(QObject *parent) : QObject(parent)
{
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

QString Host::home() const
{
    return QDir::homePath();
}

QString Host::downloads() const
{
    return QStandardPaths::writableLocation(QStandardPaths::DownloadLocation);
}

QString Host::cache() const
{
    return QStandardPaths::writableLocation(QStandardPaths::CacheLocation);
}

QVariantList Host::list(const QString &folder) const
{
    QVariantList out;
    const auto entries = QDir(folder).entryInfoList(
        QDir::AllEntries | QDir::NoDotAndDotDot, QDir::DirsFirst | QDir::Name | QDir::LocaleAware);
    for (const QFileInfo &entry : entries) {
        out.append(QVariantMap{
            {"name", entry.fileName()},
            {"path", entry.absoluteFilePath()},
            {"folder", entry.isDir()},
            {"size", double(entry.size())},
            {"modified", double(entry.lastModified().toMSecsSinceEpoch())},
        });
    }
    return out;
}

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
