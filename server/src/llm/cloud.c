/* cloud.c — bounded HTTPS requests to the shared Brain's fixed provider APIs.
 * API keys come directly from the Settings-owned keyring item into this worker; they never pass through JS or logs. */
#define _GNU_SOURCE
#include "cloud.h"
#include "engine.h"
#include "../mail/net.h"
#include "../mail/http.h"
#include "../sec/netconn.h"
#include "../secret/secvault.h"
#include "../sec/json.h"

#include <errno.h>
#include <fcntl.h>
#include <netdb.h>
#include <poll.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

typedef struct { const char *id, *host, *models, *chat; } Provider;
static const Provider PROVIDERS[] = {
    { "gemini", "generativelanguage.googleapis.com", "/v1beta/openai/models", "/v1beta/openai/chat/completions" },
    { "groq", "api.groq.com", "/openai/v1/models", "/openai/v1/chat/completions" },
    { "openrouter", "openrouter.ai", "/api/v1/models", "/api/v1/chat/completions" },
    { "mistral", "api.mistral.ai", "/openai/v1/models", "/openai/v1/chat/completions" },
    { "opencode", "opencode.ai", "/inference/v1/models", "/inference/openai/v1/chat/completions" },
};

static const Provider *provider_find(const char *id) {
    for (size_t i = 0; id && i < sizeof PROVIDERS / sizeof PROVIDERS[0]; i++)
        if (!strcmp(id, PROVIDERS[i].id)) return &PROVIDERS[i];
    return NULL;
}

int llm_cloud_provider_ok(const char *provider) { return provider_find(provider) != NULL; }

int llm_cloud_model_parts(const char *id, char *provider, size_t pcap, char *model, size_t mcap) {
    if (!id || strncmp(id, "cloud.", 6) || !provider || !pcap || !model || !mcap) return -1;
    const char *p = id + 6, *dot = strchr(p, '.');
    if (!dot || dot == p || !dot[1]) return -1;
    size_t pn = (size_t)(dot - p);
    if (pn >= pcap) return -1;
    memcpy(provider, p, pn); provider[pn] = 0;
    if (!provider_find(provider)) return -1;
    size_t n = 0;
    for (const char *s = dot + 1; *s; s++) {
        char c = *s;
        if (c == '~') {
            if (!s[1] || !s[2]) return -1;
            char a = s[1], b = s[2];
            if (a == '2' && b == 'f') c = '/';
            else if (a == '3' && b == 'a') c = ':';
            else if (a == '7' && b == 'e') c = '~';
            else if (a == '2' && b == '1') c = '!';
            else return -1;
            s += 2;
        } else if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
                     c == '-' || c == '_' || c == '.' || c == ':' || c == '/' || c == '!')) return -1;
        if (n + 1 >= mcap) return -1;
        model[n++] = c;
    }
    model[n] = 0;
    return n ? 0 : -1;
}

static pthread_once_t tls_once = PTHREAD_ONCE_INIT;
static int tls_ok;
static void tls_init(void) { tls_ok = net_init() == 0; }

typedef struct { char key[2048]; size_t len; } KeyBuf;
static void read_key(const char *s, size_t n, void *ctx) {
    KeyBuf *k = ctx;
    if (!s || !n || n >= sizeof k->key) return;
    /* Header injection and control bytes are refused before this secret can reach the HTTP builder. */
    for (size_t i = 0; i < n; i++) if ((unsigned char)s[i] < 0x21 || (unsigned char)s[i] > 0x7e) return;
    memcpy(k->key, s, n); k->key[n] = 0; k->len = n;
}

