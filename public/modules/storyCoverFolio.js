import { narrativeGreeting } from './journeyText.js';

const SAFE_ART_URL_PATTERN = /^(?:\/api\/|\/assets\/|https?:\/\/|data:image\/)/i;
const META_ENTRY_PATTERN = /(?:状态栏|变量|MVU|输出格式|格式要求|正则|regex|思维链|cot|system|prompt|指令|规则说明|作者的话)/iu;
const LORE_PRIORITY_PATTERN = /(?:世界|背景|时代|朝代|王朝|地理|势力|宗门|格局|历史|设定|城市|主角|人物)/u;

export function stripBookGuillemets(title = '') {
  return String(title || '')
    .trim()
    .replace(/^《+/u, '')
    .replace(/》+$/u, '')
    .trim();
}

export function sanitizeDoubleGuillemets(text = '') {
  return String(text || '')
    .replace(/《《([^》]+》[^《》]{0,32})》》?/gu, '《$1')
    .replace(/《《([^《》]+)》》?/gu, '《$1》');
}

export function isGenericPackBoilerplate(text = '') {
  const clean = String(text || '').trim();
  if (!clean) return true;
  return /由本地素材(?:组装生成|创建)/u.test(clean)
    || /^原创世界\s*《/u.test(clean)
    || /^由所选内容包完整派生/u.test(clean);
}

const GENRE_DISPLAY_LABELS = {
  xianxia: '太虚仙侠',
  xuanhuan: '神荒玄幻',
  mingmo: '明末风云',
  lingyi: '民俗灵异',
  yingxiongzhi: '英雄志群像',
  modern: '现代都市'
};

function formatGenreDisplay(genre = '', tpl = {}) {
  const raw = String(tpl?.genreLabel || '').trim();
  if (raw) return raw;
  const key = String(genre || '').trim().toLowerCase();
  return GENRE_DISPLAY_LABELS[key] || (key && !/^[a-z0-9_-]+$/i.test(key) ? key : '互动叙事');
}

