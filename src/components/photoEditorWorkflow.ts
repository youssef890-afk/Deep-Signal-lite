export type PhotoEditorReturnStage = 'review' | 'caption';

export function getNextPhotoEditorIndex(
  currentIndex: number,
  imageCount: number,
  processQueue: boolean,
): number | null {
  return processQueue && currentIndex + 1 < imageCount ? currentIndex + 1 : null;
}

export function getPhotoEditorStageAfterApply(
  processQueue: boolean,
  returnStage: PhotoEditorReturnStage,
): 'review' | 'caption' {
  return processQueue ? 'review' : returnStage;
}

export function getPhotoEditorStageAfterCancel(
  processQueue: boolean,
  returnStage: PhotoEditorReturnStage,
): 'review' | 'caption' {
  return processQueue ? 'review' : returnStage;
}

export function getFinalImageFiles(
  originals: File[],
  edits: Array<File | null>,
): File[] {
  return originals.map((file, index) => edits[index] ?? file);
}