static int connect_provider(const Provider *p) {
    struct addrinfo hints = { .ai_family = AF_UNSPEC, .ai_socktype = SOCK_STREAM, .ai_flags = AI_ADDRCONFIG };
    struct addrinfo *list = NULL;
    if (getaddrinfo(p->host, "443", &hints, &list)) return -1;
    int fd = -1;
    for (struct addrinfo *a = list; a && fd < 0; a = a->ai_next) {
        fd = netconn_socket(NC_AI, a->ai_family, SOCK_STREAM, a->ai_addr, a->ai_addrlen);
        if (fd < 0) continue;
        struct pollfd wait = { fd, POLLOUT, 0 };
        if (poll(&wait, 1, 10000) != 1) { close(fd); fd = -1; continue; }
        int err = 0; socklen_t en = sizeof err;
        if (getsockopt(fd, SOL_SOCKET, SO_ERROR, &err, &en) || err) { close(fd); fd = -1; continue; }
        int fl = fcntl(fd, F_GETFL);
        if (fl < 0 || fcntl(fd, F_SETFL, fl & ~O_NONBLOCK)) { close(fd); fd = -1; continue; }
    }
    freeaddrinfo(list);
    return fd;
}

int llm_cloud_http(const char *provider, const char *kind, const char *body, size_t body_len,
                   int *status, char **response, size_t *response_len) {
    if (status) *status = 0;
    if (response) *response = NULL;
    if (response_len) *response_len = 0;
    const Provider *p = provider_find(provider);
    int models = kind && !strcmp(kind, "models"), chat = kind && !strcmp(kind, "chat");
    if (!p || (!models && !chat) || (!models && (!body || !body_len || body_len > 1024 * 1024)) || !status || !response || !response_len) return -1;
    char service[64];
    snprintf(service, sizeof service, "ai-provider-%s", p->id);
    KeyBuf key = { 0 };
    int kr = secvault_keyring("settings", service, "", read_key, &key);
    if (kr || !key.len) { explicit_bzero(&key, sizeof key); errno = EACCES; return -1; }
    pthread_once(&tls_once, tls_init);
    if (!tls_ok) { explicit_bzero(&key, sizeof key); errno = EIO; return -1; }
    int fd = connect_provider(p);
    if (fd < 0) { explicit_bzero(&key, sizeof key); return -1; }
    Conn *c = conn_new(fd, p->host, 30000);
    if (!c) { close(fd); explicit_bzero(&key, sizeof key); return -1; }
    TlsInfo ti;
    if (conn_tls(c, NULL, &ti)) { conn_close(c); explicit_bzero(&key, sizeof key); errno = EPROTO; return -1; }
    char headers[2304];
    int hn = snprintf(headers, sizeof headers, "Authorization: Bearer %s\r\nAccept: application/json\r\n%s",
                      key.key, chat ? "Content-Type: application/json\r\n" : "");
    explicit_bzero(&key, sizeof key);
    if (hn < 0 || (size_t)hn >= sizeof headers) { conn_close(c); errno = EOVERFLOW; return -1; }
    HttpResp r;
    int rc = http_request(c, models ? "GET" : "POST", p->host, models ? p->models : p->chat,
                          headers, models ? NULL : body, models ? 0 : body_len, 2 * 1024 * 1024, 30000, &r);
    explicit_bzero(headers, sizeof headers);
    conn_close(c);
    if (rc) return -1;
    *status = r.status;
    *response = r.body;
    *response_len = r.blen;
    r.body = NULL;
    http_resp_free(&r);
    return 0;
}

static int zero_price(const JVal *v) {
    if (!v) return 0;
    if (v->type == J_NUM) return v->num == 0;
    if (v->type != J_STR) return 0;
    return !strcmp(v->str, "0") || !strcmp(v->str, "0.0") || !strcmp(v->str, "0.00") || !strcmp(v->str, "0.000000");
}

