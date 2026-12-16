/**
 * 模型原生思维链（Reasoning / Thinking）流式预览与历史折叠渲染。
 */
export function updateStreamingReasoningNode(preview, reasoningChunk, documentObject = globalThis.document) {
  const chunk = String(reasoningChunk || '');
  if (!chunk || !preview?.node || typeof documentObject?.createElement !== 'function') return null;

  if (!preview.reasoningNode) {
    const details = documentObject.createElement('details');
    details.className = 'message-reasoning-drawer is-streaming';
    details.open = true;

    const summary = documentObject.createElement('summary');
    summary.className = 'message-reasoning-summary';
    summary.textContent = '💭 深度思考中…';

    const body = documentObject.createElement('pre');
    body.className = 'message-reasoning-body';

    details.append(summary, body);
    if (preview.contentNode && typeof preview.node.insertBefore === 'function') {
      preview.node.insertBefore(details, preview.contentNode);
    } else {
      preview.node.append(details);
    }
    preview.reasoning = '';
    preview.reasoningNode = details;
    preview.reasoningBodyNode = body;
  }

  preview.reasoning += chunk;
  if (preview.reasoningBodyNode) {
    preview.reasoningBodyNode.textContent = preview.reasoning;
  }
  return preview.reasoningNode;
}

export function createMessageReasoningNode(message, documentObject = globalThis.document) {
  const reasoning = String(message?.reasoning || '').trim();
  if (!reasoning || typeof documentObject?.createElement !== 'function') return null;

  const details = documentObject.createElement('details');
  details.className = 'message-reasoning-drawer';

  const summary = documentObject.createElement('summary');
  summary.className = 'message-reasoning-summary';
  const tokens = Number(message?.usage?.reasoningTokens || 0);
  const badge = tokens > 0 ? ` · ${tokens} tokens` : ` · ${reasoning.length} 字`;
  summary.textContent = `💭 思考过程${badge}`;

  const body = documentObject.createElement('pre');
  body.className = 'message-reasoning-body';
  body.textContent = reasoning;

  details.append(summary, body);
  return details;
}
