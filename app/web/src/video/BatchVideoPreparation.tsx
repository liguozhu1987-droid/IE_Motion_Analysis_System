import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type VideoIngestResult, type WorkSegmentRecord } from '../api';
import { videoDerivatives } from './derivatives';
import { uploadVideo } from './chunkedUpload';
import { uploadBatchVideosInOrder, type BatchVideoStatus } from './batch-video-preparation';

interface VideoTarget {
  stationId: string;
  stationLabel: string;
  segmentId: string | null;
  segmentLabel: string;
}

interface BatchVideoJob {
  id: string;
  file?: File;
  fileName: string;
  stationId: string;
  segmentKey: string;
  status: BatchVideoStatus | 'queued' | 'needs-file';
  uploadProgress: number;
  transcodeProgress: number | null;
  videoName?: string;
  error?: string;
}

interface PersistedBatchVideoJob extends Omit<BatchVideoJob, 'file'> {}

interface BatchVideoPreparationProps {
  taskId: string;
  onClose: () => void;
  onVideoSaved: (stationId: string, segmentId: string | null, name: string, label: string) => void;
}

const QUEUE_PREFIX = 'ie-wb-batch-video:';
const QUEUE_UPDATED_EVENT = 'ie:wb-batch-video-queue-updated';
const STATION_DEFAULT_SEGMENT = '__station_default__';
const activeUploadTasks = new Set<string>();

function queueKey(taskId: string): string {
  return `${QUEUE_PREFIX}${taskId}`;
}

function persistJobs(taskId: string, jobs: BatchVideoJob[]): void {
  const saved: PersistedBatchVideoJob[] = jobs.map(({ file: _file, ...job }) => job);
  localStorage.setItem(queueKey(taskId), JSON.stringify(saved));
  window.dispatchEvent(new CustomEvent(QUEUE_UPDATED_EVENT, { detail: { taskId } }));
}

function restoreJobs(taskId: string): BatchVideoJob[] {
  try {
    const raw = localStorage.getItem(queueKey(taskId));
    if (!raw) return [];
    const rows = JSON.parse(raw) as PersistedBatchVideoJob[];
    if (!Array.isArray(rows)) return [];
    return rows
      .filter((job) => job && typeof job.id === 'string' && typeof job.fileName === 'string')
      .map((job) => {
        if (!activeUploadTasks.has(taskId)
          && !job.videoName
          && (job.status === 'uploading' || job.status === 'queued')) {
          return {
            ...job,
            status: 'needs-file',
            error: '上传尚未完成；请重新选择该文件后再上传。',
          };
        }
        return job;
      });
  } catch {
    return [];
  }
}

function segmentKeyFor(segmentId: string | null): string {
  return segmentId ?? STATION_DEFAULT_SEGMENT;
}

function segmentIdFor(segmentKey: string): string | null {
  return segmentKey === STATION_DEFAULT_SEGMENT ? null : segmentKey;
}

function targetLabel(target: VideoTarget): string {
  return `${target.stationLabel} · ${target.segmentLabel}`;
}

function statusLabel(job: BatchVideoJob): string {
  if (job.status === 'queued') return '等待上传';
  if (job.status === 'uploading') return `上传中 ${job.uploadProgress}%`;
  if (job.status === 'transcoding') {
    return job.transcodeProgress == null ? '服务器排队/转码中' : `服务器转码 ${job.transcodeProgress}%`;
  }
  if (job.status === 'ready') return '视频已就绪';
  if (job.status === 'needs-file') return '需要重新选择文件';
  return '处理失败';
}

function ingestLabel(fileName: string, result: VideoIngestResult): string {
  if (result.streaming) return `${fileName}（等待 MP4 H.264 转码）`;
  if (result.remuxed) return `${fileName}（快速封装）`;
  if (result.transcoded) return `${fileName}（服务器已转码）`;
  return `${fileName}（可直接播放）`;
}

