export function renderStreamingAgentPulse(preview, trace = {}, documentObject = globalThis.document) {
  if (!preview?.node || !trace || typeof trace !== 'object' || typeof documentObject?.createElement !== 'function') {
    return null;
  }
  const existing = preview.node.querySelector?.('.agent-cognitive-pulse');
  const strip = existing || documentObject.createElement('div');
  strip.className = 'agent-cognitive-pulse';
  strip.replaceChildren?.();

  const lead = documentObject.createElement('span');
  lead.className = 'agent-pulse-lead';
  const dot = documentObject.createElement('span');
  dot.className = 'agent-pulse-dot';
  dot.setAttribute?.('aria-hidden', 'true');
  const title = documentObject.createElement('span');
  title.textContent = '灵枢推演';
  lead.append(dot, title);
  strip.append(lead);

  const pills = [];
  if (trace.pipelineMode === 'dual') {
    pills.push(trace.pureProseWriter ? '🧠 双脑 · 纯文学主笔' : '🧠 快慢双脑');
  } else if (trace.pipelineMode === 'self-heal') {
    pills.push('🛡️ 穿帮自愈');
  }
  if (Number(trace.stageGuardrailCount) > 0) {
    pills.push(`场记红线 ×${trace.stageGuardrailCount}`);
  }
  if (trace.phaseLabel) {
    pills.push(`局势 · ${trace.phaseLabel}${Number.isFinite(Number(trace.tensionScore)) ? ` ${trace.tensionScore}%` : ''}`);
  }
  if (Number(trace.triggeredLoreCount) > 0) {
    pills.push(`世界法则 ×${trace.triggeredLoreCount}`);
  }
  if (Number(trace.dietSavedTokens) > 0) {
    pills.push(`省流 -${trace.dietSavedTokens} tok`);
  }
  if (Number(trace.recalledMemoryCount) > 0) {
    pills.push(`记忆召回 ×${trace.recalledMemoryCount}`);
  }
  if (Number(trace.antiEchoRulesCount) > 0) {
    pills.push('反套话护盾');
  }
  if (Array.isArray(trace.presentActors) && trace.presentActors.length) {
    pills.push(`在场：${trace.presentActors.slice(0, 2).join('、')}`);
  }

  pills.forEach((label) => {
    const pill = documentObject.createElement('span');
    pill.className = 'agent-pulse-pill';
    pill.textContent = label;
    strip.append(pill);
  });

  if (!existing) {
    if (preview.contentNode && typeof preview.node.insertBefore === 'function') {
      preview.node.insertBefore(strip, preview.contentNode);
    } else {
      preview.node.append?.(strip);
    }
  }
  return strip;
}

export function markAgentPulseStreaming(preview) {
  const pulse = preview?.node?.querySelector?.('.agent-cognitive-pulse');
  if (pulse) pulse.classList?.add?.('is-streaming-tokens');
}