function summarizePlainText(text = '', maxLen = 78) {
  const compact = String(text || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/```[a-z0-9_-]*\s*/gi, ' ')
    .replace(/```/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[#>*_`~]+/g, ' ')
    .replace(/\[[^\]]{0,24}\]\s*/g, '')
    .replace(/^\s*(?:yaml|json|xml|html|markdown|md)\b[\s:：]*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (compact.length <= maxLen) return compact;
  return `${compact.slice(0, maxLen).trim()}…`;
}

export function extractGreetingMeta(rawGreeting = '', index = 0) {
  const raw = String(rawGreeting || '').trim();
  const cleaned = String(narrativeGreeting(raw) || raw)
    .replace(/```[a-z0-9_-]*\s*/gi, '\n')
    .replace(/```/g, '\n')
    .replace(/^\s*(?:yaml|json|xml|html|markdown|md)\b[\s:：]*/gim, '')
    .trim();
  const badgeLabel = index === 0 ? '首幕' : `卷${index + 1}`;
  let sceneTag = '';

  const bracketMatch = raw.match(/^\s*[【\[《「]([^】\]》」\n]{2,22})[】\]》」]/u)
    || cleaned.match(/^\s*[【\[《「]([^】\]》」\n]{2,22})[】\]》」]/u);
  if (bracketMatch) {
    sceneTag = bracketMatch[1].trim();
  }

  if (!sceneTag) {
    const headingMatch = cleaned.match(/^\s*#{1,3}\s*([^\n]{2,24})/u);
    if (headingMatch) sceneTag = headingMatch[1].replace(/[*`]+/g, '').trim();
  }

  if (!sceneTag) {
    const lines = cleaned.split(/\n+/).map((line) => line.trim()).filter(Boolean);
    const metaLine = lines.find((line) => line.length >= 4 && line.length <= 24 && (/[·|｜年朝府城宫宗院楼室]/u.test(line) && !/[。！？!?]/u.test(line)));
    if (metaLine) {
      sceneTag = metaLine.replace(/^[#\s·]+/u, '').slice(0, 22).trim();
    }
  }

  if (!sceneTag && cleaned) {
    const firstClause = cleaned
      .replace(/^\s*[*_`~#>]+/u, '')
      .split(/[。！？!?；;\n，,]+/u)
      .map((part) => part.trim())
      .find((part) => part.length >= 2);
    if (firstClause) sceneTag = firstClause.slice(0, 14);
  }

  const fullLabel = sceneTag
    ? `${badgeLabel} · ${sceneTag}`
    : (index === 0 ? '默认主开场' : `切入分支 ${index}`);
  const excerpt = summarizePlainText(cleaned, 130);
  return { badgeLabel, sceneTag, fullLabel, excerpt };
}

export function resolveStoryCoverArtwork({ state = {}, tpl = {} } = {}) {
  const packId = tpl?.packId || state.session?.basePackId || '';
  const boundPack = packId
    ? (Array.isArray(state.contentPacks) ? state.contentPacks : []).find((p) => p?.id === packId)
    : null;
  const candidates = [
    state.config?.characterCard?.portrait?.url,
    boundPack?.characterPortrait?.url,
    boundPack?.stageBackground?.url,
    state.session?.settings?.backgroundImage
  ];
  for (const raw of candidates) {
    const url = String(raw || '').trim();
    if (url && SAFE_ART_URL_PATTERN.test(url)) return url;
  }
  return '';
}

export function extractStoryLoreHighlights({ state = {}, tpl = {}, maxItems = 3 } = {}) {
  const highlights = [];
  const seenTitles = new Set();

  const entries = Array.isArray(state.config?.worldBook) ? state.config.worldBook : [];
  const ranked = entries
    .filter((entry) => entry && entry.enabled !== false)
    .filter((entry) => entry?.extensions?.visibility !== 'gm' && entry?.visibility !== 'gm' && entry?.extensions?.gmOnly !== true)
    .map((entry, idx) => {
      const title = String(entry.title || entry.comment || '').replace(/\s+/g, ' ').trim();
      const snippet = summarizePlainText(entry.content || '', 78);
      if (!title || snippet.length < 12 || META_ENTRY_PATTERN.test(title)) return null;
      const priority = (LORE_PRIORITY_PATTERN.test(title) ? 20 : 0)
        + (entry.constant ? 6 : 0)
        + (snippet.length >= 28 ? 4 : 0);
      return { title: title.slice(0, 18), snippet, priority, idx };
    })
    .filter(Boolean)
    .sort((a, b) => b.priority - a.priority || a.idx - b.idx);

  for (const item of ranked) {
    if (highlights.length >= maxItems) break;
    if (seenTitles.has(item.title)) continue;
    seenTitles.add(item.title);
    highlights.push({ title: item.title, snippet: item.snippet });
  }

  if (highlights.length < maxItems && tpl?.tabs && typeof tpl.tabs === 'object') {
    for (const [key, tab] of Object.entries(tpl.tabs)) {
      if (highlights.length >= maxItems) break;
      const title = String(tab?.label || key || '').trim().slice(0, 18);
      const snippet = summarizePlainText(tab?.content || '', 78);
      if (!title || snippet.length < 10 || seenTitles.has(title)) continue;
      seenTitles.add(title);
      highlights.push({ title, snippet });
    }
  }

  return highlights.slice(0, maxItems);
}

function collectCoverGreetings(state = {}, tpl = {}) {
  const card = state.config?.characterCard || {};
  const alts = Array.isArray(tpl.alternateGreetings) && tpl.alternateGreetings.length
    ? tpl.alternateGreetings
    : Array.isArray(card.alternateGreetings) && card.alternateGreetings.length
      ? card.alternateGreetings
      : Array.isArray(card.alternate_greetings)
        ? card.alternate_greetings
        : [];
  const first = tpl.first_mes || card.firstMessage || card.first_mes || '';
  const unique = [];
  for (const item of [first, ...alts]) {
    const clean = String(item || '').trim();
    if (clean && !unique.includes(clean)) unique.push(clean);
  }
  return unique;
}

export function renderStoryCoverFolio({
  container,
  state = {},
  genre = '',
  tpl = {},
  workflowNode = null,
  actionsNode = null,
  documentObject = globalThis.document
} = {}) {
  if (!container || typeof documentObject?.createElement !== 'function') return null;
  container.dataset.prologueGenre = String(genre || '');
  container.classList?.add?.('epic-cover-page--folio');

  const card = state.config?.characterCard || {};
  const artworkUrl = resolveStoryCoverArtwork({ state, tpl });
  const loreHighlights = extractStoryLoreHighlights({ state, tpl, maxItems: 3 });
  const greetings = collectCoverGreetings(state, tpl);

  if (artworkUrl) {
    const backdrop = documentObject.createElement('div');
    backdrop.className = 'epic-cover-backdrop';
    backdrop.setAttribute('aria-hidden', 'true');
    const bgImg = documentObject.createElement('img');
    bgImg.src = artworkUrl;
    bgImg.alt = '';
    backdrop.append(bgImg);
    container.append(backdrop);
  }

  const folio = documentObject.createElement('div');
  folio.className = 'epic-cover-folio';

  // Left Column: Key Art Poster
  const poster = documentObject.createElement('aside');
  poster.className = 'epic-cover-poster';
  const frame = documentObject.createElement('div');
  frame.className = `epic-cover-poster-frame${artworkUrl ? '' : ' is-monogram'}`;
  if (artworkUrl) {
    const img = documentObject.createElement('img');
    img.src = artworkUrl;
    img.alt = String(tpl.title || card.name || '剧本封面');
    frame.append(img);
  } else {
    const glyph = documentObject.createElement('span');
    glyph.className = 'epic-cover-monogram';
    glyph.textContent = stripBookGuillemets(tpl.title || card.name || '灵').slice(0, 1) || '灵';
    const sub = documentObject.createElement('small');
    sub.textContent = formatGenreDisplay(genre, tpl);
    frame.append(glyph, sub);
  }

  const caption = documentObject.createElement('div');
  caption.className = 'epic-cover-poster-caption';
  const captionRole = documentObject.createElement('span');
  captionRole.textContent = formatGenreDisplay(genre, tpl);
  const captionName = documentObject.createElement('strong');
  captionName.textContent = stripBookGuillemets(card.name || tpl.title || '灵枢剧场');
  caption.append(captionRole, captionName);
  poster.append(frame, caption);

  // Right Column: Editorial Dossier
  const editorial = documentObject.createElement('div');
  editorial.className = 'epic-cover-editorial';

  const tagsRow = documentObject.createElement('div');
  tagsRow.className = 'epic-cover-tags';
  if (tpl.genreLabel) {
    const genrePill = documentObject.createElement('span');
    genrePill.className = 'epic-cover-tag is-genre';
    genrePill.textContent = String(tpl.genreLabel);
    tagsRow.append(genrePill);
  }
  const cardTags = Array.isArray(card.tags) ? card.tags : [];
  cardTags.slice(0, 4).forEach((tag) => {
    const cleanTag = String(tag || '').trim();
    if (!cleanTag) return;
    const pill = documentObject.createElement('span');
    pill.className = 'epic-cover-tag';
    pill.textContent = cleanTag;
    tagsRow.append(pill);
  });
  if (greetings.length > 0) {
    const greetPill = documentObject.createElement('span');
    greetPill.className = 'epic-cover-tag is-accent';
    greetPill.textContent = `📜 ${greetings.length} 幕开场切入`;
    tagsRow.append(greetPill);
  }
  if (tagsRow.childNodes?.length) editorial.append(tagsRow);

  const headingGroup = documentObject.createElement('header');
  headingGroup.className = 'epic-cover-heading';
  const title = documentObject.createElement('h1');
  title.textContent = String(tpl.title || card.name || '未命名剧本');
  const subtitle = documentObject.createElement('h2');
  subtitle.textContent = String(tpl.subtitle || '');
  headingGroup.append(title);
  if (subtitle.textContent) headingGroup.append(subtitle);
  editorial.append(headingGroup);

  const rawTagline = String(tpl.tagline || '').trim();
  const synopsisText = summarizePlainText(
    card.scenario
      || (!isGenericPackBoilerplate(rawTagline) ? rawTagline : '')
      || loreHighlights[0]?.snippet
      || sanitizeDoubleGuillemets(rawTagline),
    160
  );
  if (synopsisText) {
    const tagline = documentObject.createElement('p');
    tagline.className = 'epic-tagline';
    tagline.textContent = synopsisText;
    editorial.append(tagline);
  }

  if (loreHighlights.length > 0) {
    const loreGrid = documentObject.createElement('div');
    loreGrid.className = 'epic-cover-lore-grid';
    loreHighlights.forEach((item) => {
      const loreCard = documentObject.createElement('article');
      loreCard.className = 'epic-cover-lore-card';
      const strong = documentObject.createElement('strong');
      strong.textContent = item.title;
      const p = documentObject.createElement('p');
      p.textContent = item.snippet;
      loreCard.append(strong, p);
      loreGrid.append(loreCard);
    });
    editorial.append(loreGrid);
  }

  if (greetings.length > 0) {
    const greetBox = documentObject.createElement('section');
    greetBox.className = 'epic-cover-greetings';
    const gHead = documentObject.createElement('div');
    gHead.className = 'epic-cover-greetings-head';
    const gLabel = documentObject.createElement('strong');
    gLabel.textContent = '初幕引子预览';
    gHead.append(gLabel);

    const activeIdxRaw = Number(state.preferredOpeningGreetingIndex || 0);
    const activeIdx = Number.isInteger(activeIdxRaw) && activeIdxRaw >= 0 && activeIdxRaw < greetings.length
      ? activeIdxRaw
      : 0;

    const excerptEl = documentObject.createElement('p');
    excerptEl.className = 'epic-cover-greeting-excerpt';
    excerptEl.textContent = extractGreetingMeta(greetings[activeIdx], activeIdx).excerpt;

    if (greetings.length > 1) {
      const pillsWrap = documentObject.createElement('div');
      pillsWrap.className = 'epic-cover-greeting-pills';
      greetings.forEach((greeting, idx) => {
        const meta = extractGreetingMeta(greeting, idx);
        const btn = documentObject.createElement('button');
        btn.type = 'button';
        btn.className = `epic-cover-greeting-pill${idx === activeIdx ? ' is-selected' : ''}`;
        btn.setAttribute('data-cover-greeting-index', String(idx));
        btn.textContent = meta.fullLabel;
        btn.addEventListener('click', () => {
          state.preferredOpeningGreetingIndex = idx;
          pillsWrap.querySelectorAll?.('.epic-cover-greeting-pill')?.forEach?.((node) => node.classList?.remove?.('is-selected'));
          btn.classList?.add?.('is-selected');
          excerptEl.textContent = meta.excerpt;
        });
        pillsWrap.append(btn);
      });
      gHead.append(pillsWrap);
    }

    greetBox.append(gHead, excerptEl);
    editorial.append(greetBox);
  }

  if (workflowNode) editorial.append(workflowNode);
  if (actionsNode) editorial.append(actionsNode);

  folio.append(poster, editorial);
  container.append(folio);
  return folio;
}
