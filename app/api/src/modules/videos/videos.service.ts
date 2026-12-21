import { Injectable, Logger, BadRequestException, ForbiddenException, PayloadTooLargeException, ServiceUnavailableException } from '@nestjs/common';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { DataSource } from 'typeorm';
import { VideoAsset } from '../../entities/video-asset.entity';
import { AuthUser } from '../../auth/auth-user.interface';
import { StationsService } from '../stations/stations.service';
import { DerivativeService } from './derivative.service';
import { loadCapacityConfig } from './derivative-capacity';
import { assertDiskReserve, assertSourceCapacity, readAvailableBytes, readSourceVideoFiles } from './video-storage-capacity';
import { resolveEncoder, encoderOrderFrom, invalidateEncoderCache, EncoderKind } from './derivative-ffmpeg';
import { formatFfmpegExit, probeFfmpeg } from './ffmpeg-health';

/** 上传/转码结果 */
export interface VideoHandle {
  /** 前端 <video> 可用的播放地址（同源 API 路径） */
  url: string;
  /** 存储文件名（uuid.mp4） */
  name: string;
  /** 源文件探测信息 */
  probe: VideoProbe;
  /** 是否重新编码了视频流（false=直通或仅重封装） */
  transcoded: boolean;
  /** 是否仅重封装了兼容的视频流，没有重新编码视频 */
  remuxed?: boolean;
  /** 上传完成后将由后台任务生成可边编码边播放的 HLS 流 */
  streaming?: boolean;
}

export interface VideoProbe {
  /** ffmpeg 报告的容器名（mov,mp4,m4a,3gp,3g2,mj2 / avi / matroska,webm / flv …） */
  container: string;
  videoCodec: string;
  audioCodec: string | null;
  /** 仅识别浏览器安全直通/快速封装所需的 H.264 8-bit 4:2:0 */
  pixelFormat: string | null;
  width: number;
  height: number;
  durationS: number | null;
}

/** 单文件大小上限（IE 现场视频一般 30s~10min；2GB 足够且防磁盘打爆） */
const MAX_UPLOAD_BYTES = Number(process.env.VIDEO_MAX_MB ?? 2048) * 1024 * 1024;
/** 时长上限：超过 3 小时的"工位视频"没有分解意义，且转码会长时间占 CPU */
const MAX_DURATION_S = Number(process.env.VIDEO_MAX_MIN ?? 180) * 60;
/** 转码输出宽度封顶：IE 分解看动作，720p 足够，且转码耗时/体积减半 */
const MAX_OUT_WIDTH = Number(process.env.VIDEO_MAX_WIDTH ?? 1280);

