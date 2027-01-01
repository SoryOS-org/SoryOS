/* js_brokerhands_test.c — the restricted Hermes Hands bridge exposed by js_brokerhands.c. */
#include "ui/js_broker.h"
#include "sec/broker.h"
#include "hands/hands.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int total, failed;
static int rpc_calls, rpc_op, rpc_status, rpc_transport = 0;
static uint32_t rpc_payload_len;
static char rpc_payload[HANDS_NAME_MAX + HANDS_ID_MAX + 16];
static const char *rpc_reply = "";

static void check(int ok, const char *name) {
    total++;
    if (ok) printf("ok  : %s\n", name);
    else { printf("FAIL: %s\n", name); failed++; }
}

int js_broker_rpc(int op, const void *payload, uint32_t len, int *status, char **out, uint32_t *outlen) {
    rpc_calls++;
    rpc_op = op;
    rpc_payload_len = len;
    if (len > sizeof rpc_payload) return -1;
    if (len) memcpy(rpc_payload, payload, len);
    if (rpc_transport) return -1;
    *status = rpc_status;
    size_t reply_len = strlen(rpc_reply);
    *out = malloc(reply_len + 1);
    if (!*out) return -1;
    memcpy(*out, rpc_reply, reply_len + 1);
    *outlen = (uint32_t)reply_len;
    return 0;
}

static JSContext *context_for(int system, const char *app_id, JSRuntime **rt_out) {
    JSRuntime *rt = JS_NewRuntime();
    JSContext *c = JS_NewContext(rt);
    JSValue g = JS_GetGlobalObject(c);
    JSValue lord = JS_NewObject(c);
    JSValue broker = JS_NewObject(c);
    js_brokerhands_register(c, broker, system, app_id);
    JS_SetPropertyStr(c, lord, "broker", broker);
    JS_SetPropertyStr(c, g, "lord", lord);
    JS_FreeValue(c, g);
    *rt_out = rt;
    return c;
}

static int eval_bool(JSContext *c, const char *source) {
    JSValue v = JS_Eval(c, source, strlen(source), "<test>", JS_EVAL_TYPE_GLOBAL);
    if (JS_IsException(v)) {
        JSValue err = JS_GetException(c);
        const char *text = JS_ToCString(c, err);
        fprintf(stderr, "unexpected JS exception: %s\n", text ? text : "?");
        JS_FreeCString(c, text);
        JS_FreeValue(c, err);
        JS_FreeValue(c, v);
        return 0;
    }
    int result = JS_ToBool(c, v);
    JS_FreeValue(c, v);
    return result > 0;
}

static int eval_throws(JSContext *c, const char *source) {
    JSValue v = JS_Eval(c, source, strlen(source), "<test>", JS_EVAL_TYPE_GLOBAL);
    int threw = JS_IsException(v);
    if (threw) {
        JSValue err = JS_GetException(c);
        JS_FreeValue(c, err);
    }
    JS_FreeValue(c, v);
    return threw;
}

static void test_registration(void) {
    JSRuntime *rt;
    JSContext *c = context_for(1, "hermes-agent", &rt);
    check(eval_bool(c, "typeof lord.broker.hermesHands === 'function'"),
          "the Hermes system app receives its narrow Hands bridge");
    JS_FreeContext(c);
    JS_FreeRuntime(rt);

    c = context_for(0, "hermes-agent", &rt);
    check(eval_bool(c, "typeof lord.broker.hermesHands === 'undefined'"),
          "a home-installed Hermes package receives no Hands bridge");
    JS_FreeContext(c);
    JS_FreeRuntime(rt);

    c = context_for(1, "mail", &rt);
    check(eval_bool(c, "typeof lord.broker.hermesHands === 'undefined'"),
          "other system apps receive no Hermes Hands bridge");
    JS_FreeContext(c);
    JS_FreeRuntime(rt);
}

