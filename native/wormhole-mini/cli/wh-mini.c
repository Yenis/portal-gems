/* Host harness for wormhole-mini.
 *
 * Not the product - the product is the Symbian app. This exists so every
 * layer can be driven and debugged on a laptop, against a real mailbox
 * server, before any of it runs on a phone with no debugger.
 *
 * Usage:
 *   wh-mini [--host H] [--port P] [--path /v1] allocate
 *     Connect, bind, allocate a nameplate, print it, release it.
 *   wh-mini [...] verify --code N-word-word
 *     Run the full handshake on an existing code and print the verifier.
 *     Compare it with `wormhole send --verify` on the other side: matching
 *     verifiers mean both ends derived the same key.
 *   wh-mini [...] receive --code N-word-word [--relay-host H] [--relay-port P]
 *                         [--out DIR]
 *     The whole thing: handshake, offer, and the file itself.
 *   wh-mini [...] send --file PATH [--relay-host H] [--relay-port P]
 *     Allocate a code, print it, and send the file once a peer arrives.
 *   wh-mini [...] chat [--pairs FILE] [--device N]
 *     Chat with a paired device over standard input and output; see cmd_chat.
 *
 * --code may be given more than once, in which case receive runs each
 * transfer in turn WITHOUT restarting. That is what the phone does - the
 * application stays open between transfers - and it is the only way to
 * catch state that wrongly survives from one transfer to the next. */
/* Host harness: -std=c89 hides the POSIX declarations this needs. */
#define _POSIX_C_SOURCE 200112L

#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <dirent.h>
#include <unistd.h>
#include <errno.h>
#include <poll.h>

#include "../src/net.h"
#include "../src/ws.h"
#include "../src/json.h"
#include "../src/kdf.h"
#include "../src/mailbox.h"
#include "../src/xfer.h"
#include "../src/wordlist.h"
#include "../src/zip.h"
#include "../src/zipw.h"
#include "../src/pair.h"
#include "../src/paired.h"
#include "../src/chat.h"
#include "../src/base64.h"

#define APPID "lothar.com/wormhole/text-or-file-xfer"
#define RXCAP 65536
#define MSGCAP 65536

static unsigned char g_rx[RXCAP];
static char g_msg[MSGCAP];
static char g_out[4096];
static wh_xfer_bufs g_xfer;
static wh_inflate_state g_inflate;
static unsigned char g_cd[256UL * 1024UL];
static wh_mailbox_bufs g_mbufs;
static FILE *g_file;
static unsigned long g_last_pct = 999;

/* A wormhole side is five random bytes, hex encoded (core.rs::MySide). */
static void make_side(char side[11])
{
    unsigned char b[5];
    wh_net_random(b, sizeof(b));
    wh_hex(b, sizeof(b), side);
}

/* Read messages until one arrives whose "type" matches, printing everything
 * seen along the way. Returns 0 on success. */
static int wait_for(wh_ws *ws, const char *want)
{
    for (;;) {
        wh_json_val v;
        long n = wh_ws_recv_text(ws, g_msg, sizeof(g_msg));
        if (n == WH_WS_CLOSED) {
            fprintf(stderr, "server closed the connection\n");
            return -1;
        }
        if (n < 0) {
            fprintf(stderr, "websocket error\n");
            return -1;
        }
        printf("  <- %s\n", g_msg);

        if (wh_json_get(g_msg, (unsigned long)n, "type", &v) != 0) continue;
        if (wh_json_streq(&v, "error")) {
            fprintf(stderr, "server reported an error\n");
            return -1;
        }
        if (wh_json_streq(&v, want)) return 0;
    }
}

static int send_msg(wh_ws *ws, const char *json)
{
    printf("  -> %s\n", json);
    return wh_ws_send_text(ws, json, strlen(json));
}

/* Full handshake on an existing code, printing the verifier. */
static int cmd_verify(const char *host, unsigned int port, const char *path,
                      const char *code)
{
    wh_mailbox m;
    unsigned char verifier[32];
    char hex[65];
    int rc;

    wh_mailbox_init(&m, &g_mbufs);

    printf("connecting to ws://%s:%u%s\n", host, port, path);
    if (wh_mailbox_connect(&m, host, port, path, APPID) != 0) {
        fprintf(stderr, "connect/bind failed\n");
        return 1;
    }
    printf("bound as side %s\n", m.side);

    if (wh_mailbox_claim(&m, code) != 0) {
        fprintf(stderr, "claim failed (nameplate taken, or no such code)\n");
        return 1;
    }
    printf("claimed nameplate %s, mailbox %s\n", m.nameplate, m.mailbox);

    printf("waiting for the peer's pake message...\n");
    if (wh_mailbox_pake(&m, APPID, code) != 0) {
        fprintf(stderr, "pake exchange failed\n");
        wh_mailbox_close(&m, "errory");
        return 1;
    }
    wh_hex(m.key, sizeof(m.key), hex);
    printf("shared key derived\n");

    rc = wh_mailbox_version(&m);
    if (rc == -2) {
        fprintf(stderr, "\nWRONG CODE: their version phase did not decrypt\n");
        wh_mailbox_close(&m, "scary");
        return 1;
    }
    if (rc != 0) {
        fprintf(stderr, "version exchange failed\n");
        wh_mailbox_close(&m, "errory");
        return 1;
    }

    wh_derive_verifier(m.key, verifier);
    wh_hex(verifier, sizeof(verifier), hex);
    printf("\nverifier: %s\n", hex);

    wh_mailbox_close(&m, "happy");
    return 0;
}

static int file_sink(void *ctx, const unsigned char *data, unsigned long len)
{
    FILE *f = (FILE *)ctx;
    return fwrite(data, 1, (size_t)len, f) == (size_t)len ? 0 : -1;
}

static void show_progress(void *ctx, unsigned long done, unsigned long total)
{
    unsigned long pct = total ? (done * 100 / total) : 100;
    (void)ctx;
    if (pct != g_last_pct) {
        printf("\r  %lu%% (%lu / %lu bytes)", pct, done, total);
        fflush(stdout);
        g_last_pct = pct;
    }
}

typedef struct {
    FILE *f;
} TZipOut;

static int zip_out(void *ctx, const unsigned char *buf, unsigned long len)
{
    TZipOut *z = (TZipOut *)ctx;
    return fwrite(buf, 1, (size_t)len, z->f) == (size_t)len ? 0 : -1;
}

/* Join into `dst`, refusing rather than truncating. Checking the result is
 * both the honest way to bound a path and the only way to convince the
 * compiler, which cannot see a separate length guard. */
static int join(char *dst, unsigned long cap, const char *a, const char *sep,
                const char *b)
{
    int n = snprintf(dst, (size_t)cap, "%s%s%s", a, sep, b);
    return (n < 0 || (unsigned long)n >= cap) ? -1 : 0;
}

/* Walk `dir` and add everything under it to the archive.
 *
 * Entry paths are relative to the root with no top-level component, which
 * is what the engine produces and what the reference client expects.
 * Directories are recorded so empty ones survive; symlinks are skipped
 * because they cannot be represented portably and could point outside the
 * tree entirely. */
static int zip_tree(wh_zipw *w, const char *dir, const char *prefix,
                    unsigned long *files, unsigned long *bytes)
{
    DIR *d = opendir(dir);
    struct dirent *e;

    if (!d) return -1;

    while ((e = readdir(d)) != NULL) {
        /* Roomy enough that the guards below, not the buffer, decide when a
         * path is too long. */
        char path[1600];
        char rel[1600];
        struct stat st;

        if (strcmp(e->d_name, ".") == 0 || strcmp(e->d_name, "..") == 0) continue;
        if (join(path, sizeof(path), dir, "/", e->d_name) != 0 ||
            join(rel, sizeof(rel), prefix, "", e->d_name) != 0) {
            closedir(d);
            return -1;
        }

        if (lstat(path, &st) != 0) { closedir(d); return -1; }
        if (S_ISLNK(st.st_mode)) continue;

        if (S_ISDIR(st.st_mode)) {
            char subprefix[1600];
            char dirent_name[1600];
            if (join(dirent_name, sizeof(dirent_name), rel, "/", "") != 0) {
                closedir(d);
                return -1;
            }
            if (wh_zipw_add_dir(w, dirent_name) != WH_ZIPW_OK) { closedir(d); return -1; }
            if (join(subprefix, sizeof(subprefix), rel, "/", "") != 0) {
                closedir(d);
                return -1;
            }
            if (zip_tree(w, path, subprefix, files, bytes) != 0) { closedir(d); return -1; }
        } else if (S_ISREG(st.st_mode)) {
            FILE *f = fopen(path, "rb");
            unsigned char buf[8192];
            size_t n;
            if (!f) { closedir(d); return -1; }
            if (wh_zipw_begin_file(w, rel) != WH_ZIPW_OK) { fclose(f); closedir(d); return -1; }
            while ((n = fread(buf, 1, sizeof(buf), f)) > 0) {
                if (wh_zipw_write(w, buf, (unsigned long)n) != WH_ZIPW_OK) {
                    fclose(f); closedir(d); return -1;
                }
                *bytes += (unsigned long)n;
            }
            fclose(f);
            if (wh_zipw_end_file(w) != WH_ZIPW_OK) { closedir(d); return -1; }
            (*files)++;
        }
    }
    closedir(d);
    return 0;
}

