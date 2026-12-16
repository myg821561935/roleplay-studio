/**
 * 高阶 RP 采样参数、推理预算与 Prompt Caching 控制字段读写辅助。
 * 保持 providerSettings.js 精简，只在用户显式配置时写入对应可选字段。
 */
export function readAdvancedProviderFields(els = {}) {
  const patch = {};
  const numericSpecs = [
    ['topP', els.providerTopP, false],
    ['topK', els.providerTopK, true],
    ['minP', els.providerMinP, false],
    ['repetitionPenalty', els.providerRepetitionPenalty, false],
    ['reasoningBudgetTokens', els.providerReasoningBudget, true]
  ];
  for (const [key, input, integer] of numericSpecs) {
    const raw = String(input?.value ?? '').trim();
    if (!raw) continue;
    const num = Number(raw);
    if (Number.isFinite(num)) patch[key] = integer ? Math.trunc(num) : num;
  }

  const rawStops = String(els.providerStopSequences?.value ?? '').trim();
  if (rawStops) {
    const stops = rawStops.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean).slice(0, 8);
    if (stops.length) patch.stopSequences = stops;
  }

  const effort = String(els.providerReasoningEffort?.value || '').trim().toLowerCase();
  if (['low', 'medium', 'high'].includes(effort)) patch.reasoningEffort = effort;

  const caching = String(els.providerPromptCaching?.value || '').trim().toLowerCase();
  if (['enabled', 'disabled'].includes(caching)) patch.promptCaching = caching;

  return patch;
}

export function renderAdvancedProviderFields(els = {}, provider = {}) {
  const setVal = (el, val) => { if (el) el.value = val ?? ''; };
  setVal(els.providerTopP, provider.topP ?? '');
  setVal(els.providerTopK, provider.topK ?? '');
  setVal(els.providerMinP, provider.minP ?? '');
  setVal(els.providerRepetitionPenalty, provider.repetitionPenalty ?? '');
  setVal(els.providerReasoningBudget, provider.reasoningBudgetTokens ?? '');
  setVal(
    els.providerStopSequences,
    Array.isArray(provider.stopSequences) ? provider.stopSequences.join(', ') : ''
  );
  if (els.providerReasoningEffort) {
    const eff = String(provider.reasoningEffort || 'auto').toLowerCase();
    els.providerReasoningEffort.value = ['low', 'medium', 'high'].includes(eff) ? eff : 'auto';
  }
  if (els.providerPromptCaching) {
    const cache = String(provider.promptCaching || 'auto').toLowerCase();
    els.providerPromptCaching.value = ['enabled', 'disabled'].includes(cache) ? cache : 'auto';
  }
}