export function BatchVideoPreparation({ taskId, onClose, onVideoSaved }: BatchVideoPreparationProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const jobsRef = useRef<BatchVideoJob[]>([]);
  const [jobs, setJobs] = useState<BatchVideoJob[]>([]);
  const [targets, setTargets] = useState<VideoTarget[]>([]);
  const [loadingTargets, setLoadingTargets] = useState(true);
  const [targetError, setTargetError] = useState<string | null>(null);
  const [queueError, setQueueError] = useState<string | null>(null);
  const [queueNotice, setQueueNotice] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [mappingValidation, setMappingValidation] = useState(false);

  const replaceJobs = useCallback((next: BatchVideoJob[], persist = false) => {
    jobsRef.current = next;
    setJobs(next);
    if (persist) {
      try {
        persistJobs(taskId, next);
        setQueueError(null);
      } catch {
        setQueueError('浏览器无法保存队列状态；请保持此页面打开，直到文件上传完成。');
      }
    }
  }, [taskId]);

  const updateJob = useCallback((id: string, patch: Partial<BatchVideoJob>, persist = true) => {
    const next = jobsRef.current.map((job) => job.id === id ? { ...job, ...patch } : job);
    replaceJobs(next, persist);
  }, [replaceJobs]);

  const readExternalQueue = useCallback(() => {
    const restored = restoreJobs(taskId);
    replaceJobs(restored);
  }, [replaceJobs, taskId]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);

  useEffect(() => {
    readExternalQueue();
    const onQueueUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ taskId?: string }>).detail;
      if (detail?.taskId === taskId) readExternalQueue();
    };
    window.addEventListener(QUEUE_UPDATED_EVENT, onQueueUpdated);
    return () => window.removeEventListener(QUEUE_UPDATED_EVENT, onQueueUpdated);
  }, [readExternalQueue, taskId]);

  useEffect(() => {
    let active = true;
    setLoadingTargets(true);
    setTargetError(null);
    void (async () => {
      try {
        const detail = await api.taskDetail(taskId);
        const activeStations = detail.stations.filter((station) => station.membership_status === 'active');
        const stationTargets = await Promise.all(activeStations.map(async (station) => {
          const elementData = await api.elements(station.station_id, station.bol_version, taskId);
          const stationLabel = `${station.station_code_snapshot} · ${station.station_name_snapshot}`;
          const segments = elementData.segments ?? [];
          if (segments.length === 0) {
            return [{
              stationId: station.station_id,
              stationLabel,
              segmentId: null,
              segmentLabel: '工位默认（未定义作业段）',
            }];
          }
          return segments.map((segment: WorkSegmentRecord) => ({
            stationId: station.station_id,
            stationLabel,
            segmentId: segment.segment_id,
            segmentLabel: `${segment.segment_no}. ${segment.segment_name}`,
          }));
        }));
        if (active) setTargets(stationTargets.flat());
      } catch (error) {
        if (active) setTargetError((error as Error).message);
      } finally {
        if (active) setLoadingTargets(false);
      }
    })();
    return () => { active = false; };
  }, [taskId]);

  useEffect(() => {
    let active = true;
    let checking = false;
    const poll = async () => {
      if (checking) return;
      const pending = jobsRef.current.filter((job) => job.status === 'transcoding' && job.videoName);
      if (pending.length === 0) return;
      checking = true;
      try {
        await Promise.all(pending.map(async (job) => {
          try {
            const metas = await videoDerivatives.list(job.videoName!);
            const mp4 = metas.find((meta) => meta.kind === 'mp4');
            if (!mp4) return;
            if (mp4.status === 'ready') {
              const label = `${job.fileName}（MP4 H.264 已就绪）`;
              onVideoSaved(job.stationId, segmentIdFor(job.segmentKey), job.videoName!, label);
              updateJob(job.id, { status: 'ready', transcodeProgress: 100, error: undefined });
            } else if (mp4.status === 'evicted') {
              updateJob(job.id, {
                status: 'error',
                error: '服务器保留策略已清理转码文件；请重新排队转换或重新导入视频。',
              });
            } else if (mp4.status === 'error' && mp4.retry >= 2) {
              updateJob(job.id, {
                status: 'error',
                error: mp4.error_msg || '服务器转码失败，请使用 MP4（H.264）视频重新导入。',
              });
            } else {
              updateJob(job.id, {
                transcodeProgress: mp4.status === 'error' ? null : mp4.progress_pct,
              });
            }
          } catch (error) {
            if (active) setQueueNotice(`暂时无法读取转码状态，将自动重试：${(error as Error).message}`);
          }
        }));
        if (active) setQueueNotice(null);
      } finally {
        checking = false;
      }
    };
    void poll();
    const timer = window.setInterval(() => { void poll(); }, 4000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [onVideoSaved, updateJob]);

  const addFiles = (files: FileList | null) => {
    if (!files?.length) return;
    const added = Array.from(files).map((file) => ({
      id: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      file,
      fileName: file.name,
      stationId: '',
      segmentKey: '',
      status: 'queued' as const,
      uploadProgress: 0,
      transcodeProgress: null,
    }));
    replaceJobs([...jobsRef.current, ...added]);
  };

  const startUploads = async () => {
    const selected = jobsRef.current.filter((job) => job.file && job.status === 'queued');
    if (!selected.length) return;
    if (selected.some((job) => !targets.some((target) =>
      target.stationId === job.stationId && segmentKeyFor(target.segmentId) === job.segmentKey))) {
      setMappingValidation(true);
      setQueueError('请为每个待上传文件选择一个工位和作业段。');
      return;
    }
    setMappingValidation(false);
    setUploading(true);
    setQueueError(null);
    activeUploadTasks.add(taskId);
    replaceJobs(jobsRef.current.map((job) => selected.some((item) => item.id === job.id)
      ? { ...job, status: 'queued' }
      : job), true);
    try {
      await uploadBatchVideosInOrder<File, VideoIngestResult>(
        selected.map((job) => ({ id: job.id, file: job.file! })),
        {
          upload: (file, onProgress) => uploadVideo(file, { onProgress }),
          enqueueTranscode: (name) => videoDerivatives.transcode(name),
          onUploaded: async (item, result) => {
            const job = jobsRef.current.find((entry) => entry.id === item.id);
            if (!job) throw new Error('批量队列状态已丢失，请重新打开批量准备窗口。');
            const target = targets.find((entry) =>
              entry.stationId === job.stationId && segmentKeyFor(entry.segmentId) === job.segmentKey);
            if (!target) throw new Error('工位/作业段映射已失效，请重新选择目标。');
            onVideoSaved(target.stationId, target.segmentId, result.name, ingestLabel(job.fileName, result));
            updateJob(item.id, {
              videoName: result.name,
              status: result.streaming ? 'transcoding' : 'ready',
              uploadProgress: 100,
              transcodeProgress: result.streaming ? 0 : null,
              error: undefined,
            });
          },
          onStatus: (id, status, detail) => {
            const current = jobsRef.current.find((job) => job.id === id);
            const patch: Partial<BatchVideoJob> = { status };
            if (detail?.progress !== undefined) patch.uploadProgress = detail.progress;
            if (detail?.name) patch.videoName = detail.name;
            if (detail?.error) patch.error = detail.error;
            if (status === 'ready') patch.transcodeProgress = 100;
            const statusChanged = current?.status !== status;
            const progressCheckpoint = detail?.progress !== undefined
              && (detail.progress === 100
                || Math.floor(detail.progress / 5) > Math.floor((current?.uploadProgress ?? 0) / 5));
            updateJob(id, patch, statusChanged || progressCheckpoint || detail?.error !== undefined);
          },
        },
      );
      setQueueNotice('顺序上传已完成；后台转码会继续排队运行，可切换工位后再回来查看。');
    } catch (error) {
      setQueueError(`批量上传中断：${(error as Error).message}`);
    } finally {
      activeUploadTasks.delete(taskId);
      setUploading(false);
    }
  };

  const targetsFor = (stationId: string) => targets.filter((target) => target.stationId === stationId);

  return (
    <dialog
      ref={dialogRef}
      className="modal batch-video-dialog"
      aria-labelledby="batch-video-title"
      onClose={onClose}
    >
      <header className="batch-video-head">
        <div>
          <h2 id="batch-video-title">多工位视频准备</h2>
          <p>逐个上传，每个视频先明确分配工位/作业段；需要兼容转换的文件进入服务器后台队列。</p>
        </div>
        <form method="dialog">
          <button type="submit" className="wb-top-btn" value="close" aria-label="关闭批量视频准备">关闭</button>
        </form>
      </header>

      <div className="batch-video-guidance">
        已是 MP4（H.264）的视频会直接使用或快速封装；只有需要兼容转换的视频才会排入 MP4（H.264）转码队列。
        仅根据视频轨判断兼容性，不会因音轨单独触发转码；后台转换不保留音轨。上传完成并入队后，可切换工位，服务器会继续处理。
      </div>

      <label className="batch-video-file-picker">
        <span>选择多个视频文件</span>
        <input
          type="file"
          multiple
          accept="video/*"
          aria-label="选择多个视频文件"
          disabled={uploading}
          onChange={(event) => {
            addFiles(event.currentTarget.files);
            event.currentTarget.value = '';
          }}
        />
      </label>

      {loadingTargets && <p role="status">正在加载任务工位和作业段…</p>}
      {targetError && <p className="batch-video-error" role="alert">目标列表加载失败：{targetError}</p>}
      {!loadingTargets && targets.length === 0 && !targetError && (
        <p className="batch-video-error" role="alert">此任务没有可用工位，暂时无法批量导入。</p>
      )}

      {jobs.length > 0 && (
        <ol className="batch-video-list" aria-label="批量视频队列">
          {jobs.map((job) => {
            const stationTargets = targetsFor(job.stationId);
            const currentTarget = stationTargets.find((target) => segmentKeyFor(target.segmentId) === job.segmentKey);
            const hasFile = Boolean(job.file);
            const mappingInvalid = mappingValidation && hasFile && job.status === 'queued' && !currentTarget;
            const mappingErrorId = `batch-video-mapping-error-${job.id}`;
            return (
              <li className="batch-video-row" key={job.id}>
                <div className="batch-video-file-name" title={job.fileName}>{job.fileName}</div>
                <label>
                  工位
                  <select
                    value={job.stationId}
                    disabled={!hasFile || job.status !== 'queued' || uploading}
                    aria-invalid={mappingInvalid || undefined}
                    aria-describedby={mappingInvalid ? mappingErrorId : undefined}
                    onChange={(event) => {
                      setQueueError(null);
                      updateJob(job.id, { stationId: event.currentTarget.value, segmentKey: '' }, false);
                    }}
                  >
                    <option value="">选择工位</option>
                    {Array.from(new Map(targets.map((target) => [target.stationId, target.stationLabel])).entries())
                      .map(([id, label]) => <option value={id} key={id}>{label}</option>)}
                  </select>
                </label>
                <label>
                  作业段
                  <select
                    value={job.segmentKey}
                    disabled={!hasFile || job.status !== 'queued' || !job.stationId || uploading}
                    aria-invalid={mappingInvalid || undefined}
                    aria-describedby={mappingInvalid ? mappingErrorId : undefined}
                    onChange={(event) => {
                      setQueueError(null);
                      updateJob(job.id, { segmentKey: event.currentTarget.value }, false);
                    }}
                  >
                    <option value="">选择作业段</option>
                    {stationTargets.map((target) => (
                      <option key={segmentKeyFor(target.segmentId)} value={segmentKeyFor(target.segmentId)}>
                        {target.segmentLabel}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="batch-video-progress">
                  <span>{statusLabel(job)}</span>
                  {job.status === 'uploading' && (
                    <progress max={100} value={job.uploadProgress} aria-label={`${job.fileName} 上传进度`} />
                  )}
                  {job.status === 'transcoding' && (
                    <progress
                      max={100}
                      value={job.transcodeProgress ?? undefined}
                      aria-label={`${job.fileName} 服务器转码进度`}
                    />
                  )}
                  {currentTarget && <small>{targetLabel(currentTarget)}</small>}
                  {mappingInvalid && (
                    <small id={mappingErrorId} className="batch-video-error" role="alert">
                      请为此视频选择工位和作业段。
                    </small>
                  )}
                  {job.error && <small className="batch-video-error" role="alert">{job.error}</small>}
                </div>
                {!uploading && job.status !== 'uploading' && job.status !== 'transcoding' && (
                  <button
                    type="button"
                    className="batch-video-remove"
                    aria-label={`移除 ${job.fileName} 队列记录`}
                    onClick={() => replaceJobs(jobsRef.current.filter((item) => item.id !== job.id), true)}
                  >
                    移除
                  </button>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {queueError && <p className="batch-video-error" role="alert">{queueError}</p>}
      {queueNotice && <p className="batch-video-status" role="status">{queueNotice}</p>}

      <footer className="batch-video-actions">
        <span>{jobs.filter((job) => job.status === 'ready').length}/{jobs.length} 个视频已就绪</span>
        <button
          type="button"
          className="wb-top-btn"
          disabled={uploading || !jobs.some((job) => job.file && job.status === 'queued') || loadingTargets || targets.length === 0}
          onClick={() => void startUploads()}
        >
          {uploading ? '按序上传中…' : '开始顺序上传'}
        </button>
      </footer>
    </dialog>
  );
}