static long file_source(void *ctx, unsigned char *buf, unsigned long cap)
{
    FILE *f = (FILE *)ctx;
    size_t n = fread(buf, 1, (size_t)cap, f);
    if (n == 0 && ferror(f)) return -1;
    return (long)n;
}

/* Everything the mailbox and transfer layers need, shared by both
 * directions. Static rather than stack: see wh_mailbox_bufs. */
static int handshake(wh_mailbox *m, const char *host, unsigned int port,
                     const char *path, const char *code)
{
    int rc;
    if (wh_mailbox_pake(m, APPID, code) != 0) {
        fprintf(stderr, "pake failed\n");
        return -1;
    }
    rc = wh_mailbox_version(m);
    if (rc == -2) {
        fprintf(stderr, "WRONG CODE\n");
        return -1;
    }
    if (rc != 0) {
        fprintf(stderr, "version exchange failed\n");
        return -1;
    }
    (void)host; (void)port; (void)path;
    return 0;
}

static int cmd_send_text(const char *host, unsigned int port, const char *path,
                         const char *text, const char *fixed_code)
{
    wh_mailbox m;
    char code[WH_CODE_MAX];
    int rc;

    wh_mailbox_init(&m, &g_mbufs);

    printf("connecting to ws://%s:%u%s\n", host, port, path);
    if (wh_mailbox_connect(&m, host, port, path, APPID) != 0) {
        fprintf(stderr, "connect/bind failed\n");
        return 1;
    }

    if (fixed_code) {
        strncpy(code, fixed_code, sizeof(code) - 1);
        code[sizeof(code) - 1] = '\0';
        if (wh_mailbox_claim(&m, code) != 0) {
            fprintf(stderr, "claim failed\n");
            return 1;
        }
    } else if (wh_mailbox_allocate(&m, code, sizeof(code)) != 0) {
        fprintf(stderr, "could not allocate a code\n");
        return 1;
    }

    printf("\nwormhole code: %s\n\n", code);
    printf("waiting for the other side...\n");

    if (handshake(&m, host, port, path, code) != 0) {
        wh_mailbox_close(&m, "errory");
        return 1;
    }
    printf("key confirmed, sending the message\n");

    rc = wh_xfer_send_text(&m, text);
    if (rc == -4) {
        fprintf(stderr, "the message is too long to fit one mailbox message\n");
        wh_mailbox_close(&m, "errory");
        return 1;
    }
    if (rc == -2) {
        fprintf(stderr, "the other side refused the message\n");
        wh_mailbox_close(&m, "errory");
        return 1;
    }
    if (rc != 0) {
        fprintf(stderr, "sending the message failed\n");
        wh_mailbox_close(&m, "errory");
        return 1;
    }

    printf("message delivered\n");
    wh_mailbox_close(&m, "happy");
    return 0;
}

static int cmd_send(const char *host, unsigned int port, const char *path,
                    const char *filepath, const char *relay_host,
                    unsigned int relay_port)
{
    wh_mailbox m;
    char code[WH_CODE_MAX];
    char zippath[1024];
    const char *base;
    unsigned long size;
    unsigned long num_files = 0, num_bytes = 0;
    struct stat st;
    int is_dir = 0;
    FILE *f;
    int rc;

    if (stat(filepath, &st) == 0 && S_ISDIR(st.st_mode)) is_dir = 1;

    if (is_dir) {
        /* Zip the tree to a staging file first. The engine does the same:
         * the offer has to state the archive's size before a byte of it
         * goes out. */
        wh_zipw w;
        TZipOut out;

        snprintf(zippath, sizeof(zippath), "%s.portalgems.zip", filepath);
        out.f = fopen(zippath, "wb");
        if (!out.f) {
            fprintf(stderr, "cannot stage the archive at %s\n", zippath);
            return 1;
        }
        wh_zipw_init(&w, zip_out, &out, g_cd, sizeof(g_cd));
        if (zip_tree(&w, filepath, "", &num_files, &num_bytes) != 0 ||
            wh_zipw_finish(&w) != WH_ZIPW_OK) {
            fclose(out.f);
            remove(zippath);
            fprintf(stderr, "could not build the archive\n");
            return 1;
        }
        fclose(out.f);
        printf("zipped %lu files, %lu bytes\n", num_files, num_bytes);
        filepath = zippath;
    }

    f = fopen(filepath, "rb");
    if (!f) {
        fprintf(stderr, "cannot open %s\n", filepath);
        return 1;
    }
    if (fseek(f, 0, SEEK_END) != 0) { fclose(f); return 1; }
    size = (unsigned long)ftell(f);
    rewind(f);

    /* Offer the bare name, never the path we happened to read it from. */
    base = strrchr(filepath, '/');
    base = base ? base + 1 : filepath;
    if (is_dir) {
        /* For a folder the offer carries the folder's own name, not the
         * staging file's. */
        static char dirbase[256];
        const char *p = strrchr(zippath, '/');
        unsigned long n;
        p = p ? p + 1 : zippath;
        n = (unsigned long)(strstr(p, ".portalgems.zip") - p);
        if (n >= sizeof(dirbase)) n = sizeof(dirbase) - 1;
        memcpy(dirbase, p, n);
        dirbase[n] = '\0';
        base = dirbase;
    }

    wh_mailbox_init(&m, &g_mbufs);

    printf("connecting to ws://%s:%u%s\n", host, port, path);
    if (wh_mailbox_connect(&m, host, port, path, APPID) != 0) {
        fprintf(stderr, "connect/bind failed\n");
        fclose(f);
        return 1;
    }

    if (wh_mailbox_allocate(&m, code, sizeof(code)) != 0) {
        fprintf(stderr, "could not allocate a code\n");
        fclose(f);
        return 1;
    }

    printf("\nwormhole code: %s\n\n", code);
    printf("waiting for the other side...\n");

    if (handshake(&m, host, port, path, code) != 0) {
        wh_mailbox_close(&m, "errory");
        fclose(f);
        return 1;
    }
    if (is_dir) {
        printf("key confirmed, offering folder %s (%lu files, %lu bytes)\n",
               base, num_files, num_bytes);
    } else {
        printf("key confirmed, offering %s (%lu bytes)\n", base, size);
    }

    if (is_dir) {
        rc = wh_xfer_send_folder(&m, APPID, base, size, num_files, num_bytes,
                                 relay_host, relay_port, &g_xfer,
                                 file_source, f, show_progress, 0);
    } else {
        rc = wh_xfer_send_file(&m, APPID, base, size, relay_host, relay_port,
                               &g_xfer, file_source, f, show_progress, 0);
    }
    fclose(f);
    if (is_dir) remove(zippath);
    printf("\n");

    if (rc == -2) {
        fprintf(stderr, "the other side declined\n");
        wh_mailbox_close(&m, "errory");
        return 1;
    }
    if (rc == -3) {
        fprintf(stderr, "CHECKSUM MISMATCH: what they received is not what we sent\n");
        wh_mailbox_close(&m, "errory");
        return 1;
    }
    if (rc != 0) {
        fprintf(stderr, "transfer failed\n");
        wh_mailbox_close(&m, "errory");
        return 1;
    }

    printf("sent, and the other side confirmed the checksum\n");
    wh_mailbox_close(&m, "happy");
    return 0;
}