static void test_windows_and_read(void) {
    JSRuntime *rt;
    JSContext *c = context_for(1, "hermes-agent", &rt);
    rpc_calls = 0;
    rpc_transport = 0;
    rpc_status = BST_PENDING;
    rpc_reply = "asking";
    const char label[] = "Hermès";
    char expected[sizeof rpc_payload];
    size_t expected_len = sizeof label - 1 + 1 + sizeof("windows") - 1;
    memcpy(expected, label, sizeof label - 1);
    expected[sizeof label - 1] = 0;
    memcpy(expected + sizeof label, "windows", sizeof("windows") - 1);
    check(eval_bool(c, "(() => { const r = lord.broker.hermesHands('Hermès', 'windows'); return r.status === 'pending' && r.reason === 'asking'; })()"),
          "pending consent is returned as a structured status");
    check(rpc_calls == 1 && rpc_op == BOP_HERMES_HANDS && rpc_payload_len == expected_len && !memcmp(rpc_payload, expected, expected_len),
          "windows request serializes a localized label and the closed operation");

    rpc_status = BST_OK;
    rpc_reply = "{\"windows\":[{\"id\":\"w1\"}]}";
    const char read_expected[] = "Hermès\0read\0w1";
    check(eval_bool(c, "(() => { const r = lord.broker.hermesHands('Hermès', 'read', 'w1'); return r.status === 'ok' && r.data === '{\"windows\":[{\"id\":\"w1\"}]}'; })()"),
          "approved reads return the Hands JSON without broadening the API");
    check(rpc_calls == 2 && rpc_op == BOP_HERMES_HANDS && rpc_payload_len == sizeof read_expected - 1 && !memcmp(rpc_payload, read_expected, sizeof read_expected - 1),
          "read request serializes only the selected window id");
    rpc_status = BST_DENIED;
    rpc_reply = "denied";
    check(eval_bool(c, "(() => { const r = lord.broker.hermesHands('Hermès', 'windows'); return r.status === 'denied' && r.reason === 'denied'; })()"),
          "Hands denial is returned as a structured status");
    JS_FreeContext(c);
    JS_FreeRuntime(rt);
}

static void test_input_validation_and_transport(void) {
    JSRuntime *rt;
    JSContext *c = context_for(1, "hermes-agent", &rt);
    rpc_calls = 0;
    check(eval_throws(c, "lord.broker.hermesHands('Hermes', 'write')") && rpc_calls == 0,
          "unsupported operations are rejected before broker RPC");
    check(eval_throws(c, "lord.broker.hermesHands('Hermes', 'windows', 'extra')") && rpc_calls == 0,
          "windows accepts no window-id argument");
    check(eval_throws(c, "lord.broker.hermesHands('Hermes', 'read')") && rpc_calls == 0,
          "read requires a window id");
    check(eval_throws(c, "lord.broker.hermesHands('A\\0B', 'windows')") && rpc_calls == 0,
          "labels with embedded NUL cannot alter the wire grammar");
    check(eval_throws(c, "lord.broker.hermesHands('Hermes', 'read', 'w\\0x')") && rpc_calls == 0,
          "window ids with embedded NUL are rejected");
    check(eval_throws(c, "lord.broker.hermesHands('x'.repeat(200), 'windows')") && rpc_calls == 0,
          "oversized labels are rejected before allocation or RPC");
    check(eval_throws(c, "lord.broker.hermesHands('Hermes', 'read', 'w'.repeat(200))") && rpc_calls == 0,
          "oversized window ids are rejected before broker RPC");

    rpc_transport = 1;
    check(eval_bool(c, "lord.broker.hermesHands('Hermes', 'windows').status === 'error'"),
          "broker transport failure is represented as an error result");
    check(rpc_calls == 1, "valid operations alone reach the broker");
    rpc_transport = 0;
    JS_FreeContext(c);
    JS_FreeRuntime(rt);
}

int main(void) {
    test_registration();
    test_windows_and_read();
    test_input_validation_and_transport();
    printf("js-brokerhands-test: %d passed, %d failed\n", total - failed, failed);
    return failed ? 1 : 0;
}
