#include "../src/llm/agent.h"

#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

int main(void) {
    LlmAgentApp app = { .id = "settings", .name = "Settings" };
    const char *guide[] = { "Open AI settings to choose a provider." };
    LlmAgentChatMessage history[] = {
        { .role = "user", .text = "Where do I choose it?" },
        { .role = "assistant", .text = "In Settings." },
    };
    LlmAgentCtx ctx = { .lang = "en", .chat = 1, .apps = &app, .napps = 1,
                        .guide = guide, .nguide = 1, .history = history, .nhistory = 2 };
    char *body = llm_agent_body("Show me how", NULL, 0, 0, "01234567", &ctx);
    assert(body);
    assert(strstr(body, "\"max_tokens\":2048"));
    assert(strstr(body, "\"json_schema\":{\"name\":\"alma_step\",\"schema\":"));
    assert(strstr(body, "\"schema\":{\"type\":\"object\",\"properties\":{\"tool\":{\"const\":\"done\"}") &&
           !strstr(body, "\"const\":\"windows\""));
    assert(strstr(body, "settings = Settings"));
    assert(strstr(body, "Open AI settings to choose a provider."));
    assert(strstr(body, "\"role\":\"user\",\"content\":\"Where do I choose it?\""));
    assert(strstr(body, "\"role\":\"assistant\",\"content\":\"In Settings.\""));
    assert(strstr(body, "\"role\":\"user\",\"content\":\"Show me how"));
    free(body);

    ctx.chat = 0;
    ctx.history = NULL;
    ctx.nhistory = 0;
    ctx.apps = NULL;
    ctx.napps = 0;
    ctx.guide = NULL;
    ctx.nguide = 0;
    body = llm_agent_body("open Notes", NULL, 0, 1, "01234567", &ctx);
    assert(body);
    assert(strstr(body, "\"max_tokens\":512"));
    free(body);
    puts("Alma chat token budget: ok");
    return 0;
}