/* mkdir -p for the directory part of a path. */
static int make_parents(const char *path)
{
    char buf[1024];
    unsigned long i;

    if (strlen(path) >= sizeof(buf)) return -1;
    strcpy(buf, path);
    for (i = 1; buf[i]; i++) {
        if (buf[i] == '/') {
            buf[i] = '\0';
            if (mkdir(buf, 0755) != 0 && errno != EEXIST) return -1;
            buf[i] = '/';
        }
    }
    return 0;
}

typedef struct {
    FILE *f;
    unsigned long written;
    unsigned long cap;
} TUnpackSink;

static int unpack_sink(void *ctx, const unsigned char *data, unsigned long len)
{
    TUnpackSink *u = (TUnpackSink *)ctx;
    if (u->written + len > u->cap) return -1;   /* past the bomb cap */
    u->written += len;
    if (!u->f) return 0;
    return fwrite(data, 1, (size_t)len, u->f) == (size_t)len ? 0 : -1;
}

static long zipfile_read(void *ctx, unsigned long offset, unsigned char *buf,
                         unsigned long len)
{
    FILE *f = (FILE *)ctx;
    if (fseek(f, (long)offset, SEEK_SET) != 0) return -1;
    return (long)fread(buf, 1, (size_t)len, f);
}

/* rm -r, for the staging directory of a bundle. */
static void remove_tree(const char *path)
{
    DIR *d = opendir(path);
    struct dirent *e;
    char child[1024];

    if (!d) {
        remove(path);
        return;
    }
    while ((e = readdir(d)) != 0) {
        if (strcmp(e->d_name, ".") == 0 || strcmp(e->d_name, "..") == 0) continue;
        if (strlen(path) + strlen(e->d_name) + 2 > sizeof(child)) continue;
        strcpy(child, path);
        strcat(child, "/");
        strcat(child, e->d_name);
        remove_tree(child);
    }
    closedir(d);
    rmdir(path);
}

/* Move each top-level item of an unpacked bundle from `stage` into `outdir`
 * under the first name nothing there has - see wh_numbered_name. Counts
 * what landed; an item that cannot be moved is left for the caller's
 * cleanup and shows as the difference from `expected`. */
static void land_bundle(const char *stage, const char *outdir,
                        unsigned long *files, unsigned long *folders,
                        unsigned long *expected)
{
    DIR *d = opendir(stage);
    struct dirent *e;

    if (!d) return;
    while ((e = readdir(d)) != 0) {
        char from[1024], to[1024], name[300];
        struct stat st;
        unsigned long n;
        int is_dir;

        if (strcmp(e->d_name, ".") == 0 || strcmp(e->d_name, "..") == 0) continue;
        if (strlen(stage) + strlen(e->d_name) + 2 > sizeof(from)) continue;
        strcpy(from, stage);
        strcat(from, "/");
        strcat(from, e->d_name);
        if (lstat(from, &st) != 0) continue;
        is_dir = S_ISDIR(st.st_mode);
        if (!is_dir && !S_ISREG(st.st_mode)) continue;
        (*expected)++;

        for (n = 0; n < 1000; n++) {
            if (wh_numbered_name(e->d_name, is_dir, n, name, sizeof(name)) != 0) break;
            if (strlen(outdir) + strlen(name) + 2 > sizeof(to)) break;
            strcpy(to, outdir);
            strcat(to, "/");
            strcat(to, name);
            if (lstat(to, &st) != 0) {
                if (rename(from, to) == 0) {
                    if (is_dir) (*folders)++;
                    else (*files)++;
                }
                break;
            }
        }
    }
    closedir(d);
}

/* Unpack a staged archive into `dest`, refusing unsafe names and stopping
 * at the caller's cap. */
static int unpack_zip(const char *zip_path, const char *dest,
                      unsigned long cap, unsigned long max_entries)
{
    FILE *zf = fopen(zip_path, "rb");
    wh_zip zip;
    wh_zip_iter it;
    wh_zip_entry entry;
    unsigned long total = 0;
    long size;
    int rc, count = 0;

    if (!zf) return -1;
    fseek(zf, 0, SEEK_END);
    size = ftell(zf);
    rewind(zf);

    if (wh_zip_open(&zip, zipfile_read, zf, (unsigned long)size) != WH_ZIP_OK) {
        fclose(zf);
        fprintf(stderr, "not a readable zip\n");
        return -1;
    }
    /* Before anything is created, so that an archive over the limit leaves
     * nothing behind. */
    if (zip.entries > max_entries) {
        fclose(zf);
        fprintf(stderr, "archive holds far more entries than it claimed\n");
        return -1;
    }

    if (mkdir(dest, 0755) != 0 && errno != EEXIST) {
        fclose(zf);
        return -1;
    }

    rc = wh_zip_first(&zip, &it, &entry);
    while (rc == WH_ZIP_OK) {
        char path[1024];
        TUnpackSink sink;

        if (!wh_zip_name_is_safe(entry.name)) {
            fprintf(stderr, "refusing unsafe entry: %s\n", entry.name);
            fclose(zf);
            return -1;
        }
        if (join(path, sizeof(path), dest, "/", entry.name) != 0) {
            fclose(zf);
            return -1;
        }

        if (entry.is_dir) {
            make_parents(path);
            mkdir(path, 0755);
            rc = wh_zip_next(&zip, &it, &entry);
            continue;
        }

        if (make_parents(path) != 0) { fclose(zf); return -1; }
        sink.f = fopen(path, "wb");
        sink.written = 0;
        sink.cap = cap > total ? cap - total : 0;
        if (!sink.f) { fclose(zf); return -1; }

        if (wh_zip_extract(&zip, &entry, &g_inflate, unpack_sink, &sink) != WH_ZIP_OK) {
            fclose(sink.f);
            fclose(zf);
            fprintf(stderr, "entry failed: %s\n", entry.name);
            return -1;
        }
        fclose(sink.f);
        total += sink.written;
        count++;

        rc = wh_zip_next(&zip, &it, &entry);
    }
    fclose(zf);
    if (rc < 0) return -1;

    printf("unpacked %d files, %lu bytes\n", count, total);
    return 0;
}

