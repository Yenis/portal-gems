#include "files.h"

#include <QCollator>
#include <QDateTime>
#include <QDir>
#include <QDirIterator>
#include <QFileInfo>
#include <QStandardPaths>
#include <QStorageInfo>
#include <QUrl>

#include <algorithm>
#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <sys/stat.h>
#include <thread>
#include <unistd.h>

// The package's name in it: the test app leaves the release's alone.
static const QString s_staged = QStringLiteral("." PG_PACKAGE "-");

static QString why()
{
    return QString::fromLocal8Bit(strerror(errno));
}

// Only ever a name, whatever the sender called it.
static bool isName(const QString &name)
{
    return !name.isEmpty() && name != "." && name != ".." && !name.contains('/')
        && !name.contains(QChar(0));
}

QString Files::home() const
{
    return QDir::homePath();
}

QString Files::downloads() const
{
    return QStandardPaths::writableLocation(QStandardPaths::DownloadLocation);
}

QVariantList Files::places() const
{
    QVariantList out;
    QStringList seen;
    const auto add = [&](const QString &path, const QString &name) {
        if (seen.contains(path) || !QFileInfo(path).isDir())
            return;
        seen.append(path);
        out.append(QVariantMap{{"name", name}, {"path", path}});
    };
    add(home(), QDir(home()).dirName());
    for (const auto where : {QStandardPaths::DownloadLocation, QStandardPaths::PicturesLocation,
                             QStandardPaths::MoviesLocation, QStandardPaths::MusicLocation,
                             QStandardPaths::DocumentsLocation}) {
        const QString path = QStandardPaths::writableLocation(where);
        add(path, QDir(path).dirName());
    }
    for (const QStorageInfo &disk : QStorageInfo::mountedVolumes()) {
        const QString path = disk.rootPath();
        if (disk.isReady() && (path.startsWith("/media/") || path.startsWith("/run/media/")))
            add(path, disk.displayName().isEmpty() || disk.displayName() == path
                    ? QDir(path).dirName() : disk.displayName());
    }
    return out;
}

static QVariantMap entryOf(const QFileInfo &entry)
{
    return {
        {"name", entry.fileName()},
        {"path", entry.absoluteFilePath()},
        {"folder", entry.isDir()},
        {"size", double(entry.size())},
        {"modified", double(entry.lastModified().toMSecsSinceEpoch())},
    };
}

QVariantMap Files::at(const QString &url) const
{
    // Without the slash a folder may end with, which would leave no name.
    const QFileInfo entry(QDir::cleanPath(QUrl(url).toLocalFile()));
    return (entry.isFile() || entry.isDir()) && entry.isReadable() ? entryOf(entry) : QVariantMap();
}

QVariantMap Files::look(const QString &folder, bool newestFirst, bool foldersOnly) const
{
    const QDir dir(folder);
    const QFileInfo self(dir.absolutePath());
    if (!self.isDir())
        return {{"error", QString::fromLocal8Bit(strerror(ENOENT))}};
    if (::access(QFile::encodeName(self.filePath()).constData(), R_OK | X_OK) < 0)
        return {{"error", why()}};

    // System leaves out what is no file: sockets, devices, broken links.
    auto entries = dir.entryInfoList(
        (foldersOnly ? QDir::Dirs : QDir::Dirs | QDir::Files) | QDir::NoDotAndDotDot, QDir::NoSort);
    QCollator order;
    order.setNumericMode(true);
    order.setCaseSensitivity(Qt::CaseInsensitive);
    std::sort(entries.begin(), entries.end(), [&](const QFileInfo &a, const QFileInfo &b) {
        if (a.isDir() != b.isDir())
            return a.isDir();
        if (newestFirst && a.lastModified() != b.lastModified())
            return a.lastModified() > b.lastModified();
        const int by = order.compare(a.fileName(), b.fileName());
        return by ? by < 0 : a.fileName() < b.fileName();
    });

    QVariantList out;
    for (const QFileInfo &entry : qAsConst(entries))
        out.append(entryOf(entry));
    return {
        {"path", self.filePath()},
        {"name", self.filePath() == "/" ? QString("/") : self.fileName()},
        {"parent", self.filePath() == "/" ? QString() : self.path()},
        {"writable", ::access(QFile::encodeName(self.filePath()).constData(), W_OK | X_OK) == 0},
        {"entries", out},
    };
}

