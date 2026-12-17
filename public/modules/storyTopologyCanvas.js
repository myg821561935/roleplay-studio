/**
 * 纯原生 SVG 可视化剧情与时空拓扑沙盘画布：
 * 1) 空间与人物关系星图（World & Cast Topology）
 * 2) 时间线分支拓扑树（Timeline Branch Tree）
 */
const SVG_NS = 'http://www.w3.org/2000/svg';

export function buildWorldCastTopologyLayout({ state = {}, graph = null } = {}) {
  const memory = state.session?.memory || {};
  const worldState = memory.worldState || {};
  const simActors = Array.isArray(memory.simulation?.actors) ? memory.simulation.actors : [];
  const protagonistName = String(worldState.protagonist?.name || state.config?.characterCard?.name || '主角').trim();
  const protagonistLoc = String(worldState.location?.current || worldState.location || '当前区域').trim() || '当前区域';

  const cx = 240;
  const cy = 165;
  const nodes = [];
  const edges = [];
  const nodeMap = new Map();

  const addNode = (node) => {
    if (nodeMap.has(node.id)) return nodeMap.get(node.id);
    nodeMap.set(node.id, node);
    nodes.push(node);
    return node;
  };

  addNode({
    id: `loc:${protagonistLoc}`,
    kind: 'location',
    label: protagonistLoc,
    detail: '当前所在场景',
    isCurrent: true,
    x: cx,
    y: cy
  });
  addNode({
    id: `actor:${protagonistName}`,
    kind: 'protagonist',
    label: protagonistName,
    detail: `主角 · 位于「${protagonistLoc}」`,
    isCurrent: true,
    x: cx,
    y: cy - 48
  });
  edges.push({ fromId: `actor:${protagonistName}`, toId: `loc:${protagonistLoc}`, label: '身处', dashed: false });

  const localActors = [];
  const remoteActors = [];
  const remoteLocations = new Set();

  for (const actor of simActors.filter((a) => a && a.enabled !== false && a.name && a.name !== protagonistName)) {
    const loc = String(actor.location || '未知区域').trim();
    if (loc === protagonistLoc) localActors.push(actor);
    else {
      remoteActors.push({ ...actor, resolvedLocation: loc });
      if (loc && loc !== '未知区域') remoteLocations.add(loc);
    }
  }

  // Fallback to graph character nodes when simulation actors are sparse
  for (const gNode of (graph?.nodes || [])) {
    if (gNode?.type === 'protagonist' || !gNode?.label || gNode.label === protagonistName) continue;
    const id = `actor:${gNode.label}`;
    if (!localActors.some((a) => a.name === gNode.label) && !remoteActors.some((a) => a.name === gNode.label)) {
      if (gNode.direct !== false) localActors.push({ name: gNode.label, role: gNode.role || '关系人物', direct: true });
      else remoteActors.push({ name: gNode.label, role: gNode.role || '传闻人物', resolvedLocation: '外围传闻' });
    }
  }

  localActors.slice(0, 8).forEach((actor, idx, arr) => {
    const angle = (Math.PI * 2 * idx) / Math.max(1, arr.length) - Math.PI / 2;
    const x = Math.round(cx + Math.cos(angle) * 92);
    const y = Math.round(cy + Math.sin(angle) * 76);
    const node = addNode({
      id: `actor:${actor.name}`,
      kind: 'character',
      label: actor.name,
      detail: `${actor.role || '角色'} · 在场（${protagonistLoc}）`,
      isCurrent: true,
      x,
      y
    });
    edges.push({ fromId: node.id, toId: `loc:${protagonistLoc}`, label: '同场', dashed: false });
  });

  const remoteLocList = [...remoteLocations].slice(0, 6);
  remoteLocList.forEach((locName, idx, arr) => {
    const angle = (Math.PI * 2 * idx) / Math.max(1, arr.length) + 0.35;
    addNode({
      id: `loc:${locName}`,
      kind: 'location',
      label: locName,
      detail: '邻近/离场地点',
      isCurrent: false,
      x: Math.round(cx + Math.cos(angle) * 182),
      y: Math.round(cy + Math.sin(angle) * 124)
    });
  });

  remoteActors.slice(0, 8).forEach((actor, idx, arr) => {
    const angle = (Math.PI * 2 * idx) / Math.max(1, arr.length) + 0.65;
    const x = Math.round(cx + Math.cos(angle) * 168);
    const y = Math.round(cy + Math.sin(angle) * 128);
    const node = addNode({
      id: `actor:${actor.name}`,
      kind: 'remote-character',
      label: actor.name,
      detail: `${actor.role || '离场角色'} · 位于「${actor.resolvedLocation}」`,
      isCurrent: false,
      x,
      y
    });
    if (nodeMap.has(`loc:${actor.resolvedLocation}`)) {
      edges.push({ fromId: node.id, toId: `loc:${actor.resolvedLocation}`, label: '驻留', dashed: true });
    }
    const nextSched = Array.isArray(actor.schedule) ? actor.schedule[0] : null;
    if (nextSched?.location && nodeMap.has(`loc:${nextSched.location}`)) {
      edges.push({ fromId: node.id, toId: `loc:${nextSched.location}`, label: '日程前往', dashed: true });
    }
  });

  for (const edge of (graph?.edges || []).slice(0, 12)) {
    const srcId = `actor:${edge.sourceLabel || edge.sourceName || edge.source || ''}`;
    const dstId = `actor:${edge.targetLabel || edge.targetName || edge.target || ''}`;
    if (nodeMap.has(srcId) && nodeMap.has(dstId) && srcId !== dstId) {
      edges.push({ fromId: srcId, toId: dstId, label: edge.label || edge.type || '关联', dashed: edge.direct === false });
    }
  }

  return { width: 480, height: 330, nodes, edges };
}