static int cmd_receive(const char *host, unsigned int port, const char *path,
                       const char *code, const char *relay_host,
                       unsigned int relay_port, const char *outdir)
{
    wh_mailbox m;
    wh_offer offer;
    char destpath[512];
    int rc;

    wh_mailbox_init(&m, &g_mbufs);

    printf("connecting to ws://%s:%u%s\n", host, port, path);
    if (wh_mailbox_connect(&m, host, port, path, APPID) != 0) {
        fprintf(stderr, "connect/bind failed\n");
        return 1;
    }
    if (wh_mailbox_claim(&m, code) != 0) {
        fprintf(stderr, "claim failed\n");
        return 1;
    }
    printf("claimed nameplate %s\n", m.nameplate);

    if (wh_mailbox_pake(&m, APPID, code) != 0) {
        fprintf(stderr, "pake failed\n");
        wh_mailbox_close(&m, "errory");
        return 1;
    }
    rc = wh_mailbox_version(&m);
    if (rc == -2) {
        fprintf(stderr, "WRONG CODE\n");
        wh_mailbox_close(&m, "scary");
        return 1;
    }
    if (rc != 0) {
        fprintf(stderr, "version exchange failed\n");
        wh_mailbox_close(&m, "errory");
        return 1;
    }
    printf("key confirmed\n");

    if (wh_xfer_await_offer(&m, relay_host, relay_port, &offer) != 0) {
        fprintf(stderr, "no usable offer\n");
        wh_mailbox_close(&m, "errory");
        return 1;
    }

    if (offer.is_text) {
        printf("message:\n%s\n", offer.text);
        wh_mailbox_close(&m, "happy");
        return 0;
    }

    {
        int h;
        printf("peer offers %d direct hint(s)", offer.peer.count);
        for (h = 0; h < offer.peer.count; h++) {
            printf("%s%s:%u", h == 0 ? ": " : ", ",
                   offer.peer.hint[h].host, offer.peer.hint[h].port);
        }
        printf("\n");
    }

    if (offer.is_loose) {
        char items[64];
        wh_items_text(offer.loose_files, offer.loose_folders, items, sizeof(items));
        printf("offer: %s (%lu files in all, %lu bytes, %lu zipped)\n",
               items, offer.num_files, offer.num_bytes, offer.filesize);
        /* Staged under a name of our own: a bundle's `dirname` is only the
         * folder name for clients that do not unpack it loose. */
        strcpy(offer.filename, ".wh-bundle");
    } else if (offer.is_directory) {
        printf("offer: folder %s (%lu files, %lu bytes, %lu zipped)\n",
               offer.dirname, offer.num_files, offer.num_bytes, offer.filesize);
        strcpy(offer.filename, offer.dirname);
    } else {
        printf("offer: %s (%lu bytes)\n", offer.filename, offer.filesize);
    }

    /* The filename comes from the network. Anything with a path separator
     * is refused rather than sanitised, so nothing can be written outside
     * the destination directory. */
    if (strchr(offer.filename, '/') || strchr(offer.filename, '\\') ||
        offer.filename[0] == '\0' || strcmp(offer.filename, "..") == 0) {
        fprintf(stderr, "refusing suspicious filename\n");
        wh_xfer_reject(&m, "bad filename");
        wh_mailbox_close(&m, "errory");
        return 1;
    }

    if (strlen(outdir) + strlen(offer.filename) + 8 > sizeof(destpath)) {
        fprintf(stderr, "destination path too long\n");
        return 1;
    }
    strcpy(destpath, outdir);
    strcat(destpath, "/");
    strcat(destpath, offer.filename);
    /* A folder arrives as a zip, staged next to where it will be unpacked. */
    if (offer.is_directory) strcat(destpath, ".zip");

    g_file = fopen(destpath, "wb");
    if (!g_file) {
        fprintf(stderr, "cannot open %s for writing\n", destpath);
        wh_mailbox_close(&m, "errory");
        return 1;
    }

    printf("connecting to relay tcp://%s:%u\n", relay_host, relay_port);
    rc = wh_xfer_accept(&m, APPID, &offer, relay_host, relay_port, &g_xfer,
                        file_sink, g_file, show_progress, 0);
    fclose(g_file);
    printf("\n");

    if (rc != 0) {
        fprintf(stderr, "transfer failed\n");
        wh_mailbox_close(&m, "errory");
        return 1;
    }

    if (offer.is_loose) {
        /* Unpacked whole into a staging directory first, then each item
         * moved out under a name nothing else has: a transfer that fails
         * leaves the destination as it was, and one that succeeds never
         * overwrites or merges. */
        char stage[512];
        unsigned long files = 0, folders = 0, expected = 0;
        char items[64];
        strcpy(stage, outdir);
        strcat(stage, "/.wh-bundle.d");
        remove_tree(stage);
        if (unpack_zip(destpath, stage, wh_unpack_cap(offer.num_bytes),
                       wh_entry_cap(offer.num_files)) != 0) {
            fprintf(stderr, "could not unpack the bundle\n");
            remove_tree(stage);
            remove(destpath);
            wh_mailbox_close(&m, "errory");
            return 1;
        }
        remove(destpath);
        land_bundle(stage, outdir, &files, &folders, &expected);
        remove_tree(stage);
        wh_items_text(files, folders, items, sizeof(items));
        if (files + folders < expected) {
            fprintf(stderr, "only %lu of %lu items could be saved\n",
                    files + folders, expected);
            wh_mailbox_close(&m, "happy");
            return 1;
        }
        printf("received %s into %s\n", items, outdir);
    } else if (offer.is_directory) {
        char folder[512];
        strcpy(folder, outdir);
        strcat(folder, "/");
        strcat(folder, offer.dirname);
        if (unpack_zip(destpath, folder, wh_unpack_cap(offer.num_bytes),
                       wh_entry_cap(offer.num_files)) != 0) {
            fprintf(stderr, "could not unpack the folder\n");
            wh_mailbox_close(&m, "errory");
            return 1;
        }
        remove(destpath);
        printf("received folder %s\n", folder);
    } else {
        printf("received %s\n", destpath);
    }
    wh_mailbox_close(&m, "happy");
    return 0;
}

/* ---- Pairing -------------------------------------------------------------
 *
 * The same flows the apps run, so the C side can be tested against a real
 * desktop instance before any of it goes near a phone:
 *
 *   pair-host      allocate a code, send the invitation through it as a text
 *                  message, then wait for the handshake on the derived code
 *   pair-join      receive an invitation over a code, then send the handshake
 *   pairs          list stored pairings with the code each derives right now -
 *                  compare with the desktop's PG_SMOKE_DUMP_PAIRCODE
 *   paired-send    send a file (--file) or a message (--text) to a paired
 *                  device; --attempt N uses one of the later codes of the
 *                  bucket, as a sender does after a send it never finished
 *   paired-receive receive a file or a message from a paired device
 *
 * Pairing and paired transfers rotate the secret as the apps do
 * (src/rotate.h), and --stop-after-handshake stops a paired transfer once
 * its handshake is stored. Pairings live in a plain file, one per line (see
 * pairs_load). That is fine for a test tool and nothing more; the phone
 * keeps its pairings in its private directory. */

#define MAX_PAIRS 16

/* One stored pairing. The secrets are rotation's slots (src/rotate.h); a
 * pairing made before rotation is one with only a base. */
typedef struct {
    char name[WH_PAIR_NAME_MAX];
    char label[WH_PAIR_NAME_MAX];
    wh_rot_slots slots;
    char role[8];               /* "first", "second", or "" before roles */
    unsigned long max_text;     /* the other side's text ceiling, 0 unknown */
} cli_pair;

static cli_pair g_pairs[MAX_PAIRS];
static int g_pair_count;

/* With --stop-after-handshake, a paired send or receive stores the handshake
 * and stops there, as a device that crashed or lost the connection before
 * the payload: for trying the rules' hard cases against a real peer. */
static int g_stop_after_handshake;

/* What to call a pairing: the local rename if it has one, else its own name. */
static const char *pair_label(int i)
{
    return g_pairs[i].label[0] ? g_pairs[i].label : g_pairs[i].name;
}

/* Cut `line` at the next tab, returning what follows it (or the end). */
static char *next_field(char *line)
{
    char *tab = strchr(line, '\t');
    if (!tab) return line + strlen(line);
    *tab = '\0';
    return tab + 1;
}

static void copy_field(char *dst, unsigned long cap, const char *src)
{
    strncpy(dst, src, cap - 1);
    dst[cap - 1] = '\0';
}

static int read_secret(const char *field, unsigned char out[WH_PAIR_SECRET_LEN])
{
    return field[0] &&
           wh_base64url_decode(field, strlen(field), out, WH_PAIR_SECRET_LEN) == WH_PAIR_SECRET_LEN;
}

/* One pairing per line, tab-separated:
 *
 *   <base>  <name>  <label>  <candidate>  <old>  <role>  <ceiling>
 *
 * secrets as base64url, empty fields for what a pairing does not have. The
 * first three are the shape the phone has always written, label optional,
 * so a line from before rotation reads as a pairing with only a base, and a
 * reader that knows only those three still finds them. */
static int pairs_load(const char *file)
{
    FILE *f = fopen(file, "r");
    char line[1024];
    g_pair_count = 0;
    if (!f) return 0;
    while (g_pair_count < MAX_PAIRS && fgets(line, sizeof(line), f)) {
        cli_pair *p = &g_pairs[g_pair_count];
        char *name, *label, *cand, *old, *role, *mt;
        char *nl = strchr(line, '\n');
        if (nl) *nl = '\0';
        if (!strchr(line, '\t')) continue;
        memset(p, 0, sizeof(*p));
        name = next_field(line);
        label = next_field(name);
        cand = next_field(label);
        old = next_field(cand);
        role = next_field(old);
        mt = next_field(role);
        next_field(mt);
        if (!read_secret(line, p->slots.base)) continue;
        copy_field(p->name, sizeof(p->name), name);
        copy_field(p->label, sizeof(p->label), label);
        p->slots.has_candidate = read_secret(cand, p->slots.candidate);
        p->slots.has_old = read_secret(old, p->slots.old);
        if (strcmp(role, "first") == 0 || strcmp(role, "second") == 0) {
            copy_field(p->role, sizeof(p->role), role);
        }
        p->max_text = (unsigned long)strtoul(mt, 0, 10);
        g_pair_count++;
    }
    fclose(f);
    return g_pair_count;
}

static void put_secret(FILE *f, int have, const unsigned char secret[WH_PAIR_SECRET_LEN])
{
    char b64[64];
    if (have && wh_base64url_encode(secret, WH_PAIR_SECRET_LEN, b64, sizeof(b64)) > 0) {
        fputs(b64, f);
    }
}

