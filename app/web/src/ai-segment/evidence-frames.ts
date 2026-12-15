export interface CapturedEvidenceFrame {
  requestedTimeMs: number;
  mediaTimeMs: number;
  url: string;
}

export interface EvidenceFrameGrabber {
  grab: (timesMs: number[]) => Promise<CapturedEvidenceFrame[]>;
  close: () => void;
}

interface VideoFrameCallbackApi {
  requestVideoFrameCallback?: (
    callback: (now: number, metadata: { mediaTime: number }) => void,
  ) => number;
}

function waitForLoadedData(video: HTMLVideoElement, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const finish = (error?: Error) => {
      clearTimeout(timer);
      video.removeEventListener('loadeddata', onLoaded);
      video.removeEventListener('error', onError);
      if (error) reject(error);
      else resolve();
    };
    const onLoaded = () => finish();
    const onError = () => finish(new Error('视频加载失败'));

    timer = setTimeout(() => finish(new Error('视频元数据加载超时')), timeoutMs);
    video.addEventListener('loadeddata', onLoaded, { once: true });
    video.addEventListener('error', onError, { once: true });
  });
}

/** `currentTime` positions the seek; `mediaTime` identifies the frame actually presented. */
function waitForPresentedFrame(
  video: HTMLVideoElement,
  targetTime: number,
  timeoutMs: number,
): Promise<number> {
  const callbackApi = video as unknown as VideoFrameCallbackApi;
  if (typeof callbackApi.requestVideoFrameCallback !== 'function') {
    return Promise.reject(new Error('当前浏览器不支持精确证据帧校验（requestVideoFrameCallback）'));
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let seeked = false;
    const alreadyAtTarget = !video.seeking
      && Math.abs(video.currentTime - targetTime) < 0.000001;
    let timer: ReturnType<typeof setTimeout>;
    const finish = (error?: Error, mediaTime?: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      if (error) reject(error);
      else if (mediaTime !== undefined) resolve(mediaTime);
      else reject(new Error('无法确认实际呈现帧'));
    };
    const onError = () => finish(new Error('视频定位时发生解码错误'));
    const onPresented = (_now: number, metadata: { mediaTime: number }) => {
      if (settled) return;
      if (!Number.isFinite(metadata.mediaTime) || metadata.mediaTime < 0) {
        finish(new Error('浏览器返回了无效的实际呈现时间'));
        return;
      }
      if (!seeked && !alreadyAtTarget) {
        requestPresentedFrame();
        return;
      }
      finish(undefined, metadata.mediaTime);
    };
    const requestPresentedFrame = () => {
      try {
        callbackApi.requestVideoFrameCallback!(onPresented);
      } catch {
        finish(new Error('无法请求浏览器确认实际呈现帧'));
      }
    };
    const onSeeked = () => { seeked = true; };

    timer = setTimeout(() => finish(new Error('视频定位超时，未能确认实际呈现帧')), timeoutMs);
    video.addEventListener('error', onError, { once: true });

    if (!alreadyAtTarget) {
      video.addEventListener('seeked', onSeeked, { once: true });
    }

    if (alreadyAtTarget) {
      requestPresentedFrame();
      seeked = true;
      return;
    }

    requestPresentedFrame();
    try {
      video.currentTime = targetTime;
      requestPresentedFrame();
    } catch {
      finish(new Error('视频定位失败，未能抓取证据帧'));
    }
  });
}

async function snapToNearestPresentedFrame(
  video: HTMLVideoElement,
  targetTime: number,
  duration: number,
  timeoutMs: number,
): Promise<number> {
  const clampTime = (time: number) => duration > 0
    ? Math.min(Math.max(time, 0), Math.max(0, duration - 0.001))
    : Math.max(time, 0);
  const firstFrame = await waitForPresentedFrame(video, clampTime(targetTime), timeoutMs).catch((error) => {
    throw new Error(`目标帧定位失败：${error instanceof Error ? error.message : String(error)}`);
  });
  const offset = targetTime - firstFrame;
  if (Math.abs(offset) < 0.000001) return firstFrame;

  const probeTime = clampTime(targetTime + offset + Math.sign(offset) * 0.001);
  if (Math.abs(probeTime - targetTime) < 0.000001) return firstFrame;
  const secondFrame = await waitForPresentedFrame(video, probeTime, timeoutMs).catch((error) => {
    throw new Error(`邻帧校正失败：${error instanceof Error ? error.message : String(error)}`);
  });
  if (Math.abs(secondFrame - firstFrame) < 0.000001) return firstFrame;

  const firstDistance = Math.abs(targetTime - firstFrame);
  const secondDistance = Math.abs(targetTime - secondFrame);
  if (secondDistance <= firstDistance) return secondFrame;

  const confirmedFrame = await waitForPresentedFrame(video, clampTime(firstFrame), timeoutMs).catch((error) => {
    throw new Error(`回到选中帧失败：${error instanceof Error ? error.message : String(error)}`);
  });
  if (Math.abs(confirmedFrame - firstFrame) >= 0.000001) {
    throw new Error('帧吸附后未能重新确认选中的实际呈现帧');
  }
  return confirmedFrame;
}

export async function openEvidenceFrameGrabber(
  videoUrl: string,
  timeoutMs = 8000,
): Promise<EvidenceFrameGrabber> {
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  video.style.position = 'fixed';
  video.style.left = '-9999px';

  try {
    const loaded = waitForLoadedData(video, timeoutMs);
    document.body.appendChild(video);
    video.src = videoUrl;
    await loaded;

    if (video.videoWidth <= 0 || video.videoHeight <= 0) {
      throw new Error('视频没有可解码的画面');
    }

    const width = 320;
    const height = Math.max(60, Math.round((width * video.videoHeight) / video.videoWidth));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('无法创建截图画布');

    return {
      async grab(timesMs) {
        const frames: CapturedEvidenceFrame[] = [];
        for (const requestedTimeMs of timesMs) {
          if (!Number.isFinite(requestedTimeMs) || requestedTimeMs < 0) {
            throw new RangeError('证据帧时间必须是非负有限值');
          }

          const duration = Number.isFinite(video.duration) && video.duration > 0
            ? video.duration
            : 0;
          const requestedTime = requestedTimeMs / 1000;
          const targetTime = duration > 0
            ? Math.min(requestedTime, Math.max(0, duration - 0.001))
            : requestedTime;
          const mediaTime = await snapToNearestPresentedFrame(video, targetTime, duration, timeoutMs);
          context.drawImage(video, 0, 0, width, height);
          frames.push({
            requestedTimeMs,
            mediaTimeMs: mediaTime * 1000,
            url: canvas.toDataURL('image/jpeg', 0.72),
          });
        }
        return frames;
      },
      close() {
        video.remove();
      },
    };
  } catch (error) {
    video.remove();
    throw error;
  }
}

export async function captureEvidenceFrames(
  videoUrl: string,
  timesMs: number[],
): Promise<CapturedEvidenceFrame[]> {
  const grabber = await openEvidenceFrameGrabber(videoUrl);
  try {
    return await grabber.grab(timesMs);
  } finally {
    grabber.close();
  }
}
