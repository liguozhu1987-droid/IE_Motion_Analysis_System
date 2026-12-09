import { useEffect, useMemo, useState } from 'react';
import { api, ApiError, type TaskDetail } from '../api';

interface Props {
  open: boolean;
  taskId: string;
  lineId?: string;
  onClose: () => void;
  onDone: (message: string) => void;
  /** va=公司增值/非增值分析表；lca=动作分析表；bol=公司 BOL 汇总表；standard=单一标准循环 */
  variant?: 'va' | 'lca' | 'bol' | 'standard';
}

export default function VaAnalysisExportDialog({ open, taskId, lineId, onClose, onDone, variant = 'va' }: Props) {
  const isLca = variant === 'lca';
  const isBol = variant === 'bol';
  const isStandard = variant === 'standard';
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (!taskId) {
      setError('请从当前分解任务的工位页面发起导出。');
      return;
    }
    let active = true;
    setLoading(true);
    setError(null);
    api.taskDetail(taskId).then((result) => {
      if (!active) return;
      setDetail(result);
      const includeWithdrawn = ['closed', 'archived'].includes(result.status);
      const links = result.stations.filter((link) =>
        link.membership_status !== 'withdrawn' || includeWithdrawn);
      setSelected(new Set(links.map((link) => link.station_id)));
    }).catch((err) => {
      if (active) setError(err instanceof ApiError ? err.message : (err as Error).message);
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [open, taskId]);

  const stations = useMemo(() => {
    if (!detail) return [];
    const includeWithdrawn = ['closed', 'archived'].includes(detail.status);
    return detail.stations
      .filter((link) => link.membership_status !== 'withdrawn' || includeWithdrawn)
      .sort((a, b) => a.seq_no - b.seq_no);
  }, [detail]);

  if (!open) return null;

  const toggle = (stationId: string) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(stationId)) next.delete(stationId);
      else next.add(stationId);
      return next;
    });
  };

  const exportWorkbook = async () => {
    if (!taskId || selected.size === 0 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const stationIds = selected.size === stations.length
        ? undefined
        : stations.filter((station) => selected.has(station.station_id)).map((station) => station.station_id);
      const stats = isStandard
        ? await api.exportStandardCycleXlsx({ line_id: lineId ?? '', task_id: taskId, stations: stationIds })
        : isLca
          ? await api.exportLcaAnalysisXlsx({ task_id: taskId, stations: stationIds })
          : isBol
            ? await api.exportBolCurrentXlsx({ task_id: taskId, stations: stationIds })
            : await api.exportVaAnalysisXlsx({ task_id: taskId, stations: stationIds });
      let summary = isStandard
        ? `标准循环已导出：${selected.size} 个工位`
        : isLca
          ? `动作分析表(LCA)已导出：${selected.size} 个工位、${selected.size} 个工作表`
          : isBol
            ? `BOL汇总表已导出：${selected.size} 个工位`
            : `VA/NVA分析导出已完成：${selected.size} 个工位、2 个工作表`;
      if (stats) {
        try {
          const parsed = JSON.parse(stats) as {
            actions?: number; elements?: number; unlinkedMeasures?: number; projectInfoFound?: boolean;
          };
          summary += isStandard
            ? `、${Number(parsed.elements ?? 0)} 个基准动作`
            : `、${Number(parsed.actions ?? 0)} 个动作要素`;
          if (isBol && parsed.projectInfoFound === false) {
            summary += '；CMC 未匹配项目资料，Overview 项目信息留空';
          }
          if (!isStandard && Number(parsed.unlinkedMeasures ?? 0) > 0) {
            summary += `；另有 ${Number(parsed.unlinkedMeasures)} 条已采纳措施因未绑定当前任务未写入模板，请核对任务归属`;
          }
        } catch {
          summary += '。';
        }
      }
      onDone(summary);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-mask" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="modal vae-modal" role="dialog" aria-modal="true" aria-labelledby="vae-title"
        onClick={(event) => event.stopPropagation()}>
        <h3 id="vae-title">
          {isStandard ? '导出单一标准循环'
            : isLca ? '导出动作分析表（每个工位一个工作表）'
              : isBol ? '导出 BOL 汇总表'
                : '导出 VA/NVA 分析表（2个工作表）'}
        </h3>
        <p className="muted">
          {isStandard ? (
            <>
              默认导出当前任务全部工位；取消勾选可指定工位。每个工位输出一张「标准作业循环」工作表：
              多循环已聚合为单一代表循环，仅含基准动作与周期作业（作业内容取代表循环、时长取有效样本平均），
              不含其它循环变体与异常要素；标准工时含评比系数与宽放率。
            </>
          ) : isLca ? (
            <>
              默认导出当前任务全部工位；取消勾选可指定工位。每个选中工位生成一张动作分析表工作表，
              左侧为任务锁定版本中的手工动作分解，中间填已采纳 AI 建议措施及已确认浪费问题措施的
              ECRSA 手法与措施，右侧按措施自动回写改善后动作与预计节省时间（E 类取消动作右侧留空，
              其余动作保留原描述并从右侧时间扣除分摊的预计节省）。未匹配动作的已采纳措施以简短说明行保留。
            </>
          ) : isBol ? (
            <>
              默认导出当前任务全部工位；取消勾选可指定工位。Assembly WCT 每工位仅输出一份作业循环，
              多循环标准工时按纳入统计的循环汇总；Work、Machine、Walk、Wait 均使用含评比系数和宽放率的标准工时。
              Assembly SOS 按 OP 与工位 Code 标记浅蓝色 O。Overview 项目信息从 CMC 回填；保留模板其他工作表及公式。
            </>
          ) : (
            <>
              默认导出当前任务全部工位；取消勾选可指定工位。仅导出任务锁定版本中的手工动作，
              Work/Walk/Wait 每行最多填一类操作者时间，Machine 单独列示，不推断时间重叠关系；
              Action 仅显示已采纳的 AI 建议措施及已确认转入改善的问题措施；待审/否决/已复核/待处理/已忽略记录及浪费识别过程不显示。
              未匹配动作的已采纳措施以简短说明行保留。
              工作簿仅保留公司模板原有的 VA N-VA Define 与 VA Template 两个工作表。
            </>
          )}
        </p>
        {error && <div className="error-banner">{error}</div>}
        {loading ? <div className="muted">正在读取任务工位…</div> : (
          <>
            <div className="vae-scope-head">
              <span>{detail?.task_no} · 已选 {selected.size}/{stations.length} 个工位</span>
              <div>
                <button type="button" className="btn sm" onClick={() => setSelected(new Set(stations.map((station) => station.station_id)))}>
                  全选
                </button>
                <button type="button" className="btn sm" onClick={() => setSelected(new Set())}>
                  清空
                </button>
              </div>
            </div>
            <div className="vae-station-list">
              {stations.map((station) => (
                <label key={station.station_id}>
                  <input
                    type="checkbox"
                    checked={selected.has(station.station_id)}
                    onChange={() => toggle(station.station_id)}
                  />
                  <span>{station.station_code_snapshot || station.station_id} · {station.station_name_snapshot || station.station_id}</span>
                </label>
              ))}
              {stations.length === 0 && <div className="muted">当前任务没有可导出的工位。</div>}
            </div>
          </>
        )}
        <div className="vae-modal-actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="btn primary" onClick={() => void exportWorkbook()}
            disabled={loading || busy || !taskId || selected.size === 0 || stations.length === 0}>
            {busy ? '正在生成…' : '导出 XLSX'}
          </button>
        </div>
      </div>
    </div>
  );
}
