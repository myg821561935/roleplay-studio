export function rollFateCheck(rng = Math.random) {
  const raw = typeof rng === 'function' ? Number(rng()) : Math.random();
  const bounded = Number.isFinite(raw) ? Math.min(0.999999, Math.max(0, raw)) : 0.5;
  const roll = Math.floor(bounded * 20) + 1;
  return evaluateFateRoll(roll);
}

export function evaluateFateRoll(roll) {
  const score = Math.min(20, Math.max(1, Math.round(Number(roll) || 10)));
  if (score === 20) {
    return { roll: score, tier: 'crit-success', label: '天命大吉 · 大成功', tone: 'crit-success' };
  }
  if (score >= 15) {
    return { roll: score, tier: 'success', label: '顺遂 · 检定成功', tone: 'success' };
  }
  if (score >= 8) {
    return { roll: score, tier: 'neutral', label: '中平 · 勉强周旋', tone: 'neutral' };
  }
  if (score >= 2) {
    return { roll: score, tier: 'fail', label: '凶险 · 检定失利', tone: 'fail' };
  }
  return { roll: score, tier: 'crit-fail', label: '劫数 · 大失败', tone: 'crit-fail' };
}

export function formatFateCheckPrefix(fateCheck) {
  if (!fateCheck?.enabled || !fateCheck.roll) return '';
  return `【命运检定：D20=${fateCheck.roll} · ${fateCheck.label}】`;
}

export function consumePendingFateCheckPrefix(state) {
  const pending = state?.pendingFateCheck;
  if (!pending?.enabled) return '';
  const prefix = formatFateCheckPrefix(pending);
  state.pendingFateCheck = null;
  return prefix ? `${prefix}\n` : '';
}

export function renderFateCheckCard({
  container,
  state = {},
  rollResult = null,
  documentObject = globalThis.document
} = {}) {
  if (!container || typeof documentObject?.createElement !== 'function') return null;
  const result = rollResult || rollFateCheck();
  state.pendingFateCheck = { ...result, enabled: true };

  let card = container.querySelector?.('.fate-check-card');
  if (!card) {
    card = documentObject.createElement('div');
    card.className = 'fate-check-card';
    container.append(card);
  }
  card.dataset.fateTone = result.tone;
  card.innerHTML = '';

  const die = documentObject.createElement('span');
  die.className = `fate-check-die tone-${result.tone}`;
  die.textContent = String(result.roll);

  const info = documentObject.createElement('div');
  info.className = 'fate-check-info';
  const title = documentObject.createElement('strong');
  title.textContent = `D20 天机灵签 · ${result.label}`;
  const hint = documentObject.createElement('span');
  hint.textContent = '已附于本轮行动前导（再次点击下方任意行动即可带入判定）';
  info.append(title, hint);

  const actions = documentObject.createElement('div');
  actions.className = 'fate-check-actions';

  const rerollBtn = documentObject.createElement('button');
  rerollBtn.type = 'button';
  rerollBtn.className = 'fate-check-btn';
  rerollBtn.dataset.fateCheckReroll = 'true';
  rerollBtn.textContent = '重抽';

  const toggleBtn = documentObject.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'fate-check-btn is-active';
  toggleBtn.dataset.fateCheckToggle = 'true';
  toggleBtn.textContent = '✓ 已带入';

  actions.append(rerollBtn, toggleBtn);
  card.append(die, info, actions);
  return card;
}
