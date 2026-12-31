#include "engine.h"

#include <QJsonDocument>
#include <QMetaObject>

#include "wormhole_ut.h"

namespace {

// Called on the engine's threads, so it only passes on what it was given.
void onEvent(void *context, uint32_t id, const char *json)
{
    auto *engine = static_cast<Engine *>(context);
    const QByteArray text(json);
    QMetaObject::invokeMethod(engine, [engine, id, text] {
        emit engine->event(int(id), QJsonDocument::fromJson(text).object());
    }, Qt::QueuedConnection);
}

} // namespace

Engine::Engine(QObject *parent) : QObject(parent)
{
    // The one engine lives as long as the app (main.cpp).
    pg_init(onEvent, this);
}

void Engine::call(int id, const QString &method, const QJsonObject &args)
{
    pg_call(uint32_t(id), method.toUtf8().constData(),
            QJsonDocument(args).toJson(QJsonDocument::Compact).constData());
}

void Engine::cancel(int id)
{
    pg_cancel(uint32_t(id));
}

void Engine::finish()
{
    pg_finish(3000);
}
