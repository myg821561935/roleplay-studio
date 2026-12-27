import { isSceneBannerSpeakerLabel } from './roleplayResponse.js';

export function createTurnDeltaStripNode(message = {}, documentObject = globalThis.document) {
  if (!message || typeof documentObject?.createElement !== 'function') return null;

  const mvuChips = summarizeMvuPatches(message.mvuPatches);
  const adjudicationCount = resolveAdjudicationCount(message.adjudication);
  const loreEntries = resolveWorldBookActivationEntries(message.worldBookActivation);
  const agentTrace = message.agentTrace && typeof message.agentTrace === 'object' ? message.agentTrace : null;
  const pipelineReport = message.pipelineReport && typeof message.pipelineReport === 'object' ? message.pipelineReport : null;

  if (
    !mvuChips.length
    && !adjudicationCount
    && !loreEntries.length
    && !agentTrace?.phaseLabel
    && !pipelineReport?.selfHealed
    && !(Number(pipelineReport?.settledPromiseCount) > 0)
  ) return null;

  const strip = documentObject.createElement('div');
  strip.className = 'turn-delta-strip';

  if (pipelineReport?.selfHealed) {
    const healBadge = documentObject.createElement('span');
    healBadge.className = 'turn-delta-chip tone-self-heal';
    healBadge.textContent = '🛡️ 穿帮已自愈';
    const details = (pipelineReport.resolvedViolations || []).map((v) => v.summary).filter(Boolean);
    if (details.length) healBadge.title = `已自动修正：${details.join('；')}`;
    strip.append(healBadge);
  }

  if (Number(pipelineReport?.settledPromiseCount) > 0) {
    const settleBadge = documentObject.createElement('span');
    settleBadge.className = 'turn-delta-chip tone-cognitive';
    settleBadge.textContent = `🔮 伏笔推进 ×${Number(pipelineReport.settledPromiseCount)}`;
    settleBadge.title = '由快脑场记在后台自动完成伏笔账本对账结算';
    strip.append(settleBadge);
  }

  if (agentTrace?.phaseLabel) {
    const badge = documentObject.createElement('span');
    badge.className = 'turn-delta-chip tone-cognitive';
    badge.textContent = `✦ ${agentTrace.phaseLabel}`;
    badge.title = [
      `局势张力：${Number(agentTrace.tensionScore || 0)}/100`,
      agentTrace.recalledMemoryCount ? `记忆召回：${agentTrace.recalledMemoryCount} 条` : '',
      agentTrace.dietSavedTokens > 0 ? `世界书瘦身：-${agentTrace.dietSavedTokens} tokens` : '',
      agentTrace.antiEchoRulesCount ? `反套话护盾：启用 ${agentTrace.antiEchoRulesCount} 条约束` : ''
    ].filter(Boolean).join(' · ');
    strip.append(badge);
  }

  mvuChips.slice(0, 5).forEach((chip) => {
    const badge = documentObject.createElement('span');
    badge.className = `turn-delta-chip ${chip.tone ? `tone-${chip.tone}` : ''}`.trim();
    badge.textContent = chip.label;
    if (chip.detail) badge.title = chip.detail;
    strip.append(badge);
  });

  if (mvuChips.length > 5) {
    const more = documentObject.createElement('span');
    more.className = 'turn-delta-chip tone-neutral';
    more.textContent = `+${mvuChips.length - 5} 项变更`;
    more.title = mvuChips.slice(5).map((item) => item.label).join('\n');
    strip.append(more);
  }

  if (adjudicationCount > 0) {
    const badge = documentObject.createElement('span');
    badge.className = 'turn-delta-chip tone-adjudication';
    badge.textContent = `⚖️ 因果裁定 ×${adjudicationCount}`;
    strip.append(badge);
  }

  if (loreEntries.length > 0) {
    const details = documentObject.createElement('details');
    details.className = 'turn-delta-lore';
    const summary = documentObject.createElement('summary');
    summary.textContent = `📜 触发设定 ×${loreEntries.length}`;
    const list = documentObject.createElement('div');
    list.className = 'turn-delta-lore-list';
    loreEntries.forEach((entry) => {
      const item = documentObject.createElement('span');
      item.className = 'turn-delta-lore-item';
      item.textContent = entry.title;
      if (entry.keys) item.title = `触发词：${entry.keys}`;
      list.append(item);
    });
    details.append(summary, list);
    strip.append(details);
  }

  return strip;
}

