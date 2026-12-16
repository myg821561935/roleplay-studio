// 角色扮演面板的呈现归一化：
// 清除陈旧的「未生成结构化交互信息」与软性「写作检查（疑似问题...）」噪声提示
const SOFT_QUALITY_HEADING = '写作检查（疑似问题';
const SOFT_QUALITY_LINE = /^(?:疑似替玩家补充行动或内心：|近期已出现同一句叙述：|连续重复同一前置条件：)/u;

export function normalizeRoleplayPanelsForPresentation(panels = {}, { message = {}, presentation = null } = {}) {
  const next = { ...(panels && typeof panels === 'object' ? panels : {}) };
  const staleMissingStructureNotice = '本轮未生成结构化交互信息';
  const hasUsableProse = Boolean(String(message?.content || '').trim()) && !message?.turnFrameError;
  const hasRecoveredStructure = Boolean(message?.turnFrame)
    || /<turn[_-]?frame\b/i.test(String(message?.content || ''))
    || ['sceneStatus', 'characterStatus', 'relationshipStatus', 'nextCharacter']
      .some((key) => String(presentation?.panels?.[key] || '').trim());
  if (next.runtimeNotice) {
    const rawLines = String(next.runtimeNotice || '').split(/\r?\n/u);
    let insideSoftAudit = false;
    const filtered = rawLines.filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return false;
      if (trimmed.includes(SOFT_QUALITY_HEADING)) {
        insideSoftAudit = true;
        return false;
      }
      if (insideSoftAudit && SOFT_QUALITY_LINE.test(trimmed)) {
        return false;
      }
      insideSoftAudit = false;
      if ((hasRecoveredStructure || hasUsableProse) && trimmed.includes(staleMissingStructureNotice)) {
        return false;
      }
      return true;
    });
    const remaining = filtered.join('\n').trim();
    if (remaining) next.runtimeNotice = remaining;
    else delete next.runtimeNotice;
  }
  return next;
}