/* Every pairing, written to a temporary file and renamed over the old one,
 * so a crash leaves either the old list or the new one, never half of it. */
static int pairs_save(const char *file)
{
    char tmp[1024];
    FILE *f;
    int i;

    if (strlen(file) + 5 > sizeof(tmp)) return -1;
    strcpy(tmp, file);
    strcat(tmp, ".new");
    f = fopen(tmp, "w");
    if (!f) return -1;
    for (i = 0; i < g_pair_count; i++) {
        const cli_pair *p = &g_pairs[i];
        put_secret(f, 1, p->slots.base);
        fprintf(f, "\t%s\t%s\t", p->name, p->label);
        put_secret(f, p->slots.has_candidate, p->slots.candidate);
        fputc('\t', f);
        put_secret(f, p->slots.has_old, p->slots.old);
        fprintf(f, "\t%s\t", p->role);
        if (p->max_text) fprintf(f, "%lu", p->max_text);
        fputc('\n', f);
    }
    if (fclose(f) != 0) { remove(tmp); return -1; }
    return rename(tmp, file) == 0 ? 0 : -1;
}

static int pairs_add(const char *file, const char *name,
                     const unsigned char secret[WH_PAIR_SECRET_LEN],
                     const char *role, unsigned long max_text)
{
    cli_pair *p;
    unsigned long i;

    pairs_load(file);
    if (g_pair_count >= MAX_PAIRS) return -1;
    p = &g_pairs[g_pair_count++];
    memset(p, 0, sizeof(*p));
    /* One pairing per line, so neither a tab nor a newline may survive into
     * the name the peer chose for itself. */
    for (i = 0; name[i] && i + 1 < sizeof(p->name); i++) {
        p->name[i] = (name[i] == '\t' || name[i] == '\n' || name[i] == '\r') ? ' ' : name[i];
    }
    p->name[i] = '\0';
    memcpy(p->slots.base, secret, WH_PAIR_SECRET_LEN);
    copy_field(p->role, sizeof(p->role), role);
    p->max_text = max_text;
    return pairs_save(file);
}

/* Store a pairing's slots: the one write of each step of an exchange. */
static int pairs_store_slots(const char *file, int device, const wh_rot_slots *slots)
{
    g_pairs[device].slots = *slots;
    if (pairs_save(file) != 0) {
        fprintf(stderr, "could not store the pairing\n");
        return -1;
    }
    return 0;
}

static void print_fp(int have, const unsigned char secret[WH_PAIR_SECRET_LEN])
{
    char fp[WH_ROT_FP_LEN + 1];
    if (!have) { fputs("-", stdout); return; }
    wh_rot_fingerprint(secret, fp);
    fputs(fp, stdout);
}

static int cmd_pairs(const char *pairsfile)
{
    int n = pairs_load(pairsfile), i, k;
    unsigned long b = wh_pair_bucket(wh_net_unix_time());
    char code[WH_PAIR_CODE_MAX];
    for (i = 0; i < n; i++) {
        const cli_pair *p = &g_pairs[i];
        wh_pair_derive_code(p->slots.base, b, code);
        printf("PAIR-DERIVED:%d:%s:%s\n", i, pair_label(i), code);
        /* The fingerprint of each secret - base, candidate, old - as the
         * desktop's PG_SMOKE_DUMP_PAIRCODE prints it, so the two can be
         * compared after a rotation without printing a secret. */
        printf("PAIR-SLOTS:%s:", pair_label(i));
        print_fp(1, p->slots.base);
        fputs(",", stdout);
        print_fp(p->slots.has_candidate, p->slots.candidate);
        fputs(",", stdout);
        print_fp(p->slots.has_old, p->slots.old);
        printf(":role=%s:mt=", p->role[0] ? p->role : "-");
        if (p->max_text) printf("%lu\n", p->max_text); else printf("-\n");
        for (k = -1; k <= 1; k++) {
            unsigned int a;
            wh_pair_derive_code(p->slots.base, b + (unsigned long)k, code);
            printf("PAIR-CANDIDATE:%d:%d:%s\n", i, k, code);
            /* The codes a sender moves to after a failed send. */
            for (a = 1; a < WH_PAIR_CODE_ATTEMPTS; a++) {
                wh_pair_derive_attempt(p->slots.base, b + (unsigned long)k, a, code);
                printf("PAIR-ATTEMPT:%d:%d:%u:%s\n", i, k, a, code);
            }
        }
    }
    if (n == 0) printf("no pairings in %s\n", pairsfile);
    return 0;
}

/* Wait for the joining device's handshake on the codes derived from
 * `secret`, and return its name, its text ceiling, and the secret to store
 * the pairing with. */
static int receive_handshake(const wh_paired_server *srv, const char *relay_host,
                             unsigned int relay_port,
                             const unsigned char secret[WH_PAIR_SECRET_LEN],
                             char *name, unsigned long cap, unsigned long *max_text,
                             unsigned char stored[WH_PAIR_SECRET_LEN])
{
    wh_mailbox m;
    wh_offer offer;
    wh_rot_hello hello;
    wh_rot_meeting meeting;
    char code[WH_PAIR_CODE_MAX];
    int met, rc;

    /* The pairing is the first rotation: both sides say so, made from the
     * pairing secret, and store the next secret once it has completed. */
    wh_rot_hello_for(secret, 1, &hello);
    wh_mailbox_init(&m, &g_mbufs);
    rc = wh_paired_open_receiver(&m, srv, secret, 1, code, &met, &hello, &meeting);
    if (rc == -3) { fprintf(stderr, "no handshake arrived in time\n"); return -1; }
    if (rc != 0) { fprintf(stderr, "could not look for the handshake\n"); return -1; }
    printf("handshake arriving on %s\n", code);
    if (wh_rot_pairing_secret(secret, &meeting, stored) != WH_ROT_OK) {
        fprintf(stderr, "the other device is on another pairing secret\n");
        wh_paired_close_refused(&m);
        return -1;
    }

    if (wh_xfer_await_offer(&m, relay_host, relay_port, &offer) != 0) {
        fprintf(stderr, "that was not a pairing handshake\n");
        wh_mailbox_close(&m, "errory");
        return -1;
    }
    /* The handshake is a message, so it is already here: the offer carried
     * it. A file offered in its place is not taken. */
    if (!offer.is_text) {
        fprintf(stderr, "that was not a pairing handshake\n");
        wh_xfer_reject(&m, "not a pairing handshake");
        wh_mailbox_close(&m, "errory");
        return -1;
    }
    wh_mailbox_close(&m, "happy");
    if (wh_pair_handshake_decode(offer.text, strlen(offer.text), name, cap, max_text) != 0) {
        fprintf(stderr, "malformed handshake\n");
        return -1;
    }
    return 0;
}

static int cmd_pair_host(const wh_paired_server *srv, const char *relay_host,
                         unsigned int relay_port, const char *myname,
                         const char *pairsfile)
{
    wh_mailbox m;
    wh_pair_payload p;
    char invitation[WH_PAIR_PAYLOAD_MAX];
    char code[WH_CODE_MAX];
    char peer[WH_PAIR_NAME_MAX];
    unsigned char stored[WH_PAIR_SECRET_LEN];
    unsigned long peer_max = 0;
    int rc;

    strncpy(p.name, myname, sizeof(p.name) - 1);
    p.name[sizeof(p.name) - 1] = '\0';
    wh_net_random(p.secret, WH_PAIR_SECRET_LEN);
    /* The longest text we can receive. */
    p.max_text = WH_TEXT_MAX;
    if (wh_pair_encode(&p, invitation, sizeof(invitation)) < 0) return 1;

    wh_mailbox_init(&m, &g_mbufs);
    if (wh_mailbox_connect(&m, srv->host, srv->port, srv->path, APPID) != 0 ||
        wh_mailbox_allocate(&m, code, sizeof(code)) != 0) {
        fprintf(stderr, "could not get a code\n");
        return 1;
    }
    printf("PAIR-CODE:%s\n", code);
    printf("enter this code on the other device\n");

    if (handshake(&m, srv->host, srv->port, srv->path, code) != 0) {
        wh_mailbox_close(&m, "errory");
        return 1;
    }
    rc = wh_xfer_send_text(&m, invitation);
    if (rc != 0) {
        fprintf(stderr, "the invitation was not delivered\n");
        wh_mailbox_close(&m, "errory");
        return 1;
    }
    wh_mailbox_close(&m, "happy");
    printf("invitation delivered, waiting for the other device's handshake\n");

    if (receive_handshake(srv, relay_host, relay_port, p.secret, peer, sizeof(peer),
                          &peer_max, stored) != 0) return 1;
    if (pairs_add(pairsfile, peer, stored, "first", peer_max) != 0) {
        fprintf(stderr, "could not store the pairing\n");
        return 1;
    }
    printf("PAIRED-WITH:%s\n", peer);
    return 0;
}

