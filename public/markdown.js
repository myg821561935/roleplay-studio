export function renderSafeMarkdown(value) {
  let text = String(value || '').replace(/\r\n?/g, '\n');
  text = escapeHtml(text);
  const preservedBlocks = [];
  text = parseImmersiveOptions(text, preservedBlocks);
  text = applyMarkdownLines(text);
  return restorePreservedBlocks(text, preservedBlocks);
}

function parseImmersiveOptions(text, preservedBlocks = []) {
  // Matches optional blockquote "&gt; ", then "[天机选项：...]" followed by bullet points
  const optionRegex = /(?:&gt;\s*)?(?:\[|【)天机选项[：:](.*?)(?:\]|】)\n([\s\S]*?)(?=\n\n|$)/g;
  return text.replace(optionRegex, (match, title, optionsBlock) => {
    const optionsHtml = optionsBlock.split('\n').map(line => {
      const trimmed = line.trim();
      const optionMatch = trimmed.match(/^(?:[-*·•]\s+|\d+[.)、]\s*|选项\s*\d+[：:]\s*)(.+)$/);
      if (optionMatch) {
        const optionText = optionMatch[1].trim();
        if (!optionText) return '';
        return `<button type="button" class="immersive-option-item" data-immersive-option-action="${encodeURIComponent(optionText)}">${optionText}</button>`;
      }
      return line;
    }).join('');

    const html = `<div class="immersive-options-card"><div class="immersive-options-stamp">天机</div><div class="immersive-options-title">天机选项：${title}</div><div class="immersive-options-list">${optionsHtml}</div></div>`;
    const token = `@@MD_PRESERVED_${preservedBlocks.length}@@`;
    preservedBlocks.push({ token, html });
    return token;
  });
}

function applyMarkdownLines(text) {
  const lines = String(text || '').split('\n');
  const tokens = lines.map((line) => {
    if (/^@@MD_PRESERVED_\d+@@$/u.test(line.trim())) {
      return { html: line.trim(), isBlock: true };
    }
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/u.test(line)) {
      return { html: '<hr class="md-hr">', isBlock: true };
    }
    const headingMatch = line.match(/^\s*(#{1,4})\s+(.+?)\s*$/u);
    if (headingMatch) {
      const level = headingMatch[1].length;
      return {
        html: `<div class="md-heading md-heading-${level}">${applyInlineMarkdown(headingMatch[2])}</div>`,
        isBlock: true
      };
    }
    const quoteMatch = line.match(/^\s*&gt;\s+(.+?)\s*$/u);
    if (quoteMatch) {
      return {
        html: `<div class="md-blockquote">${applyInlineMarkdown(quoteMatch[1])}</div>`,
        isBlock: true
      };
    }
    const listMatch = line.match(/^\s*(?:[-*•])\s+(.+?)\s*$/u);
    if (listMatch) {
      return {
        html: `<div class="md-list-item">${applyInlineMarkdown(listMatch[1])}</div>`,
        isBlock: true
      };
    }
    return { html: applyInlineMarkdown(line), isBlock: false };
  });

  let out = '';
  for (let i = 0; i < tokens.length; i += 1) {
    const curr = tokens[i];
    if (i > 0) {
      const prev = tokens[i - 1];
      if (!prev.isBlock && !curr.isBlock) {
        out += '<br>';
      }
    }
    out += curr.html;
  }
  return out;
}

function restorePreservedBlocks(text, preservedBlocks = []) {
  let result = text;
  for (const { token, html } of preservedBlocks) {
    result = result.replaceAll(token, html);
  }
  return result;
}

function applyInlineMarkdown(text) {
  return text
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
}

function escapeHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
