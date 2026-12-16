/**
 * 多角色群聊增强工具：从角色资产库/预设一键导入群聊成员 + 成员行“点名下轮发言”快捷动作。
 */
export function buildGroupMemberFromCharacter(card = {}, createMemberId = () => `member-${Date.now()}`) {
  return {
    id: createMemberId(),
    name: String(card.name || '未命名角色').trim().slice(0, 30),
    role: String(card.role || '互动角色').trim().slice(0, 60),
    description: String(card.description || '').trim(),
    personality: String(card.personality || '').trim(),
    scenario: String(card.scenario || '').trim(),
    systemPrompt: String(card.systemPrompt || '').trim(),
    talkativeness: 0.6,
    enabled: true,
    ...(card.portrait ? { portrait: card.portrait } : {}),
    ...(card.expressions ? { expressions: card.expressions } : {})
  };
}

export function appendGroupMemberQuickSelect({
  header,
  member,
  index,
  documentObject = globalThis.document
}) {
  if (!member?.name || typeof documentObject?.createElement !== 'function') return null;
  const pickBtn = documentObject.createElement('button');
  pickBtn.className = 'ghost-button compact';
  pickBtn.type = 'button';
  pickBtn.textContent = '点名';
  pickBtn.title = `指定 ${member.name} 为下一轮发言者`;
  pickBtn.dataset.pickGroupSpeaker = String(index);
  header.append(pickBtn);
  return pickBtn;
}

export function bindGroupImportAction({
  els,
  state,
  getMembers,
  replaceMembers,
  renderGroupMembers,
  createMemberId,
  setStatus,
  promptUser = (msg, initial) => globalThis.window?.prompt?.(msg, initial)
}) {
  els.importGroupMemberCard?.addEventListener('click', () => {
    const library = Array.isArray(window?.__assets?.characters) ? window.__assets.characters : [];
    const presets = Array.isArray(state.config?.characterPresets) ? state.config.characterPresets : [];
    const pool = [
      ...library.map((c) => c),
      ...presets.map((p) => p?.characterCard || p)
    ].filter((c) => c && String(c.name || '').trim());

    if (!pool.length) {
      setStatus(els.groupMembersStatus, '角色资产库暂无可导入角色', 'error');
      return;
    }
    const existingNames = new Set(getMembers().map((m) => String(m?.name || '').trim().toLowerCase()));
    const available = pool.filter((c) => !existingNames.has(String(c.name).trim().toLowerCase()));
    const list = available.length ? available : pool;
    const namesHint = list.slice(0, 8).map((c, i) => `${i + 1}. ${c.name}`).join('\n');
    const answer = promptUser(`输入要导入的角色序号或名称：\n${namesHint}`, '1');
    if (!answer) return;
    const trimmed = String(answer).trim();
    const num = Number(trimmed);
    const chosen = Number.isInteger(num) && num >= 1 && num <= list.length
      ? list[num - 1]
      : list.find((c) => String(c.name).trim().toLowerCase() === trimmed.toLowerCase());
    if (!chosen) {
      setStatus(els.groupMembersStatus, '未找到匹配的角色卡', 'error');
      return;
    }
    const member = buildGroupMemberFromCharacter(chosen, createMemberId);
    replaceMembers([...getMembers(), member]);
    renderGroupMembers();
    setStatus(els.groupMembersStatus, `已从角色库导入「${member.name}」`, 'ok');
  });
}