export function buildTimelineTreeLayout({ branches = [], activeBranchId = 'root' } = {}) {
  const list = Array.isArray(branches) ? branches : [];
  if (!list.length) return { width: 320, height: 90, nodes: [], edges: [] };

  const byId = new Map(list.map((b) => [b.id, b]));
  const childrenMap = new Map();
  const roots = [];
  for (const b of list) {
    if (b.parentBranchId && byId.has(b.parentBranchId) && b.parentBranchId !== b.id) {
      if (!childrenMap.has(b.parentBranchId)) childrenMap.set(b.parentBranchId, []);
      childrenMap.get(b.parentBranchId).push(b);
    } else {
      roots.push(b);
    }
  }

  let nextLane = 0;
  let maxDepth = 0;
  const positioned = new Map();

  const visit = (branch, depth, seen = new Set()) => {
    if (seen.has(branch.id)) return 0;
    seen.add(branch.id);
    maxDepth = Math.max(maxDepth, depth);
    const kids = childrenMap.get(branch.id) || [];
    let laneY;
    if (!kids.length) {
      laneY = nextLane;
      nextLane += 1;
    } else {
      const childLanes = kids.map((k) => visit(k, depth + 1, seen));
      laneY = (childLanes[0] + childLanes[childLanes.length - 1]) / 2;
    }
    positioned.set(branch.id, {
      id: branch.id,
      label: branch.label || branch.id,
      messageCount: Number(branch.messageCount || 0),
      isActive: branch.isActive === true || branch.id === activeBranchId,
      parentBranchId: branch.parentBranchId || '',
      depth,
      x: 72 + depth * 148,
      y: 34 + laneY * 54
    });
    return laneY;
  };

  roots.forEach((root) => visit(root, 0));
  const nodes = [...positioned.values()];
  const edges = nodes
    .filter((node) => node.parentBranchId && positioned.has(node.parentBranchId))
    .map((node) => {
      const parent = positioned.get(node.parentBranchId);
      return { fromId: parent.id, toId: node.id, x1: parent.x, y1: parent.y, x2: node.x, y2: node.y };
    });

  return {
    width: Math.max(340, 152 + maxDepth * 148),
    height: Math.max(82, 28 + Math.max(1, nextLane) * 54),
    nodes,
    edges
  };
}

