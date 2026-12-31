#pragma once

#include <QObject>
#include <QVariant>

/*
 * The user's own files: looking through folders, and putting what was
 * received in its place. All of the app's access to them is here; the engine
 * reads what is sent and writes into the folder `stage` made.
 */
class Files : public QObject {
    Q_OBJECT
    Q_PROPERTY(QString home READ home CONSTANT)
    Q_PROPERTY(QString downloads READ downloads CONSTANT)

public:
    using QObject::QObject;

    QString home() const;
    QString downloads() const;

    // [{name, path}]: home, its usual folders, and memory cards.
    Q_INVOKABLE QVariantList places() const;
    // {path, name, parent, writable, entries: [{name, path, folder, size,
    // modified}]}, folders first and hidden entries left out; {error} for a
    // folder that cannot be read. `parent` is empty at the top.
    Q_INVOKABLE QVariantMap look(const QString &folder, bool newestFirst, bool foldersOnly) const;
    // An entry as `look` gives them, for a file another app named by its
    // address, or nothing if there is none that can be read.
    Q_INVOKABLE QVariantMap at(const QString &url) const;
    // {path} or {error}. A name with a slash in it is refused.
    Q_INVOKABLE QVariantMap createFolder(const QString &parent, const QString &name) const;

    // A hidden folder inside `folder`, for what is arriving: moving it out
    // when it is complete is one step on the same disk. Empty if nothing can
    // be saved there; Downloads is made if it is missing.
    Q_INVOKABLE QString stage(const QString &folder) const;
    // Takes one away with all that is in it, in the background.
    Q_INVOKABLE void unstage(const QString &staged) const;
    // Those a run that was ended left in `folder`.
    Q_INVOKABLE void unstageOld(const QString &folder) const;
    // What other apps shared with a run that ended before it gave it back. A
    // link to a file keeps its space taken after the file itself is deleted.
    Q_INVOKABLE void dropOldShared() const;
    // [{name, path, isFolder}], hidden ones too.
    Q_INVOKABLE QVariantList staged(const QString &staged) const;

    // {size}, or nothing if there is none of that name.
    Q_INVOKABLE QVariantMap existing(const QString &folder, const QString &name) const;
    // Moves `from`, which is in a staged folder, into `folder` as `name`:
    // {path}, {taken} if there is one of that name and `overwrite` is not
    // set, or {error}.
    Q_INVOKABLE QVariantMap place(const QString &from, const QString &folder,
                                  const QString &name, bool overwrite) const;
};
