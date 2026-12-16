import { renderSafeMarkdown } from '../markdown.js';

const QUOTED_SPEECH_PATTERN = /“[^”\n]{1,600}”|「[^」\n]{1,600}」|『[^』\n]{1,600}』/gu;
const SPEECH_CUE_PATTERN = /(?:说|说道|问|问道|答|答道|喊|喊道|开口|低声|轻声|沉声|喃喃|回应|应声|喝道|笑道|斥道|叫道|嘀咕)/u;
const SPOKEN_PUNCTUATION_PATTERN = /[，,。！？?!…]/u;
const IMMERSIVE_OPTIONS_PATTERN = /^(?:\[|【)天机选项[：:]/u;
const EXPLICIT_SPEAKER_PATTERN = /^(?:【([^】\n]{1,24})】|([\p{L}\p{N}_·]{1,16})(?:[（(][^）)\n]{1,12}[）)])?[：:])\s*(?=[“「『])/u;
const INVALID_SPEAKER_PATTERN = /^(?:天机选项|选项\s*\d+|系统|system)$/iu;
const CHARACTER_PORTRAIT_URL_PATTERN = /^\/api\/character-images\/[a-f0-9]{64}\.(?:png|jpg|webp|gif)$/u;
const HEADING_LINE_PATTERN = /^(#{1,4})\s+(.+)$/u;
const DIVIDER_BLOCK_PATTERN = /^(?:-{3,}|\*{3,}|_{3,})$/u;
const SCENE_HEADER_TITLE_PATTERN = /^(?:故事时间|当前时间|时间|所在地点|当前地点|当前场景|场景)(?:[｜|/／·\s]+(?:故事时间|当前时间|时间|所在地点|当前地点|当前场景|场景))*$/u;
const BRACKET_SCENE_STAMP_PATTERN = /^【([^】\n]{2,64})】$/u;

export function splitNarrativeBlocks(value) {
  const text = String(value || '').replace(/\r\n?/g, '\n').trim();
  if (!text) return [];

  const rawParagraphs = text
    .split(/\n{2,}/u)
    .map((content) => content.trim())
    .filter(Boolean);

  const blocks = [];
  for (let i = 0; i < rawParagraphs.length; i += 1) {
    const content = rawParagraphs[i];
    if (DIVIDER_BLOCK_PATTERN.test(content)) {
      blocks.push({ content: '', kind: 'divider', segments: [], speaker: '' });
      continue;
    }

    const lines = content.split('\n').map((line) => line.trim()).filter(Boolean);
    const firstHeading = lines[0]?.match(HEADING_LINE_PATTERN);
    if (firstHeading) {
      const level = firstHeading[1].length;
      const cleanTitle = stripOuterBold(firstHeading[2]);
      const restText = lines.slice(1).join('\n').trim();
      const isSceneHeading = SCENE_HEADER_TITLE_PATTERN.test(cleanTitle);

      if (isSceneHeading && restText && isSceneMetadataBlock(restText)) {
        blocks.push({
          content: restText,
          kind: 'scene-header',
          title: cleanTitle,
          lines: stripOuterBoldLines(restText),
          segments: [],
          speaker: ''
        });
        continue;
      }

      if (isSceneHeading && !restText && i + 1 < rawParagraphs.length && isSceneMetadataBlock(rawParagraphs[i + 1])) {
        const nextBlock = rawParagraphs[i + 1];
        i += 1;
        blocks.push({
          content: nextBlock,
          kind: 'scene-header',
          title: cleanTitle,
          lines: stripOuterBoldLines(nextBlock),
          segments: [],
          speaker: ''
        });
        continue;
      }

      if (isSceneHeading && !restText) {
        blocks.push({
          content: cleanTitle,
          kind: 'scene-header',
          title: '',
          lines: [cleanTitle],
          segments: [],
          speaker: ''
        });
        continue;
      }

      blocks.push({
        content: firstHeading[2].trim(),
        kind: 'heading',
        level,
        segments: [],
        speaker: ''
      });
      if (restText) {
        blocks.push(classifyNarrativeBlock(restText));
      }
      continue;
    }

    const bracketMatch = lines.length === 1 ? lines[0].match(BRACKET_SCENE_STAMP_PATTERN) : null;
    if (bracketMatch && isBracketSceneStamp(bracketMatch[1])) {
      const sceneLines = bracketMatch[1]
        .split(/[｜|]/u)
        .map((part) => part.trim())
        .filter(Boolean);
      blocks.push({
        content: bracketMatch[1],
        kind: 'scene-header',
        title: '',
        lines: sceneLines.length ? sceneLines : [bracketMatch[1].trim()],
        segments: [],
        speaker: ''
      });
      continue;
    }

    blocks.push(classifyNarrativeBlock(content));
  }

  return blocks;
}

export function renderNarrativeMarkdown(value, {
  role = 'assistant',
  speaker = '',
  portraitBySpeaker = {}
} = {}) {
  const text = String(value || '');
  if (role !== 'assistant') return renderSafeMarkdown(text);

  const blocks = splitNarrativeBlocks(text);
  if (!blocks.length) return '';

  const toneClass = speaker ? ` narrative-prose--tone-${resolveNarrativeSpeakerTone(speaker)}` : '';
  return `<div class="narrative-prose${toneClass}">${blocks.map((block) => renderNarrativeBlock(block, {
    fallbackSpeaker: speaker,
    portraitBySpeaker
  })).join('')}</div>`;
}

function classifyNarrativeBlock(content) {
  if (IMMERSIVE_OPTIONS_PATTERN.test(content)) {
    return { content, kind: 'special', segments: [], speaker: '' };
  }

  const explicitSpeaker = extractExplicitSpeaker(content);
  const prose = explicitSpeaker ? content.slice(explicitSpeaker.length).trim() : content;
  const segments = splitDialogueSegments(prose);
  const dialogueLength = segments
    .filter((segment) => segment.kind === 'dialogue')
    .reduce((total, segment) => total + segment.text.length, 0);
  const unindented = isMultiLineStructuredBlock(prose);
  if (!dialogueLength) return { content: prose, kind: 'narration', segments, speaker: '', unindented };

  const compact = prose.trim();
  const startsWithSpeech = /^[“「『]/u.test(compact);
  const dialogueDominant = startsWithSpeech && (
    dialogueLength / Math.max(1, compact.length) >= 0.52
    || compact.length - dialogueLength <= 28
  );
  return {
    content: prose,
    kind: dialogueDominant ? 'dialogue' : 'mixed',
    segments,
    speaker: dialogueDominant ? explicitSpeaker?.name || '' : '',
    unindented
  };
}

function extractExplicitSpeaker(content) {
  const match = String(content || '').match(EXPLICIT_SPEAKER_PATTERN);
  if (!match) return null;
  const name = String(match[1] || match[2] || '').trim();
  if (!name || INVALID_SPEAKER_PATTERN.test(name)) return null;
  return { name, length: match[0].length };
}

function splitDialogueSegments(content) {
  const segments = [];
  let cursor = 0;

  for (const match of content.matchAll(QUOTED_SPEECH_PATTERN)) {
    const index = Number(match.index || 0);
    const quote = match[0];
    if (!isLikelySpokenQuote(content, index, quote)) continue;
    if (index > cursor) segments.push({ kind: 'narration', text: content.slice(cursor, index) });
    segments.push({ kind: 'dialogue', text: quote });
    cursor = index + quote.length;
  }

  if (cursor < content.length) segments.push({ kind: 'narration', text: content.slice(cursor) });
  return segments.length ? segments : [{ kind: 'narration', text: content }];
}

function isLikelySpokenQuote(content, index, quote) {
  const inner = quote.slice(1, -1).trim();
  if (inner.length < 2) return false;
  if (SPOKEN_PUNCTUATION_PATTERN.test(inner)) return true;

  const before = content.slice(Math.max(0, index - 18), index);
  const after = content.slice(index + quote.length, index + quote.length + 18);
  if (SPEECH_CUE_PATTERN.test(`${before}${after}`)) return true;

  return content.trim() === quote.trim() && inner.length >= 3;
}

function renderNarrativeBlock(block, { fallbackSpeaker = '', portraitBySpeaker = {} } = {}) {
  if (block.kind === 'divider') {
    return '<hr class="narrative-block narrative-divider">';
  }

  if (block.kind === 'scene-header') {
    const titleHtml = block.title
      ? `<div class="narrative-scene-kicker">${renderSafeMarkdown(block.title)}</div>`
      : '';
    const linesHtml = (block.lines || [])
      .map((line) => `<div class="narrative-scene-line">${renderSafeMarkdown(line)}</div>`)
      .join('');
    return `<div class="narrative-block narrative-scene-banner" role="note">${titleHtml}<div class="narrative-scene-lines">${linesHtml}</div></div>`;
  }

  if (block.kind === 'heading') {
    const level = Math.min(4, Math.max(1, Number(block.level) || 2));
    return `<h3 class="narrative-block narrative-heading narrative-heading--l${level}">${renderSafeMarkdown(block.content)}</h3>`;
  }

  if (block.kind === 'special') {
    return `<div class="narrative-special-block">${renderSafeMarkdown(block.content)}</div>`;
  }

  const content = block.segments.map((segment) => {
    const html = renderSafeMarkdown(segment.text);
    return segment.kind === 'dialogue'
      ? `<span class="narrative-dialogue">${html}</span>`
      : html;
  }).join('');

  if (block.kind === 'dialogue') {
    const resolvedSpeaker = block.speaker || String(fallbackSpeaker || '').trim();
    const toneClass = resolvedSpeaker
      ? ` narrative-block--named narrative-block--tone-${resolveNarrativeSpeakerTone(resolvedSpeaker)}`
      : '';
    const portraitUrl = resolveSpeakerPortraitUrl(portraitBySpeaker, resolvedSpeaker);
    const avatar = portraitUrl
      ? `<img class="narrative-speaker-avatar" src="${escapeHtml(portraitUrl)}" alt="" loading="lazy" decoding="async" aria-hidden="true">`
      : '';
    const speaker = resolvedSpeaker
      ? `<cite class="narrative-speaker">${avatar}<span>${escapeHtml(resolvedSpeaker)}</span></cite>`
      : '';
    return `<blockquote class="narrative-block narrative-block--dialogue${toneClass}">${speaker}<span class="narrative-dialogue-copy">${content}</span></blockquote>`;
  }

  const unindentedClass = block.unindented ? ' narrative-block--unindented' : '';
  return `<p class="narrative-block narrative-block--${block.kind}${unindentedClass}">${content}</p>`;
}

function stripOuterBold(text) {
  const trimmed = String(text || '').trim();
  const match = trimmed.match(/^\*\*([^*\n]+)\*\*$/u);
  return match ? match[1].trim() : trimmed;
}

function stripOuterBoldLines(text) {
  return String(text || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map(stripOuterBold);
}

function isBracketSceneStamp(label) {
  const text = String(label || '').trim();
  if (!text) return false;
  if (/[｜|]/u.test(text)) return true;
  if ((text.match(/·/gu) || []).length >= 2) return true;
  return /(?:故事时间|所在地点|当前时间|当前地点|元会历|时间[：:]|地点[：:])/u.test(text);
}

function isSceneMetadataBlock(rawBlock) {
  const text = String(rawBlock || '').trim();
  if (!text) return false;
  if (QUOTED_SPEECH_PATTERN.test(text)) return false;
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  if (!lines.length || lines.length > 4) return false;
  return lines.every((line) => (
    line.length <= 96
    && (
      /^\*\*[^*\n]+\*\*$/u.test(line)
      || /^(?:故事时间|所在地点|时间|地点|时辰|位置|区域|境界|天气)[：:]/u.test(line)
      || (/[·｜|]/u.test(line) && !/[。！？!?]$/u.test(line))
    )
  ));
}

function isMultiLineStructuredBlock(prose) {
  const lines = String(prose || '').split('\n').map((line) => line.trim()).filter(Boolean);
  if (lines.length < 2) return false;
  return lines.every((line) => (
    line.length <= 120
    && (
      /^\*\*[^*\n]+\*\*/u.test(line)
      || /^(?:[-*•>]|#{1,4}\s|【)/u.test(line)
      || /^[\p{L}\p{N}_·]{1,12}[：:]/u.test(line)
    )
  ));
}

function resolveSpeakerPortraitUrl(portraitBySpeaker, speaker) {
  if (!speaker || !portraitBySpeaker || typeof portraitBySpeaker !== 'object') return '';
  const direct = String(portraitBySpeaker[speaker] || '').trim();
  if (CHARACTER_PORTRAIT_URL_PATTERN.test(direct)) return direct;
  const normalized = String(speaker).replace(/[\s·・]/gu, '').toLowerCase();
  const match = Object.entries(portraitBySpeaker).find(([name, url]) => (
    String(name).replace(/[\s·・]/gu, '').toLowerCase() === normalized
    && CHARACTER_PORTRAIT_URL_PATTERN.test(String(url || '').trim())
  ));
  return String(match?.[1] || '').trim();
}

export function resolveNarrativeSpeakerTone(value) {
  let hash = 0;
  for (const character of String(value || '').trim()) {
    hash = ((hash * 31) + Number(character.codePointAt(0) || 0)) >>> 0;
  }
  return hash % 5;
}

function escapeHtml(value) {
  return String(value || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