static int cmd_pair_join(const wh_paired_server *srv, const char *relay_host,
                         unsigned int relay_port, const char *code,
                         const char *myname, const char *pairsfile)
{
    wh_mailbox m;
    wh_offer offer;
    wh_pair_payload p;
    wh_rot_hello hello;
    wh_rot_meeting meeting;
    unsigned char stored[WH_PAIR_SECRET_LEN];
    char dcode[WH_PAIR_CODE_MAX];
    char hs[256];
    int rc;

    wh_mailbox_init(&m, &g_mbufs);
    if (wh_mailbox_connect(&m, srv->host, srv->port, srv->path, APPID) != 0 ||
        wh_mailbox_claim(&m, code) != 0) {
        fprintf(stderr, "could not reach that code\n");
        return 1;
    }
    if (handshake(&m, srv->host, srv->port, srv->path, code) != 0) {
        wh_mailbox_close(&m, "errory");
        return 1;
    }
    if (wh_xfer_await_offer(&m, relay_host, relay_port, &offer) != 0) {
        wh_mailbox_close(&m, "errory");
        return 1;
    }
    rc = offer.is_text ? wh_pair_decode(offer.text, strlen(offer.text), &p) : -1;
    if (rc != 0) {
        /* A file offered on the code is declined, so its sender fails
         * cleanly instead of waiting. */
        if (!offer.is_text) wh_xfer_reject(&m, "not a pairing invitation");
        fprintf(stderr, rc == WH_PAIR_OLD_INVITATION
                            ? "the other device needs a newer PortalGems\n"
                            : "that code did not carry a pairing invitation\n");
        wh_mailbox_close(&m, "errory");
        return 1;
    }
    wh_mailbox_close(&m, "happy");
    printf("invitation from %s; sending our handshake\n", p.name);

    wh_rot_hello_for(p.secret, 1, &hello);
    wh_mailbox_init(&m, &g_mbufs);
    rc = wh_paired_open_sender(&m, srv, p.secret, 0, dcode, &hello, &meeting);
    if (rc == -3) { fprintf(stderr, "the other device stopped listening\n"); return 1; }
    if (rc != 0) { fprintf(stderr, "could not reach the other device\n"); return 1; }
    if (wh_rot_pairing_secret(p.secret, &meeting, stored) != WH_ROT_OK) {
        fprintf(stderr, "the other device is on another pairing secret\n");
        wh_paired_close_refused(&m);
        return 1;
    }

    if (wh_pair_handshake_encode(myname, WH_TEXT_MAX, hs, sizeof(hs)) < 0) {
        wh_mailbox_close(&m, "errory");
        return 1;
    }
    rc = wh_xfer_send_text(&m, hs);
    if (rc != 0) {
        fprintf(stderr, "the handshake was not delivered\n");
        wh_mailbox_close(&m, "errory");
        return 1;
    }
    wh_mailbox_close(&m, "happy");
    if (pairs_add(pairsfile, p.name, stored, "second", p.max_text) != 0) {
        fprintf(stderr, "could not store the pairing\n");
        return 1;
    }
    printf("PAIRED-WITH:%s\n", p.name);
    return 0;
}

/* What a paired exchange that stopped on the other side's refusal says. */
static const char *paired_failure(int rc)
{
    return rc == WH_XFER_CLOSED ? "out of step: pair again\n" :
           rc == -2 ? "declined\n" : "transfer failed\n";
}

/* A paired send, as the apps run one (core's sendPaired): the code from the
 * base, the handshake stored before the payload, the completion after. */
static int cmd_paired_send(const wh_paired_server *srv, const char *relay_host,
                           unsigned int relay_port, const char *pairsfile,
                           int device, unsigned int attempt, const char *filepath,
                           const char *text)
{
    wh_mailbox m;
    wh_rot_hello hello;
    wh_rot_meeting meeting;
    wh_rot_exchange x;
    wh_rot_slots slots;
    char code[WH_PAIR_CODE_MAX];
    const char *base = 0;
    unsigned long size = 0;
    FILE *f = 0;
    int rc;

    if (device < 0 || device >= pairs_load(pairsfile)) {
        fprintf(stderr, "no pairing number %d\n", device);
        return 1;
    }
    if (!text) {
        f = fopen(filepath, "rb");
        if (!f) { fprintf(stderr, "cannot open %s\n", filepath); return 1; }
        fseek(f, 0, SEEK_END);
        size = (unsigned long)ftell(f);
        rewind(f);
        base = strrchr(filepath, '/');
        base = base ? base + 1 : filepath;
    }

    slots = g_pairs[device].slots;
    wh_rot_transfer_hello(&slots, &hello);
    wh_mailbox_init(&m, &g_mbufs);
    printf("waiting for %s\n", pair_label(device));
    rc = wh_paired_open_sender(&m, srv, slots.base, attempt, code, &hello, &meeting);
    if (rc != 0) {
        fprintf(stderr, rc == -3 ? "%s did not pick it up\n" : "could not reach %s\n",
                pair_label(device));
        if (f) fclose(f);
        return 1;
    }
    printf("connected on %s\n", code);

    if (wh_rot_begin_send(&slots, &meeting, &x) != WH_ROT_OK) {
        fprintf(stderr, "out of step: %s is on a secret this device does not hold\n",
                pair_label(device));
        wh_paired_close_refused(&m);
        if (f) fclose(f);
        return 1;
    }
    printf("ROTATES:%s\n", x.rotates ? "yes" : "no");
    if (x.rotates && pairs_store_slots(pairsfile, device, &slots) != 0) {
        wh_mailbox_close(&m, "errory");
        if (f) fclose(f);
        return 1;
    }
    if (g_stop_after_handshake) {
        printf("STOPPED-AFTER-HANDSHAKE\n");
        wh_mailbox_close(&m, "errory");
        if (f) fclose(f);
        return 3;
    }

    if (text) {
        rc = wh_xfer_send_text(&m, text);
    } else {
        rc = wh_xfer_send_file(&m, APPID, base, size, relay_host, relay_port,
                               &g_xfer, file_source, f, show_progress, 0);
        fclose(f);
        printf("\n");
    }
    if (rc != 0) {
        fputs(paired_failure(rc), stderr);
        wh_mailbox_close(&m, "errory");
        return 1;
    }
    wh_mailbox_close(&m, "happy");
    if (wh_rot_finish(&slots, &x) && pairs_store_slots(pairsfile, device, &slots) != 0) return 1;
    printf("PAIRED-SEND-OK\n");
    return 0;
}

/* A paired receive, as the apps run one (core's receivePaired): every code
 * of every secret the pairing holds, the handshake stored before anything is
 * acknowledged, the completion once the text or file is in. */