export function extractCommunitySceneSnapshot(messages = []) {
  const list = Array.isArray(messages) ? messages : [];
  let time = '';
  let location = '';
  const speakers = [];
  const seenSpeakers = new Set();

  for (let i = list.length - 1; i >= 0; i -= 1) {
    const msg = list[i];
    if (!msg || msg.role !== 'assistant' || msg.excluded) continue;
    const content = String(msg.content || '');
    const panelStatus = String(msg.roleplayPanels?.sceneStatus || '');

    if (!time || !location) {
      const headingMatch = content.match(/#\s*(?:故事时间|所在地点)[^\n]*\n+(?:\*\*([^*\n]+)\*\*\s*\n+)?\*\*([^*\n]+)\*\*/u);
      if (headingMatch) {
        if (!time && headingMatch[1]) time = headingMatch[1].trim();
        if (!location && headingMatch[2]) location = headingMatch[2].trim();
      }
      const bracketMatch = content.match(/^\s*【([^】\n｜|]+)[｜|]([^】\n]+)】/mu);
      if (bracketMatch) {
        if (!time) time = bracketMatch[1].trim();
        if (!location) location = bracketMatch[2].trim();
      }
      const speakerLabel = String(msg.speaker || '').trim();
      if (speakerLabel && /[｜|]/u.test(speakerLabel)) {
        const [left, right] = speakerLabel.split(/[｜|]/u);
        if (!time && left?.trim()) time = left.trim();
        if (!location && right?.trim()) location = right.trim();
      }
      if (panelStatus) {
        if (!time) time = panelStatus.match(/(?:时间|时辰)[：:]\s*([^\n]+)/u)?.[1]?.trim() || '';
        if (!location) location = panelStatus.match(/(?:地点|位置|场景)[：:]\s*([^\n]+)/u)?.[1]?.trim() || '';
      }
    }

    if (!speakers.length) {
      const msgSpeaker = String(msg.speaker || '').trim();
      if (msgSpeaker && !isSceneBannerSpeakerLabel(msgSpeaker) && !seenSpeakers.has(msgSpeaker)) {
        seenSpeakers.add(msgSpeaker);
        speakers.push(msgSpeaker);
      }
      for (const match of content.matchAll(/(?:^|\n)(?:【([^】\n]{1,16})】|([\p{L}\p{N}_·]{1,12})(?:[（(][^）)\n]{1,12}[）)])?[：:])\s*[“「『]/gu)) {
        const name = String(match[1] || match[2] || '').trim();
        if (!name || isSceneBannerSpeakerLabel(name) || /^(?:旁白|系统|天机选项)$/.test(name)) continue;
        if (!seenSpeakers.has(name)) {
          seenSpeakers.add(name);
          speakers.push(name);
        }
      }
    }

    if (time && location && speakers.length) break;
  }

  return { time, location, speakers: speakers.slice(0, 6) };
}

function summarizeMvuPatches(mvuPatches) {
  const patches = Array.isArray(mvuPatches) ? mvuPatches : [];
  const ops = patches.flatMap((patch) => {
    if (!patch || typeof patch !== 'object') return [];
    if (Array.isArray(patch.operations)) return patch.operations;
    if (Array.isArray(patch.patches)) return patch.patches;
    return [patch];
  });

  const chips = [];
  for (const op of ops) {
    if (!op || typeof op !== 'object') continue;
    const rawPath = String(op.path || op.key || op.target || '').trim();
    const fieldName = rawPath.split('.').pop()?.trim() || '状态';
    const type = String(op.op || op.type || 'set').toLowerCase();
    const val = op.delta ?? op.amount ?? op.value;
    if ((type === 'add' || type === 'inc' || type === 'delta') && Number.isFinite(Number(val))) {
      const num = Number(val);
      const sign = num >= 0 ? `+${num}` : String(num);
      chips.push({
        label: `${num >= 0 ? '✦' : '💠'} ${fieldName} ${sign}`,
        tone: num >= 0 ? 'positive' : 'negative',
        detail: `${rawPath}: ${sign}`
      });
    } else if (val !== undefined && val !== null && typeof val !== 'object') {
      const text = String(val).slice(0, 14);
      chips.push({
        label: `📦 ${fieldName} → ${text}`,
        tone: 'neutral',
        detail: `${rawPath} → ${String(val)}`
      });
    } else if (rawPath) {
      chips.push({ label: `📦 ${fieldName} 已更新`, tone: 'neutral', detail: rawPath });
    }
  }
  return chips;
}

function resolveAdjudicationCount(adjudication) {
  if (!adjudication || typeof adjudication !== 'object') return 0;
  if (Array.isArray(adjudication.accepted)) return adjudication.accepted.length;
  if (Array.isArray(adjudication.applied)) return adjudication.applied.length;
  if (Array.isArray(adjudication.effects)) return adjudication.effects.length;
  return Number(adjudication.acceptedCount || 0) || 0;
}

function resolveWorldBookActivationEntries(activation) {
  if (!activation) return [];
  const rawList = Array.isArray(activation)
    ? activation
    : (activation.activatedEntries || activation.entries || activation.matched || activation.active || []);
  if (!Array.isArray(rawList)) return [];
  return rawList.map((entry, idx) => {
    if (typeof entry === 'string') return { title: entry, keys: '' };
    if (!entry || typeof entry !== 'object') return null;
    const title = String(entry.title || entry.comment || entry.name || entry.id || `条目 ${idx + 1}`).trim();
    const keys = Array.isArray(entry.matchedKeys || entry.keys)
      ? (entry.matchedKeys || entry.keys).slice(0, 4).join(', ')
      : String(entry.matchedKey || '');
    return { title, keys };
  }).filter(Boolean).slice(0, 16);
}