static int model_id_encode(char *out, size_t cap, const char *provider, const char *id) {
    size_t n = (size_t)snprintf(out, cap, "cloud.%s.", provider);
    if (n >= cap) return -1;
    for (const unsigned char *p = (const unsigned char *)id; *p; p++) {
        const char *esc = *p == '~' ? "~7e" : *p == '!' ? "~21" : *p == '/' ? "~2f" : *p == ':' ? "~3a" : NULL;
        if (esc) {
            if (n + 3 >= cap) return -1;
            memcpy(out + n, esc, 3); n += 3;
        } else {
            if (!((*p >= 'a' && *p <= 'z') || (*p >= 'A' && *p <= 'Z') || (*p >= '0' && *p <= '9') ||
                  *p == '-' || *p == '_' || *p == '.')) return -1;
            if (n + 1 >= cap) return -1;
            out[n++] = (char)*p;
        }
    }
    out[n] = 0;
    return n ? 0 : -1;
}

char *llm_cloud_catalog(const char *provider) {
    int status = 0; char *raw = NULL; size_t raw_n = 0;
    if (llm_cloud_http(provider, "models", NULL, 0, &status, &raw, &raw_n) || status != 200 || !raw) { free(raw); return NULL; }
    JDoc d;
    if (json_parse(raw, raw_n, &d, NULL, 0)) { free(raw); return NULL; }
    const JVal *list = json_get(d.root, "data");
    if (!list || list->type != J_ARR) list = json_get(d.root, "models");
    size_t cap = 256 * 1024, n = 0, count = 0;
    char *out = malloc(cap);
    if (!out) { json_free(&d); free(raw); return NULL; }
    out[n++] = '[';
    for (const JVal *v = list && list->type == J_ARR ? list->kid : NULL; v && count < 500; v = v->next) {
        const char *id = json_str(v, "id");
        if (!id) id = json_str(v, "name");
        if (!id || !*id) continue;
        if (!strncmp(id, "models/", 7)) id += 7;
        if (strlen(id) > 240) continue;
        char encoded[LLM_MODEL_ID_MAX], *qid = NULL, *qname = NULL;
        const char *name = json_str(v, "displayName");
        if (!name) name = json_str(v, "name");
        if (!name || !*name) name = id;
        if (model_id_encode(encoded, sizeof encoded, provider, id)) continue;
        size_t qidcap = strlen(encoded) * 6 + 3, qnamecap = strlen(name) * 6 + 3;
        qid = malloc(qidcap); qname = malloc(qnamecap);
        if (!qid || !qname) { free(qid); free(qname); continue; }
        json_quote(qid, qidcap, encoded);
        json_quote(qname, qnamecap, name);
        const JVal *price = json_get(v, "pricing");
        int is_free = !strcmp(provider, "openrouter") && price && zero_price(json_get(price, "prompt")) && zero_price(json_get(price, "completion"));
        int need = snprintf(NULL, 0, "%s{\"id\":%s,\"name\":%s,\"free\":%s}", count ? "," : "", qid, qname, is_free ? "true" : "false");
        if (need < 0 || n + (size_t)need + 2 >= cap) { free(qid); free(qname); break; }
        n += (size_t)snprintf(out + n, cap - n, "%s{\"id\":%s,\"name\":%s,\"free\":%s}", count ? "," : "", qid, qname, is_free ? "true" : "false");
        count++;
        free(qid); free(qname);
    }
    if (!strcmp(provider, "openrouter")) {
        char id[LLM_MODEL_ID_MAX], *qid = malloc(96), *qname = malloc(128);
        if (qid && qname && !model_id_encode(id, sizeof id, provider, "openrouter/free")) {
            json_quote(qid, 96, id); json_quote(qname, 128, "Free model router");
            int need = snprintf(NULL, 0, "%s{\"id\":%s,\"name\":%s,\"free\":true}", count ? "," : "", qid, qname);
            if (need >= 0 && n + (size_t)need + 2 < cap) n += (size_t)snprintf(out + n, cap - n, "%s{\"id\":%s,\"name\":%s,\"free\":true}", count ? "," : "", qid, qname);
        }
        free(qid); free(qname);
    }
    out[n++] = ']'; out[n] = 0;
    json_free(&d); free(raw);
    return out;
}
