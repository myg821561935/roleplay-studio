function normalizeKey(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .trim();
}

function cleanText(value, maxLen = 280) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function buildExistingIndex(worldBook = [], dismissedKeys = []) {
  const keys = new Set();
  for (const item of Array.isArray(worldBook) ? worldBook : []) {
    if (!item) continue;
    const titleKey = normalizeKey(item.title || item.comment || '');
    if (titleKey) keys.add(titleKey);
    const kws = Array.isArray(item.keywords) ? item.keywords : (Array.isArray(item.key) ? item.key : []);
    for (const kw of kws) {
      const n = normalizeKey(kw);
      if (n.length >= 2) keys.add(n);
    }
  }
  const dismissed = new Set((Array.isArray(dismissedKeys) ? dismissedKeys : []).map(String));
  return { keys, dismissed };
}

export function recommendWorldInfoEntries(session = {}, activeConfig = {}, { limit = 6 } = {}) {
  const worldBook = Array.isArray(activeConfig?.worldBook) && activeConfig.worldBook.length
    ? activeConfig.worldBook
    : (Array.isArray(session?.config?.worldBook) ? session.config.worldBook : []);
  const dismissedKeys = session?.memory?.dismissedWorldInfoKeys || [];
  const { keys: existingKeys, dismissed } = buildExistingIndex(worldBook, dismissedKeys);
  const worldState = session?.memory?.worldState || {};
  const mainCharKey = normalizeKey(activeConfig?.characterCard?.name || session?.config?.characterCard?.name || '');
  const protagonistKey = normalizeKey(worldState?.protagonist?.name || '');

  const seen = new Set();
  const recommendations = [];

  const pushRec = ({ category, categoryLabel, title, keywords = [], content, sourceLabel }) => {
    if (recommendations.length >= limit) return;
    const cleanTitle = cleanText(title, 60);
    const cleanContent = cleanText(content, 360);
    if (cleanTitle.length < 2 || cleanContent.length < 10) return;
    const titleKey = normalizeKey(cleanTitle);
    if (!titleKey || titleKey === mainCharKey || titleKey === protagonistKey) return;
    if (existingKeys.has(titleKey) || seen.has(titleKey)) return;
    const dismissKey = `${category}:${titleKey}`;
    if (dismissed.has(dismissKey)) return;
    seen.add(titleKey);

    const uniqueKeywords = [...new Set([
      cleanTitle,
      ...keywords.map((k) => cleanText(k, 28)).filter((k) => k.length >= 2)
    ])].slice(0, 5);

    recommendations.push({
      candidateId: `wi-${category}-${titleKey.slice(0, 14)}`,
      dismissKey,
      category,
      categoryLabel,
      title: cleanTitle,
      keywords: uniqueKeywords,
      content: cleanContent,
      depth: 6,
      sourceLabel
    });
  };

  // 1. 已登场且未入库的角色
  const relationships = Array.isArray(worldState.relationships) ? worldState.relationships : [];
  for (const char of Array.isArray(worldState.characters) ? worldState.characters : []) {
    if (!char || char.encountered === false) continue;
    const name = cleanText(char.name || char.title, 40);
    if (!name) continue;
    const relNotes = relationships
      .filter((rel) => rel && (rel.from === name || rel.to === name))
      .slice(0, 2)
      .map((rel) => `${rel.from}→${rel.to}（${rel.type || '关系'}）：${rel.details || ''}`)
      .filter(Boolean);
    const parts = [
      char.role ? `身份：${char.role}` : '',
      char.status ? `当前状态：${char.status}` : '',
      char.description || char.notes || '',
      ...relNotes
    ].filter(Boolean);
    pushRec({
      category: 'character',
      categoryLabel: '人物',
      title: name,
      keywords: [name, char.alias].filter(Boolean),
      content: parts.join('；'),
      sourceLabel: '世界状态 · 登场人物'
    });
  }

  // 2. 势力与制度
  for (const faction of Array.isArray(worldState.factions) ? worldState.factions : []) {
    const name = typeof faction === 'string' ? faction : (faction?.name || faction?.title);
    const desc = typeof faction === 'string'
      ? `剧情中已出现的势力组织：${faction}`
      : [faction?.stance || faction?.attitude, faction?.status, faction?.description || faction?.notes].filter(Boolean).join('；');
    pushRec({
      category: 'faction',
      categoryLabel: '势力',
      title: name,
      keywords: [name],
      content: desc || `剧情中已确认的势力：${name}`,
      sourceLabel: '世界状态 · 势力'
    });
  }

  for (const inst of Array.isArray(worldState.institutionLedger) ? worldState.institutionLedger : []) {
    const name = inst?.name || inst?.title || inst?.institution;
    if (!name) continue;
    const desc = [inst.role || inst.authority, inst.holder && `执掌：${inst.holder}`, inst.restrictions || inst.notes].filter(Boolean).join('；');
    pushRec({
      category: 'faction',
      categoryLabel: '制度',
      title: name,
      keywords: [name, inst.holder].filter(Boolean),
      content: desc,
      sourceLabel: '制度账本'
    });
  }

  // 3. 重要物品/信物/资源
  for (const res of Array.isArray(worldState.resourceLedger) ? worldState.resourceLedger : []) {
    const name = res?.item || res?.name || res?.title;
    if (!name) continue;
    const desc = [
      res.holder && `当前持有者：${res.holder}`,
      res.origin && `来源：${res.origin}`,
      res.restrictions || res.notes || res.status
    ].filter(Boolean).join('；');
    pushRec({
      category: 'item',
      categoryLabel: '物品',
      title: name,
      keywords: [name, res.holder].filter(Boolean),
      content: desc || `剧情关键资源：${name}`,
      sourceLabel: '资源权属账本'
    });
  }

  // 4. 已确认的记忆事实卡
  for (const card of Array.isArray(session?.memory?.memoryCards) ? session.memory.memoryCards.slice(-20).reverse() : []) {
    if (!card?.title || !card?.content) continue;
    if (card.extensions?.narrativeRole === 'drift') continue;
    pushRec({
      category: 'lore',
      categoryLabel: '设定',
      title: card.title,
      keywords: Array.isArray(card.keywords) ? card.keywords : [card.title],
      content: card.content,
      sourceLabel: '记忆事实卡'
    });
  }

  // 5. 知识图谱高连接度未入库实体
  const graph = session?.memory?.knowledgeGraph || {};
  const nodes = Array.isArray(graph.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph.edges) ? graph.edges : [];
  if (nodes.length && edges.length) {
    const edgeByNode = new Map();
    for (const edge of edges) {
      if (!edge) continue;
      for (const id of [edge.source, edge.target]) {
        if (!id) continue;
        if (!edgeByNode.has(id)) edgeByNode.set(id, []);
        edgeByNode.get(id).push(edge);
      }
    }
    for (const node of nodes) {
      const id = node?.id || node?.name;
      const related = edgeByNode.get(id) || [];
      if (related.length < 2) continue;
      const name = cleanText(node?.label || node?.name || id, 40);
      const desc = related
        .slice(0, 4)
        .map((e) => `${e.source} -[${e.label || e.type || '关联'}]-> ${e.target}`)
        .join('；');
      pushRec({
        category: node?.type === 'location' ? 'location' : 'lore',
        categoryLabel: node?.type === 'location' ? '地点' : '图谱',
        title: name,
        keywords: [name],
        content: desc,
        sourceLabel: '剧情知识图谱'
      });
    }
  }

  return recommendations;
}

export function adoptWorldInfoRecommendation(worldBook = [], candidate = {}) {
  const title = cleanText(candidate?.title, 80);
  const content = cleanText(candidate?.content, 1600);
  if (!title || !content) throw new Error('INVALID_WORLDINFO_RECOMMENDATION');

  const safeList = Array.isArray(worldBook) ? [...worldBook] : [];
  const keywords = [...new Set([
    title,
    ...(Array.isArray(candidate?.keywords) ? candidate.keywords : [])
      .map((k) => cleanText(k, 32))
      .filter((k) => k.length >= 2)
  ])].slice(0, 8);

  const entry = {
    id: `wb-rec-${Date.now()}-${safeList.length + 1}`,
    uid: safeList.length + 1,
    title,
    comment: title,
    keywords,
    key: keywords,
    content,
    enabled: true,
    constant: false,
    position: 'after_char',
    depth: Number.isFinite(Number(candidate?.depth)) ? Number(candidate.depth) : 6,
    order: 100,
    extensions: {
      origin: 'worldinfo-recommender',
      category: String(candidate?.category || 'lore'),
      visibility: 'player'
    }
  };
  safeList.push(entry);
  return { entry, worldBook: safeList };
}
