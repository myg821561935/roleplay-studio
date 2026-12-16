const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

export function buildGeminiRequest({ provider, messages, stream = false }) {
  const validated = validateGeminiRequest({ provider, messages });
  const baseUrl = String(provider.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const systemText = validated.messages
    .filter((message) => message.role === 'system')
    .map((message) => String(message.content || '').trim())
    .filter(Boolean)
    .join('\n\n');
  const contents = validated.messages
    .filter((message) => message.role !== 'system')
    .map((message) => ({
      role: message.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: String(message.content || '') }]
    }));

  const generationConfig = {
    temperature: Number(provider.temperature ?? 0.9),
    maxOutputTokens: Number(provider.maxTokens ?? 2000)
  };
  if (provider.topP !== undefined && provider.topP !== null && provider.topP !== '') {
    generationConfig.topP = Number(provider.topP);
  }
  if (provider.topK !== undefined && provider.topK !== null && provider.topK !== '') {
    generationConfig.topK = Math.trunc(Number(provider.topK));
  }
  if (Array.isArray(provider.stopSequences) && provider.stopSequences.length) {
    generationConfig.stopSequences = provider.stopSequences.map(String).filter(Boolean).slice(0, 8);
  }
  const reasoningMode = String(provider.reasoningMode || 'auto').toLowerCase();
  const hasBudget = provider.reasoningBudgetTokens !== undefined && provider.reasoningBudgetTokens !== null && provider.reasoningBudgetTokens !== '';
  if (reasoningMode === 'disabled') {
    generationConfig.thinkingConfig = { thinkingBudget: 0 };
  } else if (reasoningMode === 'enabled' || hasBudget) {
    generationConfig.thinkingConfig = {
      includeThoughts: true,
      ...(hasBudget ? { thinkingBudget: Math.trunc(Number(provider.reasoningBudgetTokens)) } : {})
    };
  }
  const body = { contents, generationConfig };
  if (systemText) {
    body.systemInstruction = { parts: [{ text: systemText }] };
  }

  const endpoint = stream ? ':streamGenerateContent?alt=sse&' : ':generateContent?';
  return {
    url: `${baseUrl}/models/${encodeURIComponent(validated.model)}${endpoint}key=${encodeURIComponent(validated.apiKey)}`,
    init: {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...filterHeaders(provider.headers)
      },
      body: JSON.stringify(body)
    }
  };
}

export async function callGemini({ provider, messages, fetchImpl = fetch, signal = null }) {
  const { url, init } = buildGeminiRequest({ provider, messages });
  const response = await fetchImpl(url, signal ? { ...init, signal } : init);
  return readGeminiResponse(response);
}

export async function streamGemini({ provider, messages, onToken, onReasoning, fetchImpl = fetch, signal = null }) {
  const { url, init } = buildGeminiRequest({ provider, messages, stream: true });
  const response = await fetchImpl(url, signal ? { ...init, signal } : init);
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Gemini stream error ${response.status}: ${text.slice(0, 240)}`);
  }
  if (!response.body?.getReader) {
    throw new Error('Gemini stream response missing readable body');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let reasoning = '';
  let usage = null;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split('\n\n');
      buffer = events.pop() || '';
      for (const eventText of events) {
        const parsed = readGeminiStreamDelta(eventText);
        if (!parsed) continue;
        if (parsed.usage) usage = parsed.usage;
        if (parsed.reasoning) {
          reasoning += parsed.reasoning;
          await onReasoning?.(parsed.reasoning);
        }
        if (parsed.content) {
          content += parsed.content;
          await onToken?.(parsed.content);
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }

  return {
    content,
    ...(reasoning ? { reasoning } : {}),
    ...(usage ? { usage } : {}),
    raw: usage ? { usage } : null
  };
}

function normalizeGeminiUsage(meta) {
  if (!meta || typeof meta !== 'object') return null;
  const promptTokens = Number(meta.promptTokenCount || 0);
  const completionTokens = Number(meta.candidatesTokenCount || 0);
  const totalTokens = Number(meta.totalTokenCount || (promptTokens + completionTokens));
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: totalTokens,
    cached_tokens: Number(meta.cachedContentTokenCount || 0),
    reasoning_tokens: Number(meta.thoughtsTokenCount || 0)
  };
}

function readGeminiStreamDelta(eventText) {
  const lines = String(eventText || '').split('\n');
  for (const line of lines) {
    if (!line.startsWith('data: ')) continue;
    const data = line.slice(6).trim();
    if (!data || data === '[DONE]') continue;
    try {
      const payload = JSON.parse(data);
      const parts = payload?.candidates?.[0]?.content?.parts;
      const usage = normalizeGeminiUsage(payload?.usageMetadata);
      if (Array.isArray(parts)) {
        const content = parts.filter((p) => !p?.thought && typeof p.text === 'string').map((p) => p.text).join('');
        const reasoning = parts.filter((p) => p?.thought === true && typeof p.text === 'string').map((p) => p.text).join('');
        return { content, reasoning, usage };
      }
      if (usage) return { content: '', reasoning: '', usage };
    } catch {
      // ignore parse error
    }
  }
  return null;
}

export async function readGeminiResponse(response) {
  const text = await response.text();
  const payload = parseJson(text, response.status);
  if (!response.ok) {
    throw new Error(`Gemini provider error ${response.status}: ${JSON.stringify(payload).slice(0, 240)}`);
  }

  const parts = payload?.candidates?.[0]?.content?.parts;
  const content = Array.isArray(parts)
    ? parts.filter((part) => !part?.thought && typeof part.text === 'string').map((part) => part.text).join('')
    : '';
  const reasoning = Array.isArray(parts)
    ? parts.filter((part) => part?.thought === true && typeof part.text === 'string').map((part) => part.text).join('')
    : '';

  if (!content) {
    throw new Error(`Gemini response missing assistant content: ${JSON.stringify(payload).slice(0, 240)}`);
  }

  const usage = normalizeGeminiUsage(payload?.usageMetadata);
  return {
    content,
    ...(reasoning ? { reasoning } : {}),
    ...(usage ? { usage } : {}),
    raw: payload
  };
}

function validateGeminiRequest({ provider, messages }) {
  if (!provider || typeof provider !== 'object' || Array.isArray(provider)) {
    throw new Error('provider must be an object');
  }
  if (!Array.isArray(messages)) throw new Error('messages must be an array');
  return {
    apiKey: requireNonEmptyString(provider.apiKey, 'Provider apiKey is required'),
    model: requireNonEmptyString(provider.model, 'Provider model is required'),
    messages
  };
}

function requireNonEmptyString(value, message) {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(message);
  return value.trim();
}

function filterHeaders(headers = {}) {
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return {};
  const reserved = new Set(['content-type']);
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !reserved.has(name.toLowerCase())));
}

function parseJson(text, status) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Gemini provider returned non-JSON response ${status}: ${text.slice(0, 160)}`);
  }
}