static int cmd_paired_receive(const wh_paired_server *srv, const char *relay_host,
                              unsigned int relay_port, const char *pairsfile,
                              int device, const char *outdir)
{
    wh_mailbox m;
    wh_offer offer;
    wh_rot_hello hello;
    wh_rot_meeting meeting;
    wh_rot_exchange x;
    wh_rot_slots slots;
    unsigned char look[WH_PAIRED_MAX_SECRETS][WH_ROT_SECRET_LEN];
    char code[WH_PAIR_CODE_MAX];
    char destpath[1024];
    FILE *f;
    int n, met, rc;

    if (device < 0 || device >= pairs_load(pairsfile)) {
        fprintf(stderr, "no pairing number %d\n", device);
        return 1;
    }
    slots = g_pairs[device].slots;
    n = wh_rot_look_secrets(&slots, look);
    wh_rot_transfer_hello(&slots, &hello);
    wh_mailbox_init(&m, &g_mbufs);
    printf("looking for a transfer from %s\n", pair_label(device));
    rc = wh_paired_open_receiver(&m, srv, look[0], n, code, &met, &hello, &meeting);
    if (rc != 0) {
        fprintf(stderr, rc == -3 ? "nothing arrived from %s\n" : "could not look for %s\n",
                pair_label(device));
        return 1;
    }
    printf("found it on %s, secret %d of %d\n", code, met + 1, n);

    if (wh_rot_begin_receive(&slots, look[met], &meeting, &x) != WH_ROT_OK) {
        fprintf(stderr, "the sender is not on the secret it met on\n");
        wh_paired_close_refused(&m);
        return 1;
    }
    printf("ROTATES:%s\n", x.rotates ? "yes" : "no");
    if (x.rotates && pairs_store_slots(pairsfile, device, &slots) != 0) {
        wh_mailbox_close(&m, "errory");
        return 1;
    }
    if (g_stop_after_handshake) {
        printf("STOPPED-AFTER-HANDSHAKE\n");
        wh_mailbox_close(&m, "errory");
        return 3;
    }

    rc = wh_xfer_await_offer(&m, relay_host, relay_port, &offer);
    if (rc != 0 || offer.is_directory) {
        fputs(rc == WH_XFER_CLOSED ? paired_failure(rc) : "no usable offer\n", stderr);
        wh_mailbox_close(&m, "errory");
        return 1;
    }
    if (offer.is_text) {
        /* Acknowledged when it was read: the transfer is complete. */
        wh_mailbox_close(&m, "happy");
        if (wh_rot_finish(&slots, &x) && pairs_store_slots(pairsfile, device, &slots) != 0) {
            return 1;
        }
        printf("PAIRED-TEXT:%s\n", offer.text);
        return 0;
    }
    if (strchr(offer.filename, '/') || strchr(offer.filename, '\\') ||
        offer.filename[0] == '\0' || strcmp(offer.filename, "..") == 0 ||
        snprintf(destpath, sizeof(destpath), "%s/%s", outdir, offer.filename) >=
            (int)sizeof(destpath)) {
        wh_xfer_reject(&m, "bad filename");
        wh_mailbox_close(&m, "errory");
        return 1;
    }
    f = fopen(destpath, "wb");
    if (!f) { wh_mailbox_close(&m, "errory"); return 1; }
    rc = wh_xfer_accept(&m, APPID, &offer, relay_host, relay_port, &g_xfer,
                        file_sink, f, show_progress, 0);
    fclose(f);
    printf("\n");
    if (rc != 0) {
        remove(destpath);
        fprintf(stderr, "transfer failed\n");
        wh_mailbox_close(&m, "errory");
        return 1;
    }
    wh_mailbox_close(&m, "happy");
    if (wh_rot_finish(&slots, &x) && pairs_store_slots(pairsfile, device, &slots) != 0) return 1;
    printf("PAIRED-RECEIVE-OK:%s\n", destpath);
    return 0;
}

/* ---- Chat ----------------------------------------------------------------
 *
 * A chat over standard input and output, in the words of the desktop's
 * PG_SMOKE_CHAT, so that scripts/chat-smoke.py can put either at each end:
 * every line typed is a message, but for /cancel, /retry, /forget, /leave,
 * /open and /quit. */

extern int wh_posix_wake_fd;

static wh_chat g_chat;
static wh_chat_memory g_chat_memory;
static wh_chatlog g_chatlog;
static wh_mailbox_bufs g_chat_bufs[2];

static struct {
    const char *pairsfile;
    int device;
    int open, quit;
    char line[4096];
    int len;
} g_ui;

static void chat_print(const char *what, const char *id, const char *text)
{
    printf("%s:%s:", what, id);
    for (; *text; text++) {
        if (*text == '\n') fputs("\\n", stdout);
        else putchar(*text);
    }
    putchar('\n');
}

static int chat_load(void *ctx, wh_rot_slots *slots)
{
    (void)ctx;
    if (g_ui.device >= pairs_load(g_ui.pairsfile)) return -1;
    *slots = g_pairs[g_ui.device].slots;
    return 0;
}

static int chat_store(void *ctx, const wh_rot_slots *slots)
{
    (void)ctx;
    printf("STORED\n");
    return pairs_store_slots(g_ui.pairsfile, g_ui.device, slots);
}

static int chat_next(void *ctx, wh_chat_entry *out)
{
    (void)ctx;
    if (!wh_chatlog_next(&g_chatlog, out)) return 0;
    chat_print("SENDING", out->id, out->text);
    return 1;
}

static int chat_sending(void *ctx, const char *id)
{
    (void)ctx;
    return wh_chatlog_sending(&g_chatlog, id);
}

static void chat_sent(void *ctx, const char *id)
{
    (void)ctx;
    wh_chatlog_sent(&g_chatlog, id, wh_net_unix_time());
    printf("SENT:%s\n", id);
}

static void chat_failed(void *ctx, const char *id, int failure)
{
    static const char *const WHY[] = { "", "unanswered", "cancelled", "out-of-step", "error" };
    (void)ctx;
    if (!wh_chatlog_sending(&g_chatlog, id)) return;
    wh_chatlog_failed(&g_chatlog, id, failure);
    printf("FAILED:%s:%s\n", id, WHY[failure]);
}

static int chat_received(void *ctx, const char *id, const char *text)
{
    int rc = wh_chatlog_received(&g_chatlog, id, text, wh_net_unix_time());
    (void)ctx;
    if (rc == 1) chat_print("RECEIVED", id, text);
    else if (rc == 0) printf("REPEAT:%s\n", id);
    return rc;
}

static void chat_trouble(void *ctx, int on)
{
    (void)ctx;
    printf("NOTICE:server-trouble:%s\n", on ? "true" : "false");
}

static void chat_step(void *ctx, int on)
{
    (void)ctx;
    printf("NOTICE:out-of-step:%s\n", on ? "true" : "false");
}

static void chat_line(char *line)
{
    static char text[2 * WH_TEXT_MAX];
    char id[WH_CHAT_ID_LEN + 1];
    int i, rc;

    if (strcmp(line, "/quit") == 0) { g_ui.quit = 1; g_ui.open = 0; }
    else if (strcmp(line, "/leave") == 0) g_ui.open = 0;
    else if (strcmp(line, "/open") == 0) g_ui.open = 1;
    else if (strcmp(line, "/forget") == 0) { wh_chatlog_clear(&g_chatlog); printf("FORGOTTEN\n"); }
    else if (strcmp(line, "/cancel") == 0) {
        for (i = g_chatlog.count - 1; i >= 0; i--) {
            if (g_chatlog.e[i].status != WH_CHAT_QUEUED &&
                g_chatlog.e[i].status != WH_CHAT_SENDING) continue;
            strcpy(id, g_chatlog.e[i].id);
            wh_chatlog_cancel(&g_chatlog, id);
            printf("FAILED:%s:cancelled\n", id);
            break;
        }
    } else if (strcmp(line, "/retry") == 0) {
        for (i = g_chatlog.count - 1; i >= 0; i--) {
            if (g_chatlog.e[i].status != WH_CHAT_FAILED) continue;
            strcpy(id, g_chatlog.e[i].id);
            wh_chatlog_retry(&g_chatlog, id, wh_net_unix_time());
            break;
        }
    } else {
        rc = wh_chat_check_typed(line, g_pairs[g_ui.device].max_text, text, sizeof(text));
        if (rc != 0) { printf("REFUSED:%d\n", rc); return; }
        wh_chat_new_id(id);
        wh_chatlog_typed(&g_chatlog, id, text, wh_net_unix_time());
    }
}

/* Take what has been typed, without waiting for more. */
static int chat_open(void *ctx)
{
    struct pollfd in;
    (void)ctx;
    in.fd = 0;
    in.events = POLLIN;
    while (!g_ui.quit && wh_posix_wake_fd >= 0 && poll(&in, 1, 0) > 0) {
        char c;
        if (read(0, &c, 1) != 1) { g_ui.quit = 1; g_ui.open = 0; wh_posix_wake_fd = -1; break; }
        if (c != '\n') {
            if (g_ui.len + 1 < (int)sizeof(g_ui.line)) g_ui.line[g_ui.len++] = c;
            continue;
        }
        g_ui.line[g_ui.len] = '\0';
        g_ui.len = 0;
        chat_line(g_ui.line);
        if (!g_ui.open) break;
    }
    return g_ui.open;
}

