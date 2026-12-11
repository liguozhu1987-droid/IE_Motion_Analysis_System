interface Props {
  stationId: string;
  taskId?: string;
  source?: 'manual' | 'ai_assisted';
  active: 'workbench' | 'analysis' | 'compare' | 'ai-suggestions' | 'ai-segment' | 'ai-waste' | 'cases';
  currentPage?: Props['active'];
}

/** 工位工作区页签：分解 / AI分解 / 分析 / 对比 / AI建议 / 浪费识别（替代顶栏跳转，保持上下文） */
export default function StationTabs({ stationId, taskId, source, active, currentPage }: Props) {
  /** 按工作流分组：分解 → 分析/识别 → 建议/闭环 → 前后对比 */
  const groups: { key: Props['active']; label: string; perm: string; title: string }[][] = [
    [
      { key: 'workbench', label: '分解工作台', perm: 'element:read', title: '手工视频分解：记录动作要素并提交' },
      { key: 'ai-segment', label: 'AI 自动分解', perm: 'element:write', title: 'AI 切分候选，写入独立版本（A 线）' },
    ],
    [
      { key: 'analysis', label: '① 分析结果', perm: 'analysis:read', title: '第 1 步：CT / VA-RNVA-NVA / 规则浪费 / 双手图' },
      { key: 'ai-waste', label: '② 浪费识别', perm: 'suggestion:generate', title: '第 2 步：AI 识别浪费点与改善问题清单' },
    ],
    [
      { key: 'ai-suggestions', label: '③ AI 建议', perm: 'suggestion:generate', title: '第 3 步：LLM 生成待审改善建议' },
      { key: 'cases', label: '④ 改善闭环', perm: 'suggestion:generate', title: '第 4 步：5W1H / ECRS / 动作经济 → 审核 → 实施 → 实际节省' },
    ],
    [
      { key: 'compare', label: '⑤ 改善对比', perm: 'compare:read', title: '第 5 步：同一来源线内的改善前后对比与收益' },
    ],
  ];
  return (
    <div className="station-tabs no-print">
      {groups.map((group, gi) => (
        <span key={gi} className="station-tabs-group">
          {gi > 0 && <span className="station-tabs-sep" aria-hidden="true" />}
          {group.map((t) => (
            <a key={t.key} href={`#/${t.key}/${encodeURIComponent(stationId)}${taskId || (source && (t.key === 'ai-waste' || t.key === 'ai-suggestions'))
              ? `?${new URLSearchParams({
                ...(taskId ? { task_id: taskId } : {}),
                ...(source && (t.key === 'ai-waste' || t.key === 'ai-suggestions') ? { source } : {}),
              }).toString()}`
              : ''}`}
              className={active === t.key ? 'on' : ''}
              aria-current={currentPage === t.key ? 'page' : undefined}
              title={t.title}>
              {t.label}
            </a>
          ))}
        </span>
      ))}
    </div>
  );
}
