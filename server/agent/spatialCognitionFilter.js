/**
 * 空间认知隔离（信息迷雾）过滤器：
 * 当处于多角色群聊且当前发言角色与历史某些回合不在同一场景地点（且当时未在场），
 * 将异地对话原话折叠为信息迷雾边界提示，防止不在场角色拥有上帝视角。
 */
export function resolveActorSceneLocation(targetSpeaker, { memory = {}, groupMembers = [], characterCard = null } = {}) {
  const name = String(targetSpeaker || '').trim();
  if (!name) return '';
  const key = name.toLowerCase();

  const simActors = Array.isArray(memory?.simulation?.actors) ? memory.simulation.actors : [];
  const simMatch = simActors.find((a) => String(a?.name || '').trim().toLowerCase() === key && a?.enabled !== false);
  if (simMatch?.location && String(simMatch.location).trim() && String(simMatch.location).trim() !== '未知区域') {
    return String(simMatch.location).trim();
  }

  const memberMatch = (Array.isArray(groupMembers) ? groupMembers : [])
    .find((m) => m?.enabled !== false && String(m?.name || '').trim().toLowerCase() === key);
  if (memberMatch?.location && String(memberMatch.location).trim()) {
    return String(memberMatch.location).trim();
  }

  if (characterCard && String(characterCard.name || '').trim().toLowerCase() === key && characterCard.location) {
    return String(characterCard.location).trim();
  }
  return '';
}

export function applySpatialCognitionFilter({
  messages = [],
  targetSpeaker = '',
  memory = {},
  groupMembers = [],
  characterCard = null,
  options = {}
} = {}) {
  const sourceMessages = Array.isArray(messages) ? messages : [];
  const hasGroup = Array.isArray(groupMembers) && groupMembers.some((m) => m && m.enabled !== false && String(m.name || '').trim());
  if (!hasGroup || options?.spatialIsolation === false || !String(targetSpeaker || '').trim()) {
    return { messages: sourceMessages, promptConstraint: '', isolatedReport: null };
  }

  const speaker = String(targetSpeaker).trim();
  const speakerLocation = resolveActorSceneLocation(speaker, { memory, groupMembers, characterCard });
  if (!speakerLocation) {
    return { messages: sourceMessages, promptConstraint: '', isolatedReport: null };
  }

  const normalizedSpeakerLoc = normalizeLocationName(speakerLocation);
  const remoteLocations = new Set();
  let isolatedCount = 0;

  const filteredMessages = sourceMessages.map((msg) => {
    const msgLoc = String(msg?.sceneLocation || '').trim();
    if (!msgLoc || normalizeLocationName(msgLoc) === normalizedSpeakerLoc) return msg;
    if (String(msg?.speaker || '').trim().toLowerCase() === speaker.toLowerCase()) return msg;
    const continuityActors = Array.isArray(msg?.sceneContinuityActors) ? msg.sceneContinuityActors : [];
    if (continuityActors.some((actor) => String(actor || '').trim().toLowerCase() === speaker.toLowerCase())) {
      return msg;
    }

    isolatedCount += 1;
    remoteLocations.add(msgLoc);
    return {
      ...msg,
      content: `[空间认知隔离：此时 ${speaker} 位于「${speakerLocation}」，未在「${msgLoc}」现场，未听闻或目睹当时对话原话。]`
    };
  });

  if (isolatedCount === 0) {
    return { messages: sourceMessages, promptConstraint: '', isolatedReport: null };
  }

  const locationList = [...remoteLocations];
  const promptConstraint = [
    '# 视角与空间认知隔离约束',
    `当前发言角色「${speaker}」位于「${speakerLocation}」。此前共 ${isolatedCount} 条发生于异地（${locationList.join('、')}）的交互事件其并未亲历。`,
    `严守信息边界：除非已有角色当面转述或信件送达，否则「${speaker}」绝不知道上述异地对话原话与私密细节。`
  ].join('\n');

  return {
    messages: filteredMessages,
    promptConstraint,
    isolatedReport: {
      targetSpeaker: speaker,
      speakerLocation,
      isolatedCount,
      remoteLocations: locationList
    }
  };
}

function normalizeLocationName(value) {
  return String(value || '').replace(/[\s·・]/gu, '').trim().toLowerCase();
}
