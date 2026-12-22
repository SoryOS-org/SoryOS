#include "../src/llm/agent.h"

#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

int main(void) {
    LlmAgentCtx ctx = { .lang = "en", .chat = 1 };
    char *body = llm_agent_body("hello", NULL, 0, 0, "01234567", &ctx);
    assert(body);
    assert(strstr(body, "\"max_tokens\":2048"));
    free(body);

    ctx.chat = 0;
    body = llm_agent_body("open Notes", NULL, 0, 1, "01234567", &ctx);
    assert(body);
    assert(strstr(body, "\"max_tokens\":512"));
    free(body);
    puts("Alma chat token budget: ok");
    return 0;
}
