export type PhotoAspectRatio = 'original' | '1:1' | '4:5' | '16:9';
export type PhotoFilter = 'none' | 'mono' | 'warm' | 'cool' | 'vintage';
export type TextAlignment = 'left' | 'center' | 'right';

export interface PhotoTextLayer {
  id: string;
  text: string;
  x: number;
  y: number;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  color: string;
  backgroundColor: string;
  backgroundOpacity: number;
  outlineColor: string;
  outlineWidth: number;
  shadow: boolean;
  alignment: TextAlignment;
  rotation: number;
}

export interface PhotoEditState {
  aspectRatio: PhotoAspectRatio;
  rotation: number;
  cropX: number;
  cropY: number;
  brightness: number;
  contrast: number;
  saturation: number;
  exposure: number;
  filter: PhotoFilter;
  textLayers: PhotoTextLayer[];
}

export interface CropRectangle {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PhotoEditHistory {
  past: PhotoEditState[];
  future: PhotoEditState[];
}

export const DEFAULT_PHOTO_EDIT_STATE: PhotoEditState = {
  aspectRatio: 'original',
  rotation: 0,
  cropX: 0.5,
  cropY: 0.5,
  brightness: 0,
  contrast: 0,
  saturation: 0,
  exposure: 0,
  filter: 'none',
  textLayers: [],
};

function copyState(state: PhotoEditState): PhotoEditState {
  return { ...state, textLayers: state.textLayers.map((layer) => ({ ...layer })) };
}

export function recordPhotoEdit(
  history: PhotoEditHistory,
  before: PhotoEditState,
): PhotoEditHistory {
  return {
    past: [...history.past, copyState(before)].slice(-30),
    future: [],
  };
}

export function undoPhotoEdit(
  history: PhotoEditHistory,
  current: PhotoEditState,
): { state: PhotoEditState; history: PhotoEditHistory } | null {
  const previous = history.past[history.past.length - 1];
  if (!previous) return null;
  return {
    state: copyState(previous),
    history: {
      past: history.past.slice(0, -1),
      future: [copyState(current), ...history.future].slice(0, 30),
    },
  };
}

export function redoPhotoEdit(
  history: PhotoEditHistory,
  current: PhotoEditState,
): { state: PhotoEditState; history: PhotoEditHistory } | null {
  const next = history.future[0];
  if (!next) return null;
  return {
    state: copyState(next),
    history: {
      past: [...history.past, copyState(current)].slice(-30),
      future: history.future.slice(1),
    },
  };
}

const ASPECT_RATIOS: Record<Exclude<PhotoAspectRatio, 'original'>, number> = {
  '1:1': 1,
  '4:5': 4 / 5,
  '16:9': 16 / 9,
};

export function getPhotoCrop(
  sourceWidth: number,
  sourceHeight: number,
  state: Pick<PhotoEditState, 'aspectRatio' | 'rotation' | 'cropX' | 'cropY'>,
): CropRectangle {
  const isQuarterTurn = Math.abs(state.rotation % 180) === 90;
  const width = Math.max(1, isQuarterTurn ? sourceHeight : sourceWidth);
  const height = Math.max(1, isQuarterTurn ? sourceWidth : sourceHeight);

  if (state.aspectRatio === 'original') {
    return { x: 0, y: 0, width, height };
  }

  const targetRatio = ASPECT_RATIOS[state.aspectRatio];
  const sourceRatio = width / height;
  const cropX = Math.min(1, Math.max(0, state.cropX));
  const cropY = Math.min(1, Math.max(0, state.cropY));

  if (sourceRatio > targetRatio) {
    const cropWidth = height * targetRatio;
    return {
      x: (width - cropWidth) * cropX,
      y: 0,
      width: cropWidth,
      height,
    };
  }

  const cropHeight = width / targetRatio;
  return {
    x: 0,
    y: (height - cropHeight) * cropY,
    width,
    height: cropHeight,
  };
}

export function getPhotoOutputDimensions(
  crop: CropRectangle,
  maxSide: number,
): { width: number; height: number } {
  const scale = Math.min(1, maxSide / Math.max(crop.width, crop.height));
  return {
    width: Math.max(1, Math.round(crop.width * scale)),
    height: Math.max(1, Math.round(crop.height * scale)),
  };
}

function getFilterString(state: PhotoEditState): string {
  const brightness = Math.max(0, (100 + state.brightness) / 100 * (2 ** state.exposure));
  const contrast = Math.max(0, 100 + state.contrast);
  const saturation = Math.max(0, 100 + state.saturation);
  const preset = state.filter === 'mono'
    ? 'grayscale(1)'
    : state.filter === 'warm'
      ? 'sepia(.28) saturate(1.15)'
      : state.filter === 'cool'
        ? 'hue-rotate(10deg) saturate(1.08)'
        : state.filter === 'vintage'
          ? 'sepia(.35) contrast(1.08) saturate(.82)'
          : '';

  return `brightness(${brightness}) contrast(${contrast}%) saturate(${saturation}%) ${preset}`.trim();
}

function clampColor(value: number): number {
  return Math.min(255, Math.max(0, Math.round(value)));
}

function applyFallbackAdjustments(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  state: PhotoEditState,
): void {
  const image = context.getImageData(0, 0, width, height);
  const pixels = image.data;
  const brightness = Math.max(0, (100 + state.brightness) / 100 * (2 ** state.exposure));
  const contrast = 1 + state.contrast / 100;
  const saturation = 1 + state.saturation / 100;

  for (let index = 0; index < pixels.length; index += 4) {
    let red = pixels[index] * brightness;
    let green = pixels[index + 1] * brightness;
    let blue = pixels[index + 2] * brightness;

    red = (red - 128) * contrast + 128;
    green = (green - 128) * contrast + 128;
    blue = (blue - 128) * contrast + 128;

    const luminance = red * 0.2126 + green * 0.7152 + blue * 0.0722;
    red = luminance + (red - luminance) * saturation;
    green = luminance + (green - luminance) * saturation;
    blue = luminance + (blue - luminance) * saturation;

    if (state.filter === 'mono') {
      red = green = blue = luminance;
    } else if (state.filter === 'warm' || state.filter === 'vintage') {
      const sepiaRed = red * 0.393 + green * 0.769 + blue * 0.189;
      const sepiaGreen = red * 0.349 + green * 0.686 + blue * 0.168;
      const sepiaBlue = red * 0.272 + green * 0.534 + blue * 0.131;
      const amount = state.filter === 'warm' ? 0.28 : 0.35;
      red += (sepiaRed - red) * amount;
      green += (sepiaGreen - green) * amount;
      blue += (sepiaBlue - blue) * amount;
    } else if (state.filter === 'cool') {
      red *= 0.96;
      blue *= 1.06;
    }

    pixels[index] = clampColor(red);
    pixels[index + 1] = clampColor(green);
    pixels[index + 2] = clampColor(blue);
  }

  context.putImageData(image, 0, 0);
}

function colorWithOpacity(color: string, opacity: number): string {
  const match = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(color);
  if (!match) return color;
  const [, red, green, blue] = match;
  return `rgba(${parseInt(red, 16)}, ${parseInt(green, 16)}, ${parseInt(blue, 16)}, ${Math.min(1, Math.max(0, opacity))})`;
}

function drawTextLayer(
  context: CanvasRenderingContext2D,
  layer: PhotoTextLayer,
  width: number,
  height: number,
  scale: number,
  selected: boolean,
): void {
  const lines = layer.text.split('\n');
  const fontSize = Math.max(12, layer.fontSize * scale);
  const lineHeight = fontSize * 1.25;
  const padding = fontSize * 0.2;
  const direction = /[\u0600-\u06ff]/.test(layer.text) ? 'rtl' : 'ltr';

  context.save();
  context.translate(layer.x * width, layer.y * height);
  context.rotate((layer.rotation * Math.PI) / 180);
  context.font = `${layer.fontWeight} ${fontSize}px ${layer.fontFamily}`;
  context.textAlign = layer.alignment;
  context.textBaseline = 'middle';
  context.direction = direction;
  context.shadowColor = layer.shadow ? 'rgba(0, 0, 0, 0.8)' : 'transparent';
  context.shadowBlur = layer.shadow ? fontSize * 0.18 : 0;
  context.shadowOffsetX = layer.shadow ? fontSize * 0.04 : 0;
  context.shadowOffsetY = layer.shadow ? fontSize * 0.08 : 0;

  const lineWidths = lines.map((line) => context.measureText(line).width);
  const textWidth = Math.max(1, ...lineWidths);
  const boxLeft = layer.alignment === 'center'
    ? -textWidth / 2
    : layer.alignment === 'right'
      ? -textWidth
      : 0;
  const boxTop = -(lines.length * lineHeight) / 2;
  const hasBackground = layer.backgroundOpacity > 0;

  if (hasBackground) {
    context.fillStyle = colorWithOpacity(layer.backgroundColor, layer.backgroundOpacity);
    context.fillRect(
      boxLeft - padding,
      boxTop - padding,
      textWidth + padding * 2,
      lines.length * lineHeight + padding * 2,
    );
  }

  lines.forEach((line, index) => {
    const y = boxTop + lineHeight * (index + 0.5);
    if (layer.outlineWidth > 0) {
      context.lineWidth = layer.outlineWidth * scale;
      context.lineJoin = 'round';
      context.strokeStyle = layer.outlineColor;
      context.strokeText(line, 0, y);
    }
    context.fillStyle = layer.color;
    context.fillText(line, 0, y);
  });

  if (selected) {
    context.shadowColor = 'transparent';
    context.lineWidth = Math.max(1, 2 * scale);
    context.strokeStyle = '#fbbf24';
    context.setLineDash([6 * scale, 4 * scale]);
    context.strokeRect(
      boxLeft - padding,
      boxTop - padding,
      textWidth + padding * 2,
      lines.length * lineHeight + padding * 2,
    );
  }

  context.restore();
}

export function drawEditedPhoto(
  canvas: HTMLCanvasElement,
  source: HTMLImageElement,
  state: PhotoEditState,
  maxSide: number,
  selectedTextId?: string,
): { width: number; height: number } {
  const sourceWidth = source.naturalWidth || source.width;
  const sourceHeight = source.naturalHeight || source.height;
  const crop = getPhotoCrop(sourceWidth, sourceHeight, state);
  const dimensions = getPhotoOutputDimensions(crop, maxSide);
  const scale = dimensions.width / crop.width;

  canvas.width = dimensions.width;
  canvas.height = dimensions.height;

  const context = canvas.getContext('2d', { alpha: true });
  if (!context) throw new Error('تعذر تجهيز مساحة تحرير الصورة.');

  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  const filterSupported = 'filter' in context;
  if (filterSupported) context.filter = getFilterString(state);

  context.save();
  context.scale(scale, scale);
  context.translate(-crop.x, -crop.y);

  const rotation = ((state.rotation % 360) + 360) % 360;
  if (rotation === 90) {
    context.translate(sourceHeight, 0);
    context.rotate(Math.PI / 2);
  } else if (rotation === 180) {
    context.translate(sourceWidth, sourceHeight);
    context.rotate(Math.PI);
  } else if (rotation === 270) {
    context.translate(0, sourceWidth);
    context.rotate(-Math.PI / 2);
  }

  context.drawImage(source, 0, 0, sourceWidth, sourceHeight);
  context.restore();
  context.filter = 'none';

  if (!filterSupported) {
    applyFallbackAdjustments(context, dimensions.width, dimensions.height, state);
  }

  const textScale = dimensions.width / 1080;
  state.textLayers.forEach((layer) => {
    drawTextLayer(
      context,
      layer,
      dimensions.width,
      dimensions.height,
      textScale,
      layer.id === selectedTextId,
    );
  });

  return dimensions;
}

export function getEditedImageFileDetails(
  originalName: string,
  blobType: string,
): { fileName: string; mimeType: string } {
  const mimeType = blobType.startsWith('image/') ? blobType : 'image/png';
  const extension = mimeType === 'image/jpeg'
    ? 'jpg'
    : mimeType === 'image/webp'
      ? 'webp'
      : mimeType === 'image/png'
        ? 'png'
        : 'png';
  const baseName = originalName.replace(/\.[^/.]+$/, '').trim() || 'image';

  return {
    fileName: `${baseName}-edited.${extension}`,
    mimeType,
  };
}

export async function exportEditedPhoto(
  source: HTMLImageElement,
  originalFile: File,
  state: PhotoEditState,
): Promise<File> {
  const canvas = document.createElement('canvas');
  drawEditedPhoto(canvas, source, state, 2560);

  const preferredType = originalFile.type === 'image/jpeg' || originalFile.type === 'image/jpg'
    ? 'image/jpeg'
    : originalFile.type === 'image/webp'
      ? 'image/webp'
      : 'image/png';
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) => result ? resolve(result) : reject(new Error('تعذر تصدير الصورة المعدلة.')),
      preferredType,
      0.92,
    );
  });
  const details = getEditedImageFileDetails(originalFile.name, blob.type);
  let outputFile = new File([blob], details.fileName, {
    type: details.mimeType,
    lastModified: Date.now(),
  });

  if (outputFile.size > 24 * 1024 * 1024) {
    const { compressImage } = await import('../utils/compressImage');
    outputFile = await compressImage(outputFile);
    const compressedDetails = getEditedImageFileDetails(originalFile.name, outputFile.type);
    outputFile = new File([outputFile], compressedDetails.fileName, {
      type: compressedDetails.mimeType,
      lastModified: Date.now(),
    });
  }

  if (outputFile.size > 24 * 1024 * 1024) {
    throw new Error('حجم الصورة المعدلة أكبر من الحد المسموح للرفع. جرّب قصّها أو تصغيرها.');
  }

  return outputFile;
}
