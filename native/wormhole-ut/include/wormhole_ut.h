/* The PortalGems engine for the Ubuntu Touch app. See src/lib.rs. */
#ifndef WORMHOLE_UT_H
#define WORMHOLE_UT_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Everything a call reports, as JSON, under the number the call was given.
 * Comes from the engine's own threads; `json` is gone when it returns. */
typedef void (*pg_event_fn)(void *context, uint32_t id, const char *json);

/* Once, before anything else. */
void pg_init(pg_event_fn on_event, void *context);

/* Starts a call and returns at once. `args` is a JSON object. The last event
 * of every call is "done" or "failed". */
void pg_call(uint32_t id, const char *method, const char *args);

/* Ends the call, or gives up what it left waiting. */
void pg_cancel(uint32_t id);

/* Before the app ends: ends everything, and returns once the servers know,
 * or after `limit_ms`. */
void pg_finish(uint32_t limit_ms);

#ifdef __cplusplus
}
#endif

#endif
