#pragma once

#include <QJsonObject>
#include <QObject>

/*
 * The engine (native/wormhole-ut) for QML. A call gets a number at once, and
 * what it reports arrives as `event`s with that number, on Qt's own thread.
 * The calls and events are listed in native/wormhole-ut/src/lib.rs.
 */
class Engine : public QObject {
    Q_OBJECT

public:
    explicit Engine(QObject *parent = nullptr);

    // A new number, for a call that is a transfer of its own.
    Q_INVOKABLE int newId() { return ++m_lastId; }
    Q_INVOKABLE void call(int id, const QString &method, const QJsonObject &args);
    Q_INVOKABLE void cancel(int id);
    // Before the app ends: gives claimed codes back, which takes a moment.
    void finish();

signals:
    void event(int id, const QJsonObject &event);

private:
    int m_lastId = 0;
};
