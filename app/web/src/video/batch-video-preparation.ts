export type BatchVideoStatus = 'uploading' | 'transcoding' | 'ready' | 'error';

export interface BatchVideoUploadItem<TFile> {
  id: string;
  file: TFile;
}

export interface BatchVideoUploadResult {
  name: string;
  streaming?: boolean;
}

export interface BatchVideoUploadCallbacks<TFile, TResult extends BatchVideoUploadResult> {
  upload: (file: TFile, onProgress: (progress: number) => void) => Promise<TResult>;
  enqueueTranscode: (name: string) => Promise<unknown>;
  onUploaded?: (item: BatchVideoUploadItem<TFile>, result: TResult) => void | Promise<void>;
  onStatus: (
    id: string,
    status: BatchVideoStatus,
    detail?: { progress?: number; name?: string; error?: string },
  ) => void;
}

export async function uploadBatchVideosInOrder<TFile, TResult extends BatchVideoUploadResult>(
  items: readonly BatchVideoUploadItem<TFile>[],
  callbacks: BatchVideoUploadCallbacks<TFile, TResult>,
): Promise<void> {
  for (const item of items) {
    callbacks.onStatus(item.id, 'uploading', { progress: 0 });
    try {
      const result = await callbacks.upload(item.file, (progress) => {
        callbacks.onStatus(item.id, 'uploading', { progress });
      });
      await callbacks.onUploaded?.(item, result);
      if (result.streaming) {
        await callbacks.enqueueTranscode(result.name);
        callbacks.onStatus(item.id, 'transcoding', { name: result.name, progress: 0 });
      } else {
        callbacks.onStatus(item.id, 'ready', { name: result.name, progress: 100 });
      }
    } catch (error) {
      callbacks.onStatus(item.id, 'error', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
