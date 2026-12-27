// 只接受玩家亲自确认的单笔到账。询价、转述、未来计划和他人收款均不适用。
export function declaredPlayerReceipt(userMessage, playerName) {
  const user = String(userMessage?.content ?? userMessage ?? '');
  const hit = user.match(/(?:^|[，,。；;\n])([\p{Script=Han}]{2,6})(?:将|把)([零一二两三四五六七八九十百\d]+(?:枚|两|块)?(?:铜钱|银两|灵石|金币|银币))(?:工钱|报酬|酬劳)?(?:付给|交给|给了)([\p{Script=Han}]{2,6})[，,。；;]\s*我已(?:经)?(?:收妥|收到|收下|收好|收讫)([^，,。！？?；;\n]*)([，,。；;\n]|$)/u);
  if (!hit || hit[3] !== playerName || /若|假如|如果|打算|准备|计划|即将|要是|声称|以为|明天|没有|并未|还没|并非|并不|未曾|不会/u.test(hit[1])) return null;
  const number = /[零一二两三四五六七八九十百\d]+/u;
  const confirmed = hit[4].match(number)?.[0];
  if (/[吗么呢]$|没有$/u.test(hit[4]) || (confirmed && confirmed !== hit[2].match(number)?.[0])) return null;
  return { payer: hit[1], amount: hit[2], recipient: hit[3] };
}

// Shared by prompt assembly and the deterministic clock. Asking about an old
// duration or handoff is not an instruction to spend that duration again.
export function classifyGroundingRequest(userMessage = '') {
  const user = String(userMessage?.content ?? userMessage ?? '');
  const history = /经手|拿过|接到.{0,8}几次|经过.{0,8}手|交接历史|回顾|先前.{0,8}(?:碰|拿)|之前.{0,8}(?:碰|拿)/u.test(user);
  const verify = history || /确认|核对|清点|在哪里|在哪儿|是否|是不是|共有几|还在.{0,12}[吗？?]|保存得如何|丹色|包装是否/u.test(user);
  const clauses = user.split(/[，,。！？?；;\n]/u).filter(clause =>
    !/不要|没有|并未|尚未|不再|不是|不移动|不重复|曾经|刚才|先前|之前|是否|是不是|有没有/u.test(clause));
  const action = clauses.some(clause => /(?:^|：)(?:我|主角|[\p{Script=Han}]{2,5})把|(?:请|麻烦).{0,40}(?:交给|递给|放回|放到|放进|取出|出发|送药)|(?:我|主角)(?:取回|拿回|出发|离开)|(?:我|再|然后|后|接着)(?:等(?:待|候)?|休息|出发|前往|离开)|^(?:等待|等候|休息|出发|前往)/u.test(clause));
  const advance = /(?:请|然后|接着|同时).{0,8}(?:继续推进|推进剧情|继续故事)|让剧情继续/u.test(user);
  return { verify, history, pausePlot: verify && !advance && !action };
}
