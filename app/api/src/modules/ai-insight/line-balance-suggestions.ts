export interface LineBalanceAction {
  seq: number;
  type: string;
  desc: string;
  va_class: string;
  std_time: number;
  segment_id?: string | null;
  segment_no?: number | null;
  segment_name?: string | null;
  segment_seq?: number | null;
}

export interface LineBalanceStation {
  station_id: string;
  station_code: string;
  name: string;
  version: number;
  seq_no: number;
  ct_s: number;
  tt_s: number;
  va_pct: number;
  element_count: number;
  actions: LineBalanceAction[];
}

export interface ResolvedLineBalanceReference {
  station_id: string;
  station_code: string;
  station_name: string;
  version: number;
  elements: LineBalanceAction[];
}

export interface TaskLineBalanceSuggestion {
  title: string;
  method: 'E' | 'C' | 'R' | 'S' | 'BALANCE';
  problem: string;
  measure: string;
  expected_effect: string;
  risk: string;
  verification: string;
  references: ResolvedLineBalanceReference[];
}

export function buildTaskLineBalancePrompt(input: {
  task_id: string;
  balance_rate: number;
  expected_station_count: number;
  stations: LineBalanceStation[];
  missing_station_ids: string[];
}): string {
  return [
    `任务 ID：${input.task_id}`,
    `任务线平衡率（系统计算）：${input.balance_rate}%`,
    `活动任务工位数：${input.expected_station_count}`,
    `以下 stations 是任务锁定版本中有动作分解数据的工位；缺失工位不应被假定有可转移动作。`,
    `actions 是每个工位按标准时间排序后优先展示的代表性长耗时要素；element_count 是该工位有效要素总数。`,
    `missing_station_ids：${JSON.stringify(input.missing_station_ids)}`,
    `stations：${JSON.stringify(input.stations)}`,
    '',
    '请基于任务内所有工位的负荷差异，给出最多 8 条跨工位线平衡优化建议。',
    '只建议有输入证据支持的 ECRS（E/C/R/S）或工位负荷再平衡（BALANCE）；可考虑合并工位，但必须指出工艺顺序、质量、人员技能或设备约束需现场验证。',
    '每条建议必须引用输入中存在的 station_id 和该工位的全局 seq；不得虚构工位、动作序号、数据、节省时间或百分比。',
    '保留 segment_name 与 segment_seq 的边界；不同作业段不能仅因描述相似而合并。',
    '不得将不同工位的同名动作假设为可互换；转移动作必须说明工艺顺序、人员技能、设备及质量验证。',
    '输出仅为 JSON 数组，每项字段：',
    '{"title":"简短标题","method":"E|C|R|S|BALANCE","problem":"负荷问题与数据证据","measure":"可执行的改善措施","expected_effect":"定性预期效果","risk":"风险或前提","verification":"现场验证方法","references":[{"station_id":"原样引用","seqs":[1]}]}',
    '如果没有证据充分且安全的建议，返回 []。不要输出节省量、节拍承诺、成本或其他数字。',
  ].join('\n');
}

export function parseTaskLineBalanceSuggestions(
  responseText: string,
  stations: LineBalanceStation[],
): { suggestions: TaskLineBalanceSuggestion[]; discarded_count: number } {
  const text = String(responseText ?? '').replace(/```(?:json)?/gi, '').trim();
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start < 0 || end <= start) throw new Error('AI 响应不是有效的 JSON 建议数组');

  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new Error('AI 响应中的建议 JSON 无法解析');
  }
  if (!Array.isArray(parsed)) throw new Error('AI 响应中的建议必须是数组');

  const stationById = new Map(stations.map((station) => [station.station_id, station]));
  const suggestions: TaskLineBalanceSuggestion[] = [];
  let discarded_count = Math.max(0, parsed.length - 8);

  for (const raw of parsed.slice(0, 8)) {
    if (!raw || typeof raw !== 'object') {
      discarded_count += 1;
      continue;
    }

    const item = raw as Record<string, unknown>;
    const method = typeof item.method === 'string' ? item.method.toUpperCase() : '';
    const title = boundedText(item.title, 120);
    const problem = boundedText(item.problem, 400);
    const measure = boundedText(item.measure, 500);
    const expected_effect = boundedText(item.expected_effect, 300);
    const risk = boundedText(item.risk, 300);
    const verification = boundedText(item.verification, 300);
    if (!['E', 'C', 'R', 'S', 'BALANCE'].includes(method)
      || !title || !problem || !measure || !expected_effect || !risk || !verification
      || !Array.isArray(item.references)) {
      discarded_count += 1;
      continue;
    }

    const references: ResolvedLineBalanceReference[] = [];
    let valid = true;
    for (const rawReference of item.references) {
      if (!rawReference || typeof rawReference !== 'object') {
        valid = false;
        break;
      }
      const reference = rawReference as Record<string, unknown>;
      const stationId = typeof reference.station_id === 'string' ? reference.station_id : '';
      const station = stationById.get(stationId);
      if (!station || !Array.isArray(reference.seqs) || reference.seqs.length === 0) {
        valid = false;
        break;
      }
      const seqs = [...new Set(reference.seqs.filter(
        (seq): seq is number => Number.isSafeInteger(seq) && seq > 0,
      ))];
      const elements = seqs.map((seq) => station.actions.find((action) => action.seq === seq));
      if (seqs.length !== reference.seqs.length || elements.some((element) => !element)) {
        valid = false;
        break;
      }
      references.push({
        station_id: station.station_id,
        station_code: station.station_code,
        station_name: station.name,
        version: station.version,
        elements: elements as LineBalanceAction[],
      });
    }
    if (!valid || references.length === 0) {
      discarded_count += 1;
      continue;
    }

    suggestions.push({
      title,
      method: method as TaskLineBalanceSuggestion['method'],
      problem,
      measure,
      expected_effect,
      risk,
      verification,
      references,
    });
  }

  return { suggestions, discarded_count };
}

function boundedText(value: unknown, maxLength: number): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}
