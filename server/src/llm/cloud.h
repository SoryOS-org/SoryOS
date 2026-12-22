/* cloud.h — the shared Brain's fixed provider API boundary. */
#ifndef LORD_LLM_CLOUD_H
#define LORD_LLM_CLOUD_H

#include <stddef.h>

/* 0 when id is a supported, encoded cloud selection; copies provider and the original API model id. */
int llm_cloud_model_parts(const char *id, char *provider, size_t pcap, char *model, size_t mcap);
int llm_cloud_provider_ok(const char *provider);
/* Fixed-origin HTTPS request. kind is "models" or "chat". body is sent as provided; response is malloc'd. */
int llm_cloud_http(const char *provider, const char *kind, const char *body, size_t body_len,
                   int *status, char **response, size_t *response_len);
/* GET and normalize a provider's models response to [{id,name,free}]. Caller frees. */
char *llm_cloud_catalog(const char *provider);

#endif
