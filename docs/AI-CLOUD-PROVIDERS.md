# Cloud model providers for the shared Brain

Status: implementation work in progress; the design below is the accepted behavior contract.

## Goal

Alma, Writing, and Sentinela continue to use the same shared Brain and keep their existing prompts, tools, permissions,
confirmation steps, result checks, and UI behavior. The selected model alone decides where generation runs:

- `local:<model-id>` uses the existing installed GGUF model and llama.cpp sandbox.
- `cloud:<provider>:<model-id>` sends the same logical request to that provider's HTTPS API.

The default remains the currently selected local model. There is no silent cloud fallback, and selecting a cloud model is
an explicit user choice. Switching models is global to the shared Brain, not one selection per capability.

## Current request boundary

All three capabilities already submit bounded jobs to the worker in `server/src/llm/engine.c`. Writing and Sentinela
provide fixed prompts and validate or display the answer themselves. Alma's Hands provides a JSON request made from the
existing closed tool list; the desktop still checks each proposed step and asks the person before acting. Cloud routing
must branch only at the worker's transport boundary. It must not rebuild prompts in JavaScript, bypass parsers, or expose
new actions to a provider.

The current JSON request uses llama.cpp's Chat Completions endpoint and includes a JSON-schema response format for the
analysis, translation, and investigation jobs. A provider adapter must retain the request contract and return the same
`choices[0].message.content` shape to the current validators. Provider options that cannot honor a required response
shape must produce a clear error; they must not silently weaken a safety schema.

## Provider configuration and catalog

The shared Brain setting stores a typed selection, never a custom URL. Provider adapters have fixed HTTPS origins and
paths in native code. Model IDs are discovered from each provider's authenticated model-list endpoint where available,
then checked against a bounded, validated catalog before selection. The UI labels provider, model, and whether the
provider currently identifies the model as free. “Free” describes the provider's current offer, limits, and account
requirements; it is not a guarantee of uptime or future availability.

Initial providers:

| Provider | API origin / compatibility | Notes |
| --- | --- | --- |
| Gemini | `generativelanguage.googleapis.com`, OpenAI-compatible API | Google documents OpenAI library compatibility; use Google's supported API path. |
| Groq | `api.groq.com/openai/v1` | OpenAI-compatible; model IDs and free-tier limits come from the provider. |
| OpenRouter | `openrouter.ai/api/v1` | OpenAI-compatible; use its model catalog and preserve the exact model slug (including `/` and `:free`). |
| Mistral | `api.mistral.ai/openai/v1` | OpenAI-compatible endpoint; provider documents the compatibility API as public preview. |
| OpenCode | `opencode.ai/inference/...` | Expose only models available to an external API client. OpenCode's free chat tier is restricted to OpenCode clients; Zen/Go API models require their supported access. |

Catalog refresh is user initiated or occurs when opening the provider picker, with a short cache and bounded response
size. It must not happen on every desktop start. Model IDs from a catalog are treated as data, not URLs or filesystem
paths.

## Credentials

Each provider key is entered through the native secret field and saved to the existing system keyring under the Settings
owner. The secret must never be stored in `settings.json`, a theme bundle, process arguments, environment variables,
provider catalog data, logs, or the model selection. The native worker reads the key through the existing `secvault`
path immediately before a cloud request and wipes temporary copies when the request ends. A missing or locked key fails
the job with a translated actionable error.

## Network and security boundaries

Cloud requests run from the existing LLM worker, not from theme JavaScript. Add a dedicated `ai` network connector and
firewall identity, with the fixed provider host allowlist. The connector accepts only the existing fixed socket request
shape and does not accept a hostname or URL from JavaScript. The worker resolves only the selected provider's compiled-in
hostname, connects through the connector, verifies the TLS chain and hostname against the system CA store, and rejects
redirects to other hosts. Each provider gets its own traffic identity or a clearly documented shared `lordos:ai` row.

Cloud mode sends the same prompt/context that the selected capability already builds. In particular, Alma may send
window summaries and Sentinela may send bounded process summaries. Settings must say this before cloud is selected, and
the active model/provider must remain visible in the AI settings. Local mode must continue to make no provider request.

## Compatibility rules

- Keep the local llama.cpp launcher, sandbox, idle shutdown, model packages, and CPU/GPU settings unchanged.
- Keep `llm_submit_*`, Writing's streaming/cancel contract, Alma's closed step loop, and Sentinela's result validators.
- Route the same existing job kinds through a provider adapter; do not add capability-specific provider settings.
- Do not require a provider's native tool-calling feature for Alma. Alma's existing prompt asks for the current closed
  JSON step format; the native loop remains authoritative.
- Alma's normal conversational replies allow 2,048 output tokens. Gemini's low reasoning budget can consume tokens
  before the short JSON reply is produced; computer-action requests retain their 512-token output bound.
- Retain strict body, timeout, model-ID, response-size, and answer-length bounds. Never accept a base URL from user input.
- Do not automatically retry another provider or switch from a failed cloud model to local; report the failure.
- Do not claim an API is free just because a model is open-weight. Display provider-reported pricing/offer metadata when
  available and link to the provider's terms and quota page.

## Implementation sequence

1. Add the typed shared Brain selection and provider catalog model without changing any capability behavior.
2. Add native, bounded model-catalog refresh and keyring-backed provider key management.
3. Add the `ai` network identity/connector and pinned provider endpoint/TLS handling.
4. Dispatch the existing worker jobs to local or cloud transport and normalize provider responses into the current
   internal response shape.
5. Add localized Settings UI for provider/model selection, key entry/removal, privacy text, quota/free labels, and
   active backend status. Keep local model management intact.
6. Update `docs/AI.md`, `docs/FIREWALL.md`, `docs/PRIVACY.md`, and provider-specific error strings to match the shipped
   implementation.

## Completion criteria

- One selected Brain model is used by Alma, Writing, and Sentinela.
- Switching local/cloud changes only the inference transport; existing prompts, capabilities, validation, and action
  authorization remain the same.
- Cloud requests are impossible without an explicit cloud selection and valid provider key.
- Local requests stay inside the existing local engine sandbox and do not use the network connector.
- Provider keys are keyring-only, TLS is verified, outbound hosts are fixed, and logs contain no request body or key.
- Unsupported provider features and provider errors fail closed with a user-readable message.
