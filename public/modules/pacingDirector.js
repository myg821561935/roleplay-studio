export const PACING_BEATS = Object.freeze([
  { id: 'auto', label: '顺其自然', badge: '节奏', guidance: '' },
  { id: 'buildup', label: '蓄力铺垫', badge: '蓄力铺垫', guidance: '【本轮导演节拍：蓄力铺垫】放慢冲突节奏，细化环境伏笔、暗流试探与细节观察，暂不急于揭晓最终底牌。' },
  { id: 'tension', label: '悬念升温', badge: '悬念升温', guidance: '【本轮导演节拍：悬念升温】加重危机感、言外之意或信息压迫，在回合末留下明确可承接的悬念转折。' },
  { id: 'climax', label: '高潮交锋', badge: '高潮交锋', guidance: '【本轮导演节拍：高潮交锋】正面推进关键对峙或动作结算，强化果断后果与戏剧张力，避免重复拖延前置条件。' },
  { id: 'aftermath', label: '余韵收束', badge: '余韵收束', guidance: '【本轮导演节拍：余韵收束】从激烈冲突后沉降下来，重点刻画余波清算、关系温度变化与下一段行程的休整落点。' }
]);

export function normalizePacingBeat(value) {
  const id = String(value || 'auto').trim().toLowerCase();
  return PACING_BEATS.some((item) => item.id === id) ? id : 'auto';
}

export function getPacingBeatMeta(value) {
  const id = normalizePacingBeat(value);
  return PACING_BEATS.find((item) => item.id === id) || PACING_BEATS[0];
}

export function formatHudDraftAction(key = '', value = '') {
  const cleanKey = String(key || '').trim();
  const cleanValue = String(value || '').trim();
  if (!cleanValue) return '';
  if (/(?:物品|背包|持有|法宝|装备|道具)/iu.test(cleanKey)) {
    return `我检查并准备使用随身的「${cleanValue}」。`;
  }
  if (/(?:功法|武学|技能|法术|神通|招式)/iu.test(cleanKey)) {
    return `我调息运转「${cleanValue}」，顺势试探当下动静。`;
  }
  if (/(?:线索|传闻|情报)/iu.test(cleanKey)) {
    return `我顺着「${cleanValue}」这道线索进一步查探。`;
  }
  if (/(?:地点|位置|所在)/iu.test(cleanKey)) {
    return `我环顾「${cleanValue}」四周细节，留意异常动静。`;
  }
  if (/(?:任务|目标|委托)/iu.test(cleanKey)) {
    return `我围绕当前目标「${cleanValue}」继续推进。`;
  }
  if (/(?:时间|时刻|日期)/iu.test(cleanKey)) {
    return `我留意当下「${cleanValue}」的时辰节点，准备下一步行动。`;
  }
  return `我确认「${cleanValue}」的状态并作应对。`;
}

export function createPacingDirectorController({
  state = {},
  documentObject = globalThis.document
} = {}) {
  let bound = false;

  function sync() {
    const activeBeat = getPacingBeatMeta(state.pacingBeat);
    state.pacingBeat = activeBeat.id;
    const badge = documentObject?.getElementById?.('pacing-director-trigger');
    if (badge) {
      badge.textContent = activeBeat.label;
      badge.classList?.toggle?.('is-active', activeBeat.id !== 'auto');
    }
    const section = documentObject?.querySelector?.('.composer-pacing-section');
    const menuTrigger = section?.closest?.('details.composer-action-menu')?.querySelector?.('.composer-menu-trigger');
    if (menuTrigger) {
      menuTrigger.classList?.toggle?.('has-active-pacing', activeBeat.id !== 'auto');
      menuTrigger.textContent = activeBeat.id === 'auto' ? '创作工具' : `创作工具 · ${activeBeat.badge}`;
    }
    const buttons = documentObject?.querySelectorAll?.('[data-pacing-beat]') || [];
    buttons.forEach((btn) => {
      const matched = btn.dataset?.pacingBeat === activeBeat.id;
      btn.classList?.toggle?.('active', matched);
      btn.setAttribute?.('aria-pressed', matched ? 'true' : 'false');
    });
  }

  function handleMenuClick(event) {
    const btn = event?.target?.closest?.('[data-pacing-beat]');
    if (!btn) return;
    state.pacingBeat = normalizePacingBeat(btn.dataset.pacingBeat);
    sync();
    const details = btn.closest?.('details.composer-action-menu');
    if (details) details.open = false;
  }

  function bind() {
    if (bound) return;
    bound = true;
    const section = documentObject?.querySelector?.('.composer-pacing-section');
    section?.addEventListener?.('click', handleMenuClick);
    sync();
  }

  return { bind, sync };
}
