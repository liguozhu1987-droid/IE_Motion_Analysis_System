export interface WorkbenchCsvElement {
  seq: number;
  start_ms: number;
  dur_s: number;
  hand: string;
  type: string;
  desc: string;
  va_class: string;
  va_reason?: string;
  outlier_flag: number;
  outlier_reason?: string;
  rating: number;
  allowance: number;
  rated?: 'batch' | 'hand';
  source?: 'manual' | 'ai_assisted';
  cycle_id?: string;
}

export interface WorkbenchCsvCycle {
  cycle_id: string;
  cycle_no: number;
  start_ms: number;
  end_ms: number;
  status: 'normal' | 'abnormal' | 'incomplete' | 'variant';
  include_in_stats: boolean;
  reason: string;
  cycle_template_id?: string;
  template_name?: string;
}

export interface WorkbenchCsvTemplate {
  cycle_template_id: string;
  template_name: string;
}

interface BuildWorkbenchCsvOptions {
  stationCode: string;
  version?: number;
  elements: WorkbenchCsvElement[];
  cycles: WorkbenchCsvCycle[];
  templates: WorkbenchCsvTemplate[];
  sampleOverrideReason: string;
  standardTime: (element: WorkbenchCsvElement) => number;
}

const csvCell = (value: string | number) => `"${String(value).replace(/"/g, '""')}"`;

const cycleStatusLabels: Record<WorkbenchCsvCycle['status'], string> = {
  normal: '正常',
  abnormal: '异常',
  incomplete: '未完成',
  variant: '变体',
};

function vaReasonOf(element: WorkbenchCsvElement): string {
  const reason = element.va_reason?.trim();
  if (reason) return reason;
  const savedMarker = /\[VA改判\|原:[^|]*\|新:[^|]*\|理由:([\s\S]*?)\|人:[^|]*\|\d{4}-\d{2}-\d{2}\]/.exec(element.desc);
  return savedMarker?.[1]?.trim() || '—';
}

export function buildWorkbenchDraftCsv({
  stationCode,
  version,
  elements,
  cycles,
  templates,
  sampleOverrideReason,
  standardTime,
}: BuildWorkbenchCsvOptions): string {
  const headers = [
    '工位编码', '版本', '序号', '起点ms', '止点ms', '时长s',
    '手别', '类型', '描述', 'VA类别', 'VA改判理由',
    '评比', '宽放', '评定状态', '标准工时',
    '异常标记', '异常原因', '要素来源',
    '循环号', '循环起点ms', '循环止点ms', '循环状态', '纳入统计', '循环原因',
    '模板ID', '模板名称', '样本覆盖理由',
  ];
  const cyclesById = new Map(cycles.map((cycle) => [cycle.cycle_id, cycle]));
  const templateNames = new Map(templates.map((template) => [template.cycle_template_id, template.template_name]));
  const orderedElements = [...elements].sort((a, b) => a.start_ms - b.start_ms || a.seq - b.seq);
  const rows: (string | number)[][] = [
    headers,
    ...orderedElements.map((element, index) => {
      const cycle = element.cycle_id ? cyclesById.get(element.cycle_id) : undefined;
      const templateId = cycle?.cycle_template_id;
      const templateName = cycle?.template_name?.trim()
        || (templateId ? templateNames.get(templateId) : undefined);
      const isOutlier = Number(element.outlier_flag) === 1;
      const ratingLabel = element.rated === 'batch'
        ? '批量评定'
        : element.rated === 'hand' ? '逐项评定' : '未评定';

      return [
        stationCode || '未关联工位',
        version ?? '未记录',
        index + 1,
        Math.round(element.start_ms),
        Math.round(element.start_ms + element.dur_s * 1000),
        element.dur_s,
        element.hand || '未记录',
        element.type || '未填写',
        element.desc.trim() || '未填写',
        element.va_class || '未判定',
        vaReasonOf(element),
        element.rating,
        element.allowance,
        ratingLabel,
        standardTime(element),
        isOutlier ? '是' : '否',
        isOutlier ? (element.outlier_reason?.trim() || '未填写') : '—',
        element.source === 'ai_assisted' ? 'AI辅助' : '人工',
        cycle ? cycle.cycle_no : '未分循环',
        cycle ? Math.round(cycle.start_ms) : '—',
        cycle ? Math.round(cycle.end_ms) : '—',
        cycle ? cycleStatusLabels[cycle.status] : '未标记',
        cycle ? (cycle.include_in_stats ? '是' : '否') : '未设置',
        cycle ? (cycle.reason.trim() || (cycle.status === 'normal' ? '—' : '未填写')) : '—',
        templateId || '未使用',
        templateId ? (templateName || '模板名称未找到') : '未使用',
        sampleOverrideReason.trim() || '未覆盖',
      ];
    }),
  ];

  return `\uFEFF${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}`;
}
