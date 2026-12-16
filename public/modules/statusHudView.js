const METER_KEY_PATTERN = /(?:血|命|HP|灵力|法力|MP|真气|魂|神识|SAN|理智|体力|精力|耐力|好感|信任|警惕|进度|充能|经验)/iu;
const CHIP_KEY_PATTERN = /(?:物品|背包|持有|法宝|装备|状态|词条|特质|Buff|线索|在场|人物|同伴)/iu;
const INTERACTIVE_KV_PATTERN = /(?:时间|地点|位置|任务|目标|功法|武学|技能|状态|秘术|线索)/iu;
const TRAILING_CHOICE_STUB_PATTERN = /(?:^|\r?\n|(?<=[。！？!?…”」』]))\s*(?:>\s*)?(?:#{1,6}\s*)?(?:\*\*|__)?\s*(?:选项说明|行动选项|可选行动|下一步选项|抉择说明)\s*[：:]?\s*(?:\*\*|__)?\s*$/u;

export function parseStatusHudSections(rawContent) {
  const cleanedRaw = String(rawContent || '')
    .replace(/\r\n?/g, '\n')
    .replace(TRAILING_CHOICE_STUB_PATTERN, '')
    .trim();
  const lines = cleanedRaw.split('\n');
  const sections = [];
  let current = { title: '', items: [], notes: [] };
  const pushCurrent = () => {
    if (current.title || current.items.length || current.notes.length) sections.push(current);
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line || line === '```' || /^```(?:ya?ml|json|md|markdown)?$/i.test(line)) continue;
    const heading = line.match(/^(?:[『【\[]([^』】\]]{1,24})[』】\]]|#{1,4}\s+(.+))$/u);
    if (heading) {
      pushCurrent();
      current = { title: String(heading[1] || heading[2] || '').trim(), items: [], notes: [] };
      continue;
    }

    // Markdown 管道表格块
    if (isPipeTableRow(line)) {
      const tableLines = [];
      while (i < lines.length && isPipeTableRow(lines[i].trim())) {
        tableLines.push(lines[i].trim());
        i += 1;
      }
      i -= 1;
      const tableItems = parseMarkdownPipeTable(tableLines);
      if (tableItems.length) {
        current.items.push(...tableItems);
        continue;
      }
    }

    // 单行竖线分隔多字段（至少包含两处 k:v）
    if (/[｜|]/u.test(line)) {
      const segments = line.split(/\s*[｜|]\s*/u).map((s) => s.trim()).filter(Boolean);
      const kvPairs = segments.map(matchSingleKvLine).filter(Boolean);
      if (segments.length >= 2 && kvPairs.length >= 2) {
        kvPairs.forEach(({ key, value }) => current.items.push(classifyStatusItem(key, value)));
        continue;
      }
    }

    const kv = matchSingleKvLine(line);
    if (kv) {
      current.items.push(classifyStatusItem(kv.key, kv.value));
      continue;
    }

    current.notes.push(line.replace(/^(?:\*\*|__)(.+?)(?:\*\*|__)$/u, '$1'));
  }
  pushCurrent();
  return sections;
}

function matchSingleKvLine(line) {
  const match = String(line || '').match(/^[-*•·]?\s*([^：:\n]{1,24})\s*[：:]\s*(.+)$/u);
  if (!match) return null;
  const key = match[1].replace(/\*\*/gu, '').trim();
  const value = match[2].replace(/\*\*/gu, '').trim();
  if (!key || !value) return null;
  return { key, value };
}

function isPipeTableRow(line) {
  return line.startsWith('|') && line.endsWith('|') && line.length >= 3;
}

function parseMarkdownPipeTable(lines = []) {
  const rows = lines
    .filter((line) => !/^\|[\s:|-]+\|$/.test(line))
    .map((line) => line.slice(1, -1).split('|').map((cell) => cell.replace(/\*\*/gu, '').trim()));
  if (!rows.length) return [];
  const headerCandidate = rows[0] || [];
  const hasHeader = rows.length >= 2 && (
    lines.some((line) => /^\|[\s:|-]+\|$/.test(line))
    || headerCandidate.some((cell) => /^(?:角色|人物|姓名|名称|属性|项目|栏位|状态|好感|好感度|位置|当前状态)$/u.test(cell))
  );
  const headers = hasHeader ? headerCandidate : [];
  const dataRows = hasHeader ? rows.slice(1) : rows;
  const items = [];
  for (const row of dataRows) {
    if (row.length === 2 && row[0] && row[1]) {
      items.push(classifyStatusItem(row[0], row[1]));
    } else if (row.length >= 3 && row[0]) {
      for (let col = 1; col < row.length; col += 1) {
        const val = row[col];
        if (!val) continue;
        const header = headers[col] ? ` · ${headers[col]}` : '';
        items.push(classifyStatusItem(`${row[0]}${header}`.slice(0, 24), val));
      }
    }
  }
  return items;
}

function classifyStatusItem(key, value) {
  const ratioMatch = value.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)(?:\s*(.*))?$/u);
  if (ratioMatch) {
    const current = Number(ratioMatch[1]);
    const max = Number(ratioMatch[2]);
    if (max > 0 && (METER_KEY_PATTERN.test(key) || max === 100 || max === 1000)) {
      const percent = Math.max(0, Math.min(100, Math.round((current / max) * 100)));
      return { kind: 'meter', key, value, percent, tone: resolveMeterTone(key) };
    }
  }
  const pctMatch = value.match(/^(\d{1,3}(?:\.\d+)?)\s*%$/u);
  if (pctMatch && Number(pctMatch[1]) <= 100) {
    return {
      kind: 'meter',
      key,
      value,
      percent: Math.max(0, Math.min(100, Math.round(Number(pctMatch[1])))),
      tone: resolveMeterTone(key)
    };
  }
  if (CHIP_KEY_PATTERN.test(key) && /[、,，｜|]/u.test(value)) {
    const chips = value.split(/\s*[、,，｜|]\s*/u).map((s) => s.trim()).filter(Boolean);
    if (chips.length >= 2 && chips.length <= 10 && chips.every((c) => c.length <= 18)) {
      return { kind: 'chips', key, chips };
    }
  }
  return { kind: 'kv', key, value };
}

function resolveMeterTone(key) {
  if (/(?:血|命|HP|警惕|危险)/iu.test(key)) return 'health';
  if (/(?:灵力|法力|MP|真气|充能|体力|精力)/iu.test(key)) return 'mana';
  if (/(?:好感|信任|关系)/iu.test(key)) return 'affection';
  return 'spirit';
}

export function renderStatusHudBody(container, rawContent, documentObject = globalThis.document) {
  if (!container || typeof documentObject?.createElement !== 'function') return;
  const text = String(rawContent || '').replace(TRAILING_CHOICE_STUB_PATTERN, '').trim();
  const sections = parseStatusHudSections(text);
  const totalItems = sections.reduce((sum, sec) => sum + sec.items.length, 0);
  const totalNotes = sections.reduce((sum, sec) => sum + sec.notes.length, 0);

  if (totalItems === 0 || (totalItems === 1 && totalNotes === 0)) {
    const plain = documentObject.createElement('div');
    plain.className = 'hud-plain-copy';
    plain.textContent = text;
    container.append(plain);
    syncFakeTextContent(container, text);
    return;
  }

  const root = documentObject.createElement('div');
  root.className = 'status-hud-root';

  sections.forEach((section) => {
    if (!section.items.length && !section.notes.length) return;
    const block = documentObject.createElement('div');
    block.className = 'hud-section';
    if (section.title) {
      const title = documentObject.createElement('div');
      title.className = 'hud-section-heading';
      title.textContent = section.title;
      block.append(title);
    }

    const meters = section.items.filter((i) => i.kind === 'meter');
    const chipsList = section.items.filter((i) => i.kind === 'chips');
    const kvs = section.items.filter((i) => i.kind === 'kv');

    if (meters.length) {
      const meterWrap = documentObject.createElement('div');
      meterWrap.className = 'hud-meter-list';
      meters.forEach((m) => {
        const row = documentObject.createElement('div');
        row.className = `hud-meter-item tone-${m.tone}`;
        const labelRow = documentObject.createElement('div');
        labelRow.className = 'hud-meter-label-row';
        const nameEl = documentObject.createElement('span');
        nameEl.className = 'hud-meter-key';
        nameEl.textContent = m.key;
        const valEl = documentObject.createElement('span');
        valEl.className = 'hud-meter-val';
        valEl.textContent = m.value;
        labelRow.append(nameEl, valEl);

        const track = documentObject.createElement('div');
        track.className = 'hud-meter-track';
        const fill = documentObject.createElement('div');
        fill.className = 'hud-meter-fill';
        if (fill.style) fill.style.width = `${m.percent}%`;
        track.append(fill);

        row.append(labelRow, track);
        meterWrap.append(row);
      });
      block.append(meterWrap);
    }

    if (kvs.length) {
      const grid = documentObject.createElement('div');
      grid.className = 'hud-kv-grid';
      kvs.forEach((item) => {
        const cell = documentObject.createElement('div');
        const interactive = INTERACTIVE_KV_PATTERN.test(item.key);
        cell.className = interactive ? 'hud-kv-cell is-interactive' : 'hud-kv-cell';
        if (interactive) {
          if (cell.dataset) {
            cell.dataset.hudActionKey = item.key;
            cell.dataset.hudActionValue = item.value;
          }
          cell.tabIndex = 0;
          cell.setAttribute?.('role', 'button');
          cell.title = '点击带入行动草稿';
        }
        const k = documentObject.createElement('span');
        k.className = 'hud-kv-key';
        k.textContent = item.key;
        const v = documentObject.createElement('span');
        v.className = 'hud-kv-val';
        v.textContent = item.value;
        cell.append(k, v);
        grid.append(cell);
      });
      block.append(grid);
    }

    chipsList.forEach((group) => {
      const wrap = documentObject.createElement('div');
      wrap.className = 'hud-chip-group';
      const label = documentObject.createElement('span');
      label.className = 'hud-chip-group-label';
      label.textContent = group.key;
      const list = documentObject.createElement('div');
      list.className = 'hud-chip-list';
      group.chips.forEach((chipText) => {
        const chip = documentObject.createElement('span');
        chip.className = 'hud-chip-item';
        chip.textContent = chipText;
        if (chip.dataset) {
          chip.dataset.hudChipKey = group.key;
          chip.dataset.hudChipValue = chipText;
        }
        chip.tabIndex = 0;
        chip.setAttribute?.('role', 'button');
        chip.title = `点击使用或查探「${chipText}」`;
        list.append(chip);
      });
      wrap.append(label, list);
      block.append(wrap);
    });

    if (section.notes.length) {
      const noteEl = documentObject.createElement('p');
      noteEl.className = 'hud-summary-note';
      noteEl.textContent = section.notes.join('\n');
      block.append(noteEl);
    }

    root.append(block);
  });

  container.append(root);
  syncFakeTextContent(container, text);
}

export function createCommunityPanelsViewNode(panels = {}, documentObject = globalThis.document) {
  if (!documentObject?.createElement) return null;
  const definitions = [
    { key: 'sceneStatus', label: '场景信息', icon: '◷', isHud: true },
    { key: 'characterStatus', label: '角色状态', icon: '❖', isHud: true },
    { key: 'relationshipStatus', label: '人物关系', icon: '❖', isHud: true },
    { key: 'runtimeNotice', label: '运行提示', icon: '△', isHud: false },
    { key: 'communityComment', label: '咪咪点评', icon: '🐱', isHud: false },
    { key: 'toolActivity', label: '检索记录', icon: '⌕', isHud: false },
    {
      key: 'directorNotes',
      label: '生成记录',
      icon: '◇',
      isHud: false,
      displayContent: '模型生成前的规划内容已从故事正文中分离。详细记录仅在右侧“导演注记”中按需审阅。'
    }
  ];
  const available = definitions
    .map((definition) => {
      const source = String(panels?.[definition.key] || '')
        .replace(TRAILING_CHOICE_STUB_PATTERN, '')
        .trim();
      return {
        ...definition,
        content: source ? (definition.displayContent || source) : ''
      };
    })
    .filter((definition) => definition.content);
  if (!available.length) return null;

  const wrap = documentObject.createElement('div');
  wrap.className = 'message-community-panels';
  available.forEach(({ key, label, icon, isHud, content }) => {
    const details = documentObject.createElement('details');
    details.className = `message-community-panel message-community-panel-${key}`;
    const summary = documentObject.createElement('summary');
    summary.textContent = `${icon} ${label}`;
    const body = documentObject.createElement('div');
    body.className = 'message-community-panel-content';
    if (isHud) renderStatusHudBody(body, content, documentObject);
    else body.textContent = content;
    details.append(summary, body);
    wrap.append(details);
  });
  return wrap;
}

function syncFakeTextContent(container, rawContent) {
  if (container && Object.hasOwn(container, 'textContent')) {
    container.textContent = String(rawContent || '');
  }
}
