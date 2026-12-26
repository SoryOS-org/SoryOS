/* js_brokerhands.c — the narrow app-side bridge to SoryOS's Hermes Hands broker. */
#include "js_broker.h"
#include "../hands/hands.h"
#include "../sec/broker.h"

#include <stdlib.h>
#include <string.h>

static int set_string(JSContext *c, JSValue obj, const char *key, const char *value, size_t len) {
    JSValue str = JS_NewStringLen(c, value, len);
    if (JS_IsException(str)) return -1;
    return JS_SetPropertyStr(c, obj, key, str);
}

static JSValue reply_value(JSContext *c, const char *status, const char *field, const char *text, size_t len) {
    JSValue obj = JS_NewObject(c);
    if (JS_IsException(obj)) return obj;
    if (set_string(c, obj, "status", status, strlen(status)) < 0 ||
        (field && set_string(c, obj, field, text, len) < 0)) {
        JS_FreeValue(c, obj);
        return JS_EXCEPTION;
    }
    return obj;
}

static JSValue broker_result(JSContext *c, int status, const char *out, uint32_t out_len) {
    if (status == BST_OK) return reply_value(c, "ok", "data", out ? out : "", out ? out_len : 0);
    const char *state = status == BST_PENDING ? "pending" : status == BST_DENIED ? "denied" : "error";
    return out && out_len ? reply_value(c, state, "reason", out, out_len) : reply_value(c, state, NULL, NULL, 0);
}

static JSValue f_hermes_hands(JSContext *c, JSValueConst this_val, int argc, JSValueConst *argv) {
    (void)this_val;
    if (argc < 2 || argc > 3 || !JS_IsString(argv[0]) || !JS_IsString(argv[1]))
        return JS_ThrowTypeError(c, "hermesHands(label, 'windows' | 'read', windowId?)");

    size_t label_len = 0, op_len = 0;
    const char *label = JS_ToCStringLen(c, &label_len, argv[0]);
    const char *op = JS_ToCStringLen(c, &op_len, argv[1]);
    if (!label || !op) {
        if (label) JS_FreeCString(c, label);
        if (op) JS_FreeCString(c, op);
        return JS_EXCEPTION;
    }
    if (!label_len || label_len > HANDS_NAME_MAX || memchr(label, 0, label_len)) {
        JS_FreeCString(c, label);
        JS_FreeCString(c, op);
        return JS_ThrowRangeError(c, "invalid Hermes Hands label");
    }

    int windows = op_len == sizeof("windows") - 1 && !memcmp(op, "windows", op_len);
    int read = op_len == sizeof("read") - 1 && !memcmp(op, "read", op_len);
    if ((!windows && !read) || (windows && argc != 2) || (read && argc != 3) || (read && !JS_IsString(argv[2]))) {
        JS_FreeCString(c, label);
        JS_FreeCString(c, op);
        return JS_ThrowTypeError(c, "Hermes Hands accepts only windows or read");
    }

    size_t window_len = 0;
    const char *window = NULL;
    if (read) {
        window = JS_ToCStringLen(c, &window_len, argv[2]);
        if (!window) {
            JS_FreeCString(c, label);
            JS_FreeCString(c, op);
            return JS_EXCEPTION;
        }
        if (!window_len || window_len > HANDS_ID_MAX || memchr(window, 0, window_len)) {
            JS_FreeCString(c, label);
            JS_FreeCString(c, op);
            JS_FreeCString(c, window);
            return JS_ThrowRangeError(c, "invalid Hermes Hands window id");
        }
    }

    char payload[HANDS_NAME_MAX + HANDS_ID_MAX + 16];
    size_t payload_len = 0;
    memcpy(payload, label, label_len);
    payload_len = label_len;
    payload[payload_len++] = 0;
    memcpy(payload + payload_len, op, op_len);
    payload_len += op_len;
    if (read) {
        payload[payload_len++] = 0;
        memcpy(payload + payload_len, window, window_len);
        payload_len += window_len;
    }
    JS_FreeCString(c, label);
    JS_FreeCString(c, op);
    if (window) JS_FreeCString(c, window);

    int status = BST_ERROR;
    char *out = NULL;
    uint32_t out_len = 0;
    if (js_broker_rpc(BOP_HERMES_HANDS, payload, (uint32_t)payload_len, &status, &out, &out_len)) {
        free(out);
        return reply_value(c, "error", "reason", "transport", sizeof("transport") - 1);
    }
    JSValue result = broker_result(c, status, out, out_len);
    free(out);
    return result;
}

void js_brokerhands_register(JSContext *c, JSValue broker, int system, const char *app_id) {
    if (!c || !system || !app_id || strcmp(app_id, "hermes")) return;
    JS_SetPropertyStr(c, broker, "hermesHands", JS_NewCFunction(c, f_hermes_hands, "hermesHands", 3));
}