QVariantMap Files::createFolder(const QString &parent, const QString &name) const
{
    if (!isName(name))
        return {{"error", QString::fromLocal8Bit(strerror(EINVAL))}};
    const QString path = QDir(parent).absoluteFilePath(name);
    if (::mkdir(QFile::encodeName(path).constData(), 0755) < 0)
        return {{"error", why()}};
    return {{"path", path}};
}

QString Files::stage(const QString &folder) const
{
    if (folder == downloads())
        QDir().mkpath(folder);
    QByteArray path = QFile::encodeName(folder + '/' + s_staged + "XXXXXX");
    return ::mkdtemp(path.data()) ? QFile::decodeName(path) : QString();
}

void Files::unstage(const QString &staged) const
{
    // Everything in it goes, so be sure what it is.
    if (!QFileInfo(staged).fileName().startsWith(s_staged))
        return;
    std::thread([staged] { QDir(staged).removeRecursively(); }).detach();
}

void Files::unstageOld(const QString &folder) const
{
    const auto old = QDir(folder).entryInfoList({s_staged + "??????"},
        QDir::Dirs | QDir::Hidden | QDir::NoSymLinks | QDir::NoDotAndDotDot);
    for (const QFileInfo &one : old)
        unstage(one.absoluteFilePath());
}

void Files::dropOldShared() const
{
    // Where Content Hub puts it, in a folder for each time (ContentImport.qml).
    // Those of the last hour stay: what is shared may be why the app starts.
    const QString hub = QStandardPaths::writableLocation(QStandardPaths::CacheLocation) + "/HubIncoming";
    const auto before = QDateTime::currentDateTime().addSecs(-3600);
    QStringList old;
    for (const QFileInfo &one : QDir(hub).entryInfoList(QDir::Dirs | QDir::NoSymLinks | QDir::NoDotAndDotDot)) {
        if (one.lastModified() < before)
            old.append(one.absoluteFilePath());
    }
    std::thread([old] {
        for (const QString &folder : old)
            QDir(folder).removeRecursively();
    }).detach();
}

QVariantList Files::staged(const QString &staged) const
{
    QVariantList out;
    const auto entries = QDir(staged).entryInfoList(
        QDir::AllEntries | QDir::Hidden | QDir::System | QDir::NoDotAndDotDot, QDir::NoSort);
    for (const QFileInfo &entry : entries)
        out.append(QVariantMap{{"name", entry.fileName()}, {"path", entry.absoluteFilePath()},
                               {"isFolder", entry.isDir() && !entry.isSymLink()}});
    return out;
}

QVariantMap Files::existing(const QString &folder, const QString &name) const
{
    const QFileInfo target(QDir(folder).absoluteFilePath(name));
    if (!isName(name) || !(target.exists() || target.isSymLink()))
        return {};
    if (!target.isDir())
        return {{"size", double(target.size())}};
    // Enough to say how much is at stake, and never long.
    double size = 0;
    int count = 0;
    QDirIterator inside(target.filePath(), QDir::Files | QDir::Hidden, QDirIterator::Subdirectories);
    while (inside.hasNext() && count++ < 20000) {
        inside.next();
        size += inside.fileInfo().size();
    }
    return {{"size", size}};
}

QVariantMap Files::place(const QString &from, const QString &folder,
                         const QString &name, bool overwrite) const
{
    if (!isName(name))
        return {{"error", QString::fromLocal8Bit(strerror(EINVAL))}};
    const QString to = QDir(folder).absoluteFilePath(name);
    const QByteArray source = QFile::encodeName(from), target = QFile::encodeName(to);

    // Unless there is one of that name, in one step.
    if (::renameat2(AT_FDCWD, source.constData(), AT_FDCWD, target.constData(), RENAME_NOREPLACE) == 0)
        return {{"path", to}};
    struct stat there;
    const int failed = errno;
    if (failed != EEXIST) {
        // EINVAL: a disk that has no such step, as some memory cards.
        if (failed != EINVAL)
            return {{"error", why()}};
        if (::lstat(target.constData(), &there) < 0) {
            if (::rename(source.constData(), target.constData()) == 0)
                return {{"path", to}};
            return {{"error", why()}};
        }
    }
    if (!overwrite)
        return {{"taken", true}};

    // The old one is kept beside the new one until that is in its place, and
    // goes with the staged folder.
    const QByteArray aside = QFile::encodeName(QFileInfo(from).path() + "/.replaced");
    if (::rename(target.constData(), aside.constData()) < 0)
        return {{"error", why()}};
    if (::rename(source.constData(), target.constData()) < 0) {
        const QString reason = why();
        ::rename(aside.constData(), target.constData());
        return {{"error", reason}};
    }
    return {{"path", to}};
}