@Injectable()
export class VideosService {
  private readonly log = new Logger('VideosService');
  private readonly dir = path.resolve(process.cwd(), 'storage', 'videos');
  private ffmpegPath: string | null | undefined;
  /** 转码串行队列：libx264 是多线程CPU密集活，并发只会互相抢核还容易OOM */
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly ds: DataSource,
    private readonly stations: StationsService,
    private readonly derivatives: DerivativeService,
  ) {
    fs.mkdirSync(this.dir, { recursive: true });
  }

  /**
   * ffmpeg 可执行文件解析（v3.28）：
   *  ① 环境变量 FFMPEG_BIN（部署显式指定，最高优先）
   *  ② 项目内置 bin/ffmpeg.exe（随项目分发的静态构建）
   *  ③ ffmpeg-static npm 包（其 postinstall 需要直连 GitHub，内网可能失败——装了就有）
   *  ④ 系统 PATH 上的 ffmpeg
   * 全部落空返回 null：上传接口会明确告知"服务器未配置 ffmpeg，该格式无法自动转换"，
   * 并给出原生支持格式清单（宁缺勿错，不静默失败）。
   */
  resolveFfmpeg(): string | null {
    if (this.ffmpegPath !== undefined) return this.ffmpegPath;
    const candidates: (string | null)[] = [
      process.env.FFMPEG_BIN || null,
      path.resolve(process.cwd(), 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'),
    ];
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      candidates.push(require('ffmpeg-static') as string);
    } catch { /* 包未安装/二进制缺失时静默跳过 */ }
    candidates.push('ffmpeg'); // PATH 兜底
    for (const c of candidates) {
      if (!c) continue;
      if (c !== 'ffmpeg' && !fs.existsSync(c)) continue;
      const probe = probeFfmpeg(c);
      if (probe.ok) {
        this.ffmpegPath = c;
        this.log.log(`FFmpeg 可用: ${c} (${probe.detail})`);
        return c;
      }
      this.log.warn(`跳过不可用 FFmpeg: ${c} (${probe.detail})`);
    }
    this.ffmpegPath = null;
    return null;
  }

  /**
   * 保存上传的源文件并返回播放句柄（必要时转码）。
   * allowRaw=true 时跳过转码判定、直接落盘——**仅当调用方已用 canPlayType 确认浏览器
   * 能解该原始编码时传入**（v3.39 AI 自动分解页对手机 HEVC 素材走此路，省去分钟级
   * 转码等待；拿不准的容器如 MKV 仍会转码）。分解工作台上传不传该参数，
   * 保持 v3.28 「一律规范化为浏览器友好 MP4」策略不变。
   */
  async ingest(
    sourcePath: string,
    originalName: string,
    allowRaw = false,
    owner?: { userId: string; username: string; tenantId: string },
  ): Promise<VideoHandle> {
    let size: number;
    try {
      size = fs.statSync(sourcePath).size;
    } catch (e) {
      this.cleanup(sourcePath);
      throw e;
    }
    if (size > MAX_UPLOAD_BYTES) {
      this.cleanup(sourcePath);
      throw new PayloadTooLargeException(`视频文件过大（>${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)}MB），请压缩或裁剪后重试`);
    }
    try {
      const probe = await this.probe(sourcePath);
      if (probe.durationS != null && probe.durationS > MAX_DURATION_S) {
        throw new BadRequestException(`视频时长超过上限（>${Math.round(MAX_DURATION_S / 60)} 分钟）：工位分解请按循环节拍裁剪`);
      }
      const ffmpeg = this.resolveFfmpeg();
      const need = allowRaw ? false : this.needsTranscode(probe, path.extname(sourcePath).toLowerCase());
      const capacity = loadCapacityConfig();
      const sourceBytes = () => readSourceVideoFiles(this.dir).reduce((sum, file) => sum + file.size, 0);

      if (!need) {
        // The uploaded temp file is already on disk; rename does not consume additional space.
        assertSourceCapacity(sourceBytes(), size, capacity);
        this.assertUploadDiskReserve(path.dirname(sourcePath), 0);
        const name = `${this.newId()}.mp4`;
        fs.renameSync(sourcePath, path.join(this.dir, name));
        await this.registerAsset(name, owner);
        this.autoDerive(name, allowRaw);
        return { url: `/api/videos/file/${name}`, name, probe, transcoded: false };
      }

      assertSourceCapacity(sourceBytes(), 0, capacity);
      if (!ffmpeg) {
        throw new ServiceUnavailableException(
          `该视频格式（${probe.container} / ${probe.videoCodec}）浏览器无法直接播放，且服务器未配置 ffmpeg 无法自动转换。`
          + `请先转为 MP4(H.264，无需音轨)，或让管理员在服务器安装 ffmpeg 后重试。`,
        );
      }
      const name = `${this.newId()}.mp4`;
      if (!this.canRemux(probe)) {
        return await this.preserveForStreaming(sourcePath, size, probe, owner, sourceBytes, capacity, name);
      }
      // Reserve room for a transcoded output up to the input size while the temp input remains.
      this.assertUploadDiskReserve(path.dirname(sourcePath), size);
      const outPath = path.join(this.dir, name);
      let remuxed = false;
      let remuxError: unknown = null;
      const job = this.queue.then(async () => {
        assertSourceCapacity(sourceBytes(), 0, capacity);
        this.assertUploadDiskReserve(path.dirname(sourcePath), size);
        try {
          remuxed = (await this.transcode(ffmpeg, sourcePath, outPath, probe)) === 'remuxed';
        } catch (e) {
          remuxError = e;
        }
      });
      this.queue = job.then(() => undefined, () => undefined);
      await job;
      if (!remuxed) {
        this.cleanup(outPath);
        this.log.warn(`快速封装失败，转入后台 HLS: ${(remuxError as Error)?.message?.slice(0, 180) ?? '未生成封装文件'}`);
        return await this.preserveForStreaming(sourcePath, size, probe, owner, sourceBytes, capacity, name);
      }
      this.cleanup(sourcePath);
      try {
        assertSourceCapacity(sourceBytes(), 0, capacity);
        this.assertUploadDiskReserve(this.dir, 0);
      } catch (e) {
        this.cleanup(outPath);
        throw e;
      }
      await this.registerAsset(name, owner);
      this.autoDerive(name, allowRaw);
      return { url: `/api/videos/file/${name}`, name, probe, transcoded: false, remuxed: true };
    } catch (e) {
      this.cleanup(sourcePath);
      throw e;
    }
  }

  private async preserveForStreaming(
    sourcePath: string,
    size: number,
    probe: VideoProbe,
    owner: { userId: string; username: string; tenantId: string } | undefined,
    sourceBytes: () => number,
    capacity: ReturnType<typeof loadCapacityConfig>,
    name: string,
  ): Promise<VideoHandle> {
    assertSourceCapacity(sourceBytes(), size, capacity);
    this.assertUploadDiskReserve(path.dirname(sourcePath), 0);
    const storedPath = path.join(this.dir, name);
    fs.renameSync(sourcePath, storedPath);
    try {
      await this.derivatives.derive(name, ['stream']);
      await this.registerAsset(name, owner);
    } catch (e) {
      this.cleanup(storedPath);
      throw e;
    }
    return { url: `/api/videos/file/${name}`, name, probe, transcoded: false, streaming: true };
  }

  assertUploadDiskReserve(directory: string, additionalBytes: number): void {
    const capacity = loadCapacityConfig();
    assertDiskReserve(readAvailableBytes(directory), additionalBytes, capacity);
  }

  /**
   * P0.5 派生自动触发（Spec §10 backlog 落地）：上传/转码成功后服务端自动入队预热，
   * 用户打开工作台时代理/精灵图/索引多半已 ready（50 人口径下队尾等待显著缩短）。
   *  - fire-and-forget：预热失败只记日志，绝不阻断上传响应（幂等由唯一键+状态机保证，
   *    前端载入时的 POST /derive 兜底仍在）；
   *  - allowRaw=true（AI 自动分解页直通路径）跳过：该线视频仅浏览器内存分析、
   *    不进帧级工作台（OPEN-DECISIONS「现场视频不上传对分析代理不放开」口径）；
   *  - VIDEO_AUTO_DERIVE=0 可关闭（磁盘紧张环境留手动口）。
   */
  private autoDerive(name: string, allowRaw: boolean): void {
    if (allowRaw || process.env.VIDEO_AUTO_DERIVE === '0') return;
    void this.derivatives.derive(name).catch((e) => {
      this.log.warn(`上传后自动派生入队失败（不影响上传，前端载入时会兜底重试）: ${name} ${(e as Error).message}`);
    });
  }

  /**
   * 登记视频归属（v3.55）。
   * 失败不阻断上传——归属登记是加固项，登记不了只是少一层判定，不该让用户传不上去。
   */
  private async registerAsset(name: string, owner?: { userId: string; username: string; tenantId: string }): Promise<void> {
    if (!owner?.userId) return;
    try {
      // 2026-11-06 保留策略：新上传默认 auto，到期日 = 上传时刻 + VIDEO_RETENTION_DAYS（默认 10 天）
      const { retentionDays } = loadCapacityConfig();
      await this.ds.getRepository(VideoAsset).save({
        file_name: name,
        tenant_id: owner.tenantId,
        owner_user_id: owner.userId,
        owner_username: owner.username,
        retention_status: 'auto',
        retention_until: new Date(Date.now() + retentionDays * 24 * 60 * 60 * 1000),
        notify_attempts: 0,
      } as any);
    } catch (e) {
      this.log.warn(`视频归属登记失败（不影响播放）: ${name} ${(e as Error).message}`);
    }
  }

  /**
   * 视频可读性判定（v3.55）。
   *
   * 背景：工位视频原为「上传即入全局目录、文件名=uuid」的裸文件池，下载端点只校验
   * `station:read` 权限点 → 任何登录用户凭文件名即可取任意租户的视频（含其他产线现场画面）。
   *
   * 放行口径（任一满足）：
   *   ① 全权角色（sys_admin / ie_admin）
   *   ② 上传者本人
   *   ③ 该视频关联的工位（t_element.video_id → station_id）中任一工位对调用者可见
   *   ④ 同租户且 data_scope ∈ {tenant, all}
   * 历史文件（迁移前上传、无归属登记）→ 保持既有行为放行，不做破坏性收紧。
   */
  async assertReadable(name: string, user: AuthUser): Promise<void> {
    const asset = await this.ds.getRepository(VideoAsset).findOne({ where: { file_name: name } } as any) as any;
    if (!asset) return; // 历史文件：无归属信息，维持既有行为
    if (this.stations.hasFullAccess(user.roles)) return;
    if (asset.owner_user_id === user.userId) return;

    // ③ 关联工位可见权（视频常被多工位引用；任一可见即放行）
    // 注：mssql 驱动用 @0 位置参数（项目既有写法），不支持 @p0 具名形式
    const linked = await this.ds.query(
      `SELECT DISTINCT station_id FROM t_element WHERE video_id = @0`,
      [name],
    ) as any[];
    if (linked.length > 0) {
      const visible = await this.stations.visibleStationIds(user.userId, user.roles, user.tenantId, user.dataScope);
      if (visible === null) return;
      const allow = new Set(visible);
      if (linked.some((r) => allow.has(r.station_id))) return;
    }

    // ④ 数据范围：同租户 + 租户级可见
    if (asset.tenant_id === user.tenantId && (user.dataScope === 'tenant' || user.dataScope === 'all')) return;

    throw new ForbiddenException('该视频不在你的可见范围（仅本人上传或关联工位可见者可播放）');
  }

  /** ffmpeg 探测：容器/视频编码/音频编码/分辨率/时长（解析 `ffmpeg -i` 的 stderr） */
  async probe(filePath: string): Promise<VideoProbe> {
    const ffmpeg = this.resolveFfmpeg();
    if (!ffmpeg) {
      // 无 ffmpeg 时按扩展名兜底（直通判断会偏保守：未知容器一律转码→但转码也不可用→明确报错）
      const ext = path.extname(filePath).toLowerCase();
      return { container: ext.replace('.', '') || 'unknown', videoCodec: 'unknown', audioCodec: null, pixelFormat: null, width: 0, height: 0, durationS: null };
    }
    const stderr = await this.runCapture(ffmpeg, ['-i', filePath]);
    const container = /Input #0, ([^,]+),/.exec(stderr)?.[1]?.trim() ?? 'unknown';
    const videoCodec = /Video:\s*([a-zA-Z0-9]+)/.exec(stderr)?.[1]?.toLowerCase() ?? 'unknown';
    const audioCodec = /Audio:\s*([a-zA-Z0-9]+)/.exec(stderr)?.[1]?.toLowerCase() ?? null;
    const videoLine = stderr.split(/\r?\n/).find((line) => /Video:/.test(line)) ?? '';
    const pixelFormat = /\b(yuv420p)(?:\([^)]*\))?\b/.exec(videoLine)?.[1] ?? null;
    const wh = /(\d{2,5})x(\d{2,5})/.exec(stderr);
    const dur = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(stderr);
    const durationS = dur ? Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3]) : null;
    return { container, videoCodec, audioCodec, pixelFormat, width: wh ? Number(wh[1]) : 0, height: wh ? Number(wh[2]) : 0, durationS };
  }

  /**
   * 场景镜头切分检测（v3.53 提速）：复用 ffmpeg 的 select='gt(scene,0.3)' 滤镜 + showinfo，
   * 解析选中帧的 pts_time 作为切分点，输出候选片段起止（毫秒）。
   * 不自动落要素——仅给前端候选起止，人工确认后才进分解流程（人拆 AI 校）。
   * 阈值 0.3 为保守默认（镜头切换明显的工位视频）；过近(<500ms)与首尾(<300ms)噪声段被过滤/合并。
   * 无 ffmpeg 时明确报错（宁缺勿错），不静默失败。零 LLM 成本。
   */
  async detectScenes(videoPath: string): Promise<{ scenes: { start_ms: number; end_ms: number; score: number }[]; durationS: number | null }> {
    const ffmpeg = this.resolveFfmpeg();
    if (!ffmpeg) {
      throw new ServiceUnavailableException('服务器未配置 ffmpeg，无法自动切分场景。请管理员安装 ffmpeg 后重试。');
    }

    const probe = await this.probe(videoPath);
    const durMs = probe.durationS != null ? Math.round(probe.durationS * 1000) : null;
    const args = ['-hide_banner', '-i', videoPath, '-filter_complex', "[0:v]select='gt(scene,0.3)',showinfo", '-f', 'null', '-'];
    let stderr = '';
    try {
      stderr = await this.runCapture(ffmpeg, args);
    } catch {
      throw new ServiceUnavailableException('场景切分失败：ffmpeg 执行异常');
    }
    const cuts: number[] = [];
    for (const m of stderr.matchAll(/pts_time:([\d.]+)/g)) {
      cuts.push(Math.round(Number(m[1]) * 1000));
    }
    const uniq = [...new Set(cuts)].sort((a, b) => a - b)
      .filter((t) => t > 300 && (durMs == null || t < durMs - 300));
    const bounds = [0, ...uniq, ...(durMs != null ? [durMs] : [])];
    const scenes: { start_ms: number; end_ms: number; score: number }[] = [];
    for (let i = 0; i < bounds.length - 1; i += 1) {
      const s = bounds[i];
      const e = bounds[i + 1];
      if (e - s < 500) continue; // 过短段跳过（已并入相邻候选）
      scenes.push({ start_ms: s, end_ms: e, score: 0 });
    }
    // 全部过短（如单一镜头视频）→ 退化为整段，避免空结果
    if (scenes.length === 0 && durMs != null && durMs > 500) {
      scenes.push({ start_ms: 0, end_ms: durMs, score: 0 });
    }
    return { scenes, durationS: probe.durationS };
  }

  /** 以当前服务器编码器实测片段并外推完整转码耗时，返回区间而非秒级承诺。 */
  async estimateTranscode(name: string): Promise<{
    sample_seconds: number;
    estimate_seconds_min: number;
    estimate_seconds_max: number;
    encoder: EncoderKind;
  }> {
    const source = this.filePathOf(name);
    if (!source || !fs.existsSync(source)) throw new BadRequestException('视频文件不存在或名称非法');
    const ffmpeg = this.resolveFfmpeg();
    if (!ffmpeg) throw new ServiceUnavailableException('服务器未配置 ffmpeg，无法估算完整转码时间');
    const probe = await this.probe(source);
    if (!probe.durationS || probe.durationS <= 0) throw new BadRequestException('无法探测视频时长，暂不能估算转码时间');
    const preferred = await resolveEncoder(ffmpeg, source);
    if (!preferred) throw new ServiceUnavailableException('未发现可用 H.264 编码器，无法估算完整转码时间');

    const sampleSeconds = Math.min(8, probe.durationS);
    const startSeconds = Math.max(0, Math.min(probe.durationS - sampleSeconds, probe.durationS * 0.2));
    const base = [
      '-y', '-hide_banner', '-loglevel', 'error', '-ss', startSeconds.toFixed(2),
      '-i', source, '-t', sampleSeconds.toFixed(2), '-map', '0:v:0', '-an',
    ];
    if (probe.width > MAX_OUT_WIDTH) base.push('-vf', `scale=${MAX_OUT_WIDTH}:-2`);
    let lastError: unknown = null;
    for (const enc of encoderOrderFrom(preferred)) {
      const startedAt = Date.now();
      try {
        await this.run(ffmpeg, [...base, ...this.encoderArgs(enc), '-f', 'null', '-']);
        const measuredSeconds = Math.max(0.1, (Date.now() - startedAt) / 1000);
        const extrapolated = (measuredSeconds / sampleSeconds) * probe.durationS;
        return {
          sample_seconds: sampleSeconds,
          estimate_seconds_min: Math.max(1, Math.floor(extrapolated * 0.75)),
          estimate_seconds_max: Math.max(1, Math.ceil(extrapolated * 1.4)),
          encoder: enc,
        };
      } catch (e) {
        lastError = e;
        invalidateEncoderCache();
        this.log.warn(`转码估算样片编码失败(${enc})，回退下一编码器: ${(e as Error).message.slice(0, 160)}`);
      }
    }
    throw new ServiceUnavailableException(`转码耗时估算失败：${(lastError as Error)?.message?.slice(-240) ?? '无可用编码器'}`);
  }

  /**
   * 是否需要转码（以 Chrome 实际可解为口径）：
   *  - mp4 家族（mp4/mov/m4v/3gp）+ 浏览器支持的视频编码 → 直通
   *  - webm（扩展名 .webm）+ vp8/vp9/av1 → 直通
   *  - matroska（mkv）、avi、flv、wmv/asf、mpegts、rmvb 等 → 转码
   *    （Chrome 对 MKV 只认 VP8/VP9/AV1，H.264-in-MKV 不可播；其余容器基本不可播）
   * 注意：ffmpeg 对 mkv 和 webm 都报容器名 "matroska,webm"——**必须靠扩展名区分**，
   * 否则 MKV(H.264) 会被误判直通，改名 .mp4 后 Chrome 解不了（v3.28 实测坑）。
   */
  needsTranscode(p: VideoProbe, ext: string): boolean {
    const vOk = ['h264', 'vp8', 'vp9', 'av1'].includes(p.videoCodec);
    if (!vOk) return true;
    if (p.videoCodec === 'h264' && p.pixelFormat !== 'yuv420p') return true;
    if (/mp4|mov|m4v|3gp/.test(p.container) && /\.(mp4|mov|m4v|3gp)$/.test(ext)) return false; // iPhone MOV(H.264) 在内
    if (/webm/.test(p.container) && /\.webm$/.test(ext) && ['vp8', 'vp9', 'av1'].includes(p.videoCodec)) return false;
    return true;
  }

  /** 上传耗时估算与后台 MP4 使用的 H.264 8bit 参数（音轨始终丢弃）。 */
  private encoderArgs(enc: EncoderKind): string[] {
    switch (enc) {
      case 'h264_qsv':  return ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-global_quality', '23', '-pix_fmt', 'yuv420p'];
      case 'h264_nvenc': return ['-c:v', 'h264_nvenc', '-preset', 'p4', '-cq', '23', '-pix_fmt', 'yuv420p'];
      default:          return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p'];
    }
  }

  private canRemux(probe: VideoProbe): boolean {
    return probe.videoCodec === 'h264'
      && probe.pixelFormat === 'yuv420p';
  }

  private async transcode(
    ffmpeg: string, input: string, output: string, probe: VideoProbe,
  ): Promise<'remuxed'> {
    const startedAt = Date.now();
    const hasOutput = () => fs.existsSync(output) && fs.statSync(output).size > 0;
    if (this.canRemux(probe)) {
      try {
        await this.run(ffmpeg, [
          '-y', '-hide_banner', '-i', input, '-map', '0:v:0',
          '-c:v', 'copy', '-an', '-movflags', '+faststart', '-f', 'mp4', output,
        ]);
        if (!hasOutput()) throw new Error('封装输出为空');
        this.log.log(`快速封装完成: ${path.basename(input)} → ${path.basename(output)} (${((Date.now() - startedAt) / 1000).toFixed(1)}s)`);
        return 'remuxed';
      } catch (e) {
        this.log.warn(`快速封装失败，交由后台处理: ${(e as Error).message?.slice(0, 200)}`);
        try { fs.unlinkSync(output); } catch { /* 半截输出不存在 */ }
      }
    }
    throw new Error('当前视频不满足无损快速封装条件');
  }

  /** 文件名安全解析：仅接受 <uuid>.mp4，杜绝路径穿越 */
  filePathOf(name: string): string | null {
    if (!/^[0-9a-f-]{36}\.mp4$/.test(name)) return null;
    const p = path.join(this.dir, name);
    return p;
  }

  private newId(): string {
    return (require('crypto') as typeof import('crypto')).randomUUID();
  }

  private cleanup(p: string): void {
    try { fs.unlinkSync(p); } catch { /* 已删/不存在 */ }
  }

  /** spawn 执行，stderr 全量捕获；退出码非 0 抛错（ffmpeg 的进度信息都走 stderr） */
  private run(bin: string, args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
      let err = '';
      child.stderr?.on('data', (d) => { err += String(d); });
      child.on('error', (e) => reject(new ServiceUnavailableException(`ffmpeg 启动失败: ${e.message}`)));
      child.on('close', (code, signal) => {
        if (code === 0) resolve(err);
        else reject(new ServiceUnavailableException(`ffmpeg ${bin} ${formatFfmpegExit(code, signal)}: ${err.slice(-600)}`));
      });
    });
  }

  private runCapture(bin: string, args: string[]): Promise<string> {
    // 探测专用：`ffmpeg -i file`（无输出文件）本来就以非零退出，stderr 里的 Input #0 信息照样有效——
    // 因此退出码无关，只回收 stderr 文本（早期版本把 close≠0 当失败丢弃，导致 probe 全 unknown、
    // MP4 被无谓转码——v3.28 实测坑）
    return new Promise((resolve) => {
      const child = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
      let err = '';
      child.stderr?.on('data', (d) => { err += String(d); });
      child.on('error', () => resolve(''));
      child.on('close', () => resolve(err));
    });
  }
}
