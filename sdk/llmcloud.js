// llmcloud.js — fixed cloud-provider endpoints and reversible model ids for the shared Brain.
// This is data and validation only: requests and API keys are handled by lord-server, never theme JavaScript.

export const LLM_CLOUD_PROVIDERS = [
  { id: 'gemini', name: 'Gemini', host: 'generativelanguage.googleapis.com', modelsPath: '/v1beta/openai/models', chatPath: '/v1beta/openai/chat/completions',
    keyUrl: 'https://aistudio.google.com/api-keys', privacyUrl: 'https://ai.google.dev/gemini-api/terms' },
  { id: 'groq', name: 'Groq', host: 'api.groq.com', modelsPath: '/openai/v1/models', chatPath: '/openai/v1/chat/completions',
    keyUrl: 'https://console.groq.com/keys', privacyUrl: 'https://groq.com/privacy-policy/' },
  { id: 'openrouter', name: 'OpenRouter', host: 'openrouter.ai', modelsPath: '/api/v1/models', chatPath: '/api/v1/chat/completions',
    keyUrl: 'https://openrouter.ai/settings/keys', privacyUrl: 'https://openrouter.ai/privacy' },
  { id: 'mistral', name: 'Mistral', host: 'api.mistral.ai', modelsPath: '/openai/v1/models', chatPath: '/openai/v1/chat/completions',
    keyUrl: 'https://console.mistral.ai/api-keys', privacyUrl: 'https://mistral.ai/terms/' },
  { id: 'opencode', name: 'OpenCode Zen', host: 'opencode.ai', modelsPath: '/inference/v1/models', chatPath: '/inference/openai/v1/chat/completions',
    keyUrl: 'https://opencode.ai/zen', privacyUrl: 'https://opencode.ai/terms' },
];

const providerIds = new Set(LLM_CLOUD_PROVIDERS.map((p) => p.id));
const safeModel = (s) => typeof s === 'string' && s.length > 0 && s.length <= 160 && !/[\u0000-\u0020\u007f]/.test(s);

// Slash and colon are common in OpenRouter model slugs. Encode them so a model id stays safe to pass through the
// existing native request API, while preserving the provider's exact id at the HTTP boundary.
export function llmCloudModelId(provider, model) {
  if (!providerIds.has(provider) || !safeModel(model)) return null;
  return `cloud.${provider}.${model.replace(/~/g, '~7e').replace(/!/g, '~21').replace(/\//g, '~2f').replace(/:/g, '~3a')}`;
}

export function llmCloudModelParts(id) {
  const m = /^cloud\.(gemini|groq|openrouter|mistral|opencode)\.(.+)$/.exec(String(id || ''));
  if (!m) return null;
  let model = m[2].replace(/~(7e|21|2f|3a)/g, (_, h) => ({ '7e': '~', '21': '!', '2f': '/', '3a': ':' })[h]);
  return safeModel(model) ? { provider: m[1], model } : null;
}

export const llmCloudProvider = (id) => LLM_CLOUD_PROVIDERS.find((p) => p.id === id) || null;