export function createWorldCastTopologySection({ container, state, graph, documentObject = globalThis.document } = {}) {
  if (!container || typeof documentObject?.createElement !== 'function') return null;
  const layout = buildWorldCastTopologyLayout({ state, graph });
  if (!layout.nodes.length) return null;

  const wrapper = documentObject.createElement('section');
  wrapper.className = 'topology-sandbox-card';
  const head = documentObject.createElement('div');
  head.className = 'topology-sandbox-header';
  head.innerHTML = '<span>时空与人物星图</span><small>点击节点查看所在地点与关系</small>';

  const detail = documentObject.createElement('div');
  detail.className = 'topology-node-detail';
  detail.textContent = `实线=当前同场 / 直连关系 · 虚线=离场驻留 / 移动日程`;

  wrapper.append(head, renderInteractiveSvg(layout, {
    documentObject,
    onNodeClick: (node) => { detail.textContent = `${node.label}：${node.detail}`; }
  }), detail);
  container.append(wrapper);
  return wrapper;
}

export function renderTimelineTopologyCanvas({ container, branches = [], activeBranchId = 'root', onSelectBranch = () => {}, documentObject = globalThis.document } = {}) {
  if (!container || typeof documentObject?.createElement !== 'function') return null;
  const layout = buildTimelineTreeLayout({ branches, activeBranchId });
  container.innerHTML = '';
  if (!layout.nodes.length) {
    container.hidden = true;
    return null;
  }
  container.hidden = false;

  const header = documentObject.createElement('div');
  header.className = 'timeline-topology-header';
  const title = documentObject.createElement('span');
  title.textContent = '剧情分支拓扑';
  const hint = documentObject.createElement('small');
  hint.textContent = layout.nodes.length <= 1
    ? '主线单轨 · 从消息栏点击「分支」可分叉剧情'
    : '点击节点可切换活跃分支';
  header.append(title, hint);

  const svg = renderInteractiveSvg(layout, {
    documentObject,
    isTree: true,
    onNodeClick: (node) => { if (!node.isActive) void onSelectBranch(node.id); }
  });
  container.append(header, svg);
  return svg;
}

function renderInteractiveSvg(layout, { documentObject, isTree = false, onNodeClick = () => {} }) {
  if (typeof documentObject.createElementNS !== 'function') {
    const fallback = documentObject.createElement('div');
    fallback.className = 'topology-svg-fallback';
    fallback.dataset.nodeCount = String(layout.nodes.length);
    return fallback;
  }
  const svg = documentObject.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', isTree ? 'topology-svg timeline-tree-svg' : 'topology-svg world-topology-svg');
  svg.setAttribute('width', String(layout.width));
  svg.setAttribute('height', String(layout.height));
  svg.setAttribute('viewBox', `0 0 ${layout.width} ${layout.height}`);

  const byId = new Map(layout.nodes.map((n) => [n.id, n]));
  for (const edge of layout.edges) {
    const a = edge.x1 !== undefined ? { x: edge.x1, y: edge.y1 } : byId.get(edge.fromId);
    const b = edge.x2 !== undefined ? { x: edge.x2, y: edge.y2 } : byId.get(edge.toId);
    if (!a || !b) continue;
    const pathEl = documentObject.createElementNS(SVG_NS, 'path');
    const d = isTree
      ? `M ${a.x} ${a.y} C ${(a.x + b.x) / 2} ${a.y}, ${(a.x + b.x) / 2} ${b.y}, ${b.x} ${b.y}`
      : `M ${a.x} ${a.y} L ${b.x} ${b.y}`;
    pathEl.setAttribute('d', d);
    pathEl.setAttribute('class', `topology-edge${edge.dashed ? ' is-dashed' : ''}`);
    svg.appendChild(pathEl);
  }

  for (const node of layout.nodes) {
    const g = documentObject.createElementNS(SVG_NS, 'g');
    g.setAttribute('class', `topology-node kind-${node.kind || 'branch'}${node.isCurrent || node.isActive ? ' is-active' : ''}`);
    g.setAttribute('transform', `translate(${node.x}, ${node.y})`);
    g.style.cursor = 'pointer';

    const circle = documentObject.createElementNS(SVG_NS, 'circle');
    circle.setAttribute('r', node.kind === 'location' || node.isActive ? '12' : '9');
    g.appendChild(circle);

    const text = documentObject.createElementNS(SVG_NS, 'text');
    text.setAttribute('y', '22');
    text.setAttribute('text-anchor', 'middle');
    text.textContent = isTree ? `${node.label} (${node.messageCount})` : node.label;
    g.appendChild(text);

    g.addEventListener('click', () => onNodeClick(node));
    svg.appendChild(g);
  }
  return svg;
}