static int cmd_chat(const wh_paired_server *srv, const char *pairsfile, int device)
{
    wh_chat_hooks hooks;

    if (device < 0 || device >= pairs_load(pairsfile) || !g_pairs[device].role[0] ||
        !g_pairs[device].max_text) {
        fprintf(stderr, "no pairing number %d that can chat\n", device);
        return 1;
    }
    memset(&hooks, 0, sizeof(hooks));
    hooks.load = chat_load;
    hooks.store = chat_store;
    hooks.next = chat_next;
    hooks.sending = chat_sending;
    hooks.sent = chat_sent;
    hooks.failed = chat_failed;
    hooks.received = chat_received;
    hooks.server_trouble = chat_trouble;
    hooks.out_of_step = chat_step;
    hooks.open = chat_open;

    g_ui.pairsfile = pairsfile;
    g_ui.device = device;
    g_ui.open = 1;
    wh_posix_wake_fd = 0;
    printf("READY\n");
    while (!g_ui.quit) {
        if (g_ui.open) {
            wh_chat_run(&g_chat, srv, strcmp(g_pairs[device].role, "first") == 0,
                        &g_chat_memory, &hooks, &g_chat_bufs[0], &g_chat_bufs[1]);
            wh_chatlog_stop(&g_chatlog);
            printf("LEFT\n");
        } else {
            struct pollfd in;
            in.fd = 0;
            in.events = POLLIN;
            poll(&in, 1, -1);
            chat_open(0);
        }
    }
    return 0;
}

int main(int argc, char **argv)
{
    const char *host = "127.0.0.1";
    const char *path = "/v1";
    const char *codes[8];
    int code_count = 0;
    const char *code = 0;
    const char *cmd = "allocate";
    const char *relay_host = "127.0.0.1";
    const char *outdir = ".";
    const char *filepath = 0;
    const char *text = 0;
    const char *myname = "wh-mini";
    const char *pairsfile = "wh-pairs.txt";
    int device = 0;
    unsigned int attempt = 0;
    wh_paired_server srv;
    unsigned int relay_port = 4001;
    unsigned int port = 4000;
    char side[11];
    wh_ws ws;
    wh_jw w;
    wh_json_val v;
    char nameplate[64];
    int i;

    /* Line-buffered so progress and the code appear immediately even when
     * stdout is a pipe or a log file. */
    setvbuf(stdout, (char *)0, _IOLBF, 0);

    for (i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--host") == 0 && i + 1 < argc) host = argv[++i];
        else if (strcmp(argv[i], "--port") == 0 && i + 1 < argc) port = (unsigned int)atoi(argv[++i]);
        else if (strcmp(argv[i], "--path") == 0 && i + 1 < argc) path = argv[++i];
        else if (strcmp(argv[i], "--code") == 0 && i + 1 < argc) {
            code = argv[++i];
            if (code_count < (int)(sizeof(codes) / sizeof(codes[0]))) {
                codes[code_count++] = code;
            }
        }
        else if (strcmp(argv[i], "--relay-host") == 0 && i + 1 < argc) relay_host = argv[++i];
        else if (strcmp(argv[i], "--relay-port") == 0 && i + 1 < argc) relay_port = (unsigned int)atoi(argv[++i]);
        else if (strcmp(argv[i], "--out") == 0 && i + 1 < argc) outdir = argv[++i];
        else if (strcmp(argv[i], "--file") == 0 && i + 1 < argc) filepath = argv[++i];
        else if (strcmp(argv[i], "--no-direct") == 0) wh_xfer_enable_direct(0);
        else if (strcmp(argv[i], "--text") == 0 && i + 1 < argc) text = argv[++i];
        else if (strcmp(argv[i], "--name") == 0 && i + 1 < argc) myname = argv[++i];
        else if (strcmp(argv[i], "--pairs") == 0 && i + 1 < argc) pairsfile = argv[++i];
        else if (strcmp(argv[i], "--device") == 0 && i + 1 < argc) device = atoi(argv[++i]);
        else if (strcmp(argv[i], "--stop-after-handshake") == 0) g_stop_after_handshake = 1;
        else if (strcmp(argv[i], "--attempt") == 0 && i + 1 < argc) {
            attempt = (unsigned int)atoi(argv[++i]);
            if (attempt >= WH_PAIR_CODE_ATTEMPTS) attempt = WH_PAIR_CODE_ATTEMPTS - 1;
        }
        else if (argv[i][0] != '-') cmd = argv[i];
    }

    srv.host = host;
    srv.port = port;
    srv.path = path;
    srv.appid = APPID;
    if (strcmp(cmd, "pairs") == 0) return cmd_pairs(pairsfile);
    if (strcmp(cmd, "pair-host") == 0)
        return cmd_pair_host(&srv, relay_host, relay_port, myname, pairsfile);
    if (strcmp(cmd, "pair-join") == 0) {
        if (!code) { fprintf(stderr, "pair-join needs --code\n"); return 2; }
        return cmd_pair_join(&srv, relay_host, relay_port, code, myname, pairsfile);
    }
    if (strcmp(cmd, "chat") == 0) return cmd_chat(&srv, pairsfile, device);
    if (strcmp(cmd, "paired-send") == 0) {
        if (!filepath && !text) {
            fprintf(stderr, "paired-send needs --file PATH or --text MESSAGE\n");
            return 2;
        }
        return cmd_paired_send(&srv, relay_host, relay_port, pairsfile, device, attempt,
                               filepath, text);
    }
    if (strcmp(cmd, "paired-receive") == 0)
        return cmd_paired_receive(&srv, relay_host, relay_port, pairsfile, device, outdir);

    if (strcmp(cmd, "send") == 0) {
        if (text) return cmd_send_text(host, port, path, text, code);
        if (!filepath) {
            fprintf(stderr, "send needs --file PATH or --text MESSAGE\n");
            return 2;
        }
        return cmd_send(host, port, path, filepath, relay_host, relay_port);
    }

    if (strcmp(cmd, "receive") == 0) {
        int n;
        if (code_count == 0) {
            fprintf(stderr, "receive needs --code N-word-word\n");
            return 2;
        }
        for (n = 0; n < code_count; n++) {
            int rc;
            if (code_count > 1) printf("\n=== transfer %d of %d ===\n", n + 1, code_count);
            rc = cmd_receive(host, port, path, codes[n], relay_host, relay_port, outdir);
            if (rc != 0) return rc;
        }
        return 0;
    }

    if (strcmp(cmd, "verify") == 0) {
        if (!code) {
            fprintf(stderr, "verify needs --code N-word-word\n");
            return 2;
        }
        return cmd_verify(host, port, path, code);
    }

    make_side(side);
    printf("connecting to ws://%s:%u%s as side %s\n", host, port, path, side);

    if (wh_ws_connect(&ws, host, port, path, g_rx, sizeof(g_rx)) != 0) {
        fprintf(stderr, "handshake failed\n");
        return 1;
    }
    printf("websocket handshake ok\n");

    /* The server greets us before we say anything. */
    if (wait_for(&ws, "welcome") != 0) return 1;

    wh_jw_init(&w, g_out, sizeof(g_out));
    wh_jw_obj_open(&w);
    wh_jw_str(&w, "type", "bind");
    wh_jw_str(&w, "appid", APPID);
    wh_jw_str(&w, "side", side);
    wh_jw_obj_close(&w);
    if (wh_jw_done(&w) != 0 || send_msg(&ws, g_out) != 0) return 1;

    wh_jw_init(&w, g_out, sizeof(g_out));
    wh_jw_obj_open(&w);
    wh_jw_str(&w, "type", "allocate");
    wh_jw_obj_close(&w);
    if (wh_jw_done(&w) != 0 || send_msg(&ws, g_out) != 0) return 1;

    if (wait_for(&ws, "allocated") != 0) return 1;
    if (wh_json_get(g_msg, strlen(g_msg), "nameplate", &v) != 0) {
        fprintf(stderr, "allocated message had no nameplate\n");
        return 1;
    }
    if (wh_json_str(&v, nameplate, sizeof(nameplate)) < 0) return 1;

    printf("\nallocated nameplate: %s\n", nameplate);

    wh_jw_init(&w, g_out, sizeof(g_out));
    wh_jw_obj_open(&w);
    wh_jw_str(&w, "type", "release");
    wh_jw_str(&w, "nameplate", nameplate);
    wh_jw_obj_close(&w);
    if (wh_jw_done(&w) == 0) send_msg(&ws, g_out);

    wh_ws_close(&ws);
    return 0;
}
