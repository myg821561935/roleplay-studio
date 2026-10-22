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
