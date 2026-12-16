const METER_KEY_PATTERN = /(?:血|命|HP|灵力|法力|MP|真气|魂|神识|SAN|理智|体力|精力|耐力|好感|信任|警惕|进度|充能|经验)/iu;
const CHIP_KEY_PATTERN = /(?:物品|背包|持有|法宝|装备|状态|词条|特质|Buff|线索)/iu;

export function parseStatusHudSections(rawContent) {
  const lines = String(rawContent || '').replace(/\r\n?/g, '\n').split('\n');
  const sections = [];
  let current = { title: '', items: [] };
  const pushCurrent = () => {
    if (current.title || current.items.length) sections.push(current);
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line === '```' || /^```(?:ya?ml|json|md)?$/i.test(line)) continue;
    const heading = line.match(/^(?:[『【\[]([^』】\]]{1,24})[』】\]]|#{1,4}\s+(.+))$/u);
    if (heading) {
      pushCurrent();
      current = { title: String(heading[1] || heading[2] || '').trim(), items: [] };
      continue;
    }
    const kv = line.match(/^[-*•·]?\s*([^：:\n]{1,24})\s*[：:]\s*(.+)$/u);
    if (!kv) continue;
    const key = kv[1].replace(/\*\*/gu, '').trim();
    const value = kv[2].replace(/\*\*/gu, '').trim();
    if (!key || !value) continue;
    current.items.push(classifyStatusItem(key, value));
  }
  pushCurrent();
  return sections;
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
  const text = String(rawContent || '');
  const sections = parseStatusHudSections(text);
  const totalItems = sections.reduce((sum, sec) => sum + sec.items.length, 0);

  if (totalItems < 2) {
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
    if (!section.items.length) return;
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
        cell.className = 'hud-kv-cell';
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
        list.append(chip);
      });
      wrap.append(label, list);
      block.append(wrap);
    });

    root.append(block);
  });

  container.append(root);
  syncFakeTextContent(container, text);
}

function syncFakeTextContent(container, rawContent) {
  if (container && Object.hasOwn(container, 'textContent')) {
    container.textContent = String(rawContent || '');
  }
}
