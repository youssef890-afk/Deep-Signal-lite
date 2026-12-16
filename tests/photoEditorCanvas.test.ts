import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_PHOTO_EDIT_STATE,
  drawEditedPhoto,
  getEditedImageFileDetails,
  getPhotoCrop,
  getPhotoOutputDimensions,
  recordPhotoEdit,
  redoPhotoEdit,
  undoPhotoEdit,
  type PhotoEditState,
} from '../src/components/photoEditorCanvas.ts';
import {
  getFinalImageFiles,
  getNextPhotoEditorIndex,
  getPhotoEditorStageAfterCancel,
  getPhotoEditorStageAfterApply,
} from '../src/components/photoEditorWorkflow.ts';

function makeCanvas() {
  const drawnText: string[] = [];
  const context = {
    filter: 'none',
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low',
    save() {},
    restore() {},
    scale() {},
    translate() {},
    rotate() {},
    drawImage() {},
    measureText(text: string) {
      return { width: text.length * 12 };
    },
    fillText(text: string) {
      drawnText.push(text);
    },
    strokeText() {},
    fillRect() {},
    strokeRect() {},
    setLineDash() {},
  };
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => context,
  };
  return { canvas, context, drawnText };
}

test('computes a positioned 4:5 crop and rotated original dimensions', () => {
  const crop = getPhotoCrop(1600, 900, {
    aspectRatio: '4:5',
    rotation: 0,
    cropX: 0.25,
    cropY: 0.5,
  });
  assert.equal(crop.width, 720);
  assert.equal(crop.height, 900);
  assert.equal(crop.x, 220);

  const rotated = getPhotoCrop(1600, 900, {
    aspectRatio: 'original',
    rotation: 90,
    cropX: 0.5,
    cropY: 0.5,
  });
  assert.deepEqual(rotated, { x: 0, y: 0, width: 900, height: 1600 });
});

test('limits exported canvas dimensions without changing the crop ratio', () => {
  assert.deepEqual(
    getPhotoOutputDimensions({ x: 0, y: 0, width: 6000, height: 4000 }, 2560),
    { width: 2560, height: 1707 },
  );
});

test('renders a cropped image and Arabic overlay on the preview canvas', () => {
  const { canvas, context, drawnText } = makeCanvas();
  const state: PhotoEditState = {
    ...DEFAULT_PHOTO_EDIT_STATE,
    aspectRatio: '1:1',
    textLayers: [{
      id: 'arabic',
      text: 'مرحبا',
      x: 0.5,
      y: 0.5,
      fontFamily: 'sans-serif',
      fontSize: 48,
      fontWeight: 700,
      color: '#ffffff',
      backgroundColor: '#000000',
      backgroundOpacity: 0.3,
      outlineColor: '#000000',
      outlineWidth: 0,
      shadow: false,
      alignment: 'center',
      rotation: 0,
    }],
  };

  const dimensions = drawEditedPhoto(canvas as HTMLCanvasElement, {
    naturalWidth: 1600,
    naturalHeight: 900,
  } as HTMLImageElement, state, 1200, 'arabic');

  assert.deepEqual(dimensions, { width: 900, height: 900 });
  assert.equal(canvas.width, 900);
  assert.equal(canvas.height, 900);
  assert.deepEqual(drawnText, ['مرحبا']);
  assert.equal(context.direction, 'rtl');
});

test('uses the output MIME type to create a matching edited filename', () => {
  assert.deepEqual(getEditedImageFileDetails('صورة الأصلية.jpeg', 'image/jpeg'), {
    fileName: 'صورة الأصلية-edited.jpg',
    mimeType: 'image/jpeg',
  });
  assert.deepEqual(getEditedImageFileDetails('photo.heic', 'image/png'), {
    fileName: 'photo-edited.png',
    mimeType: 'image/png',
  });
});

test('undo and redo restore immutable editor snapshots', () => {
  const initial = { ...DEFAULT_PHOTO_EDIT_STATE };
  const changed = { ...DEFAULT_PHOTO_EDIT_STATE, brightness: 24 };
  const history = recordPhotoEdit({ past: [], future: [] }, initial);
  const undone = undoPhotoEdit(history, changed);

  assert.ok(undone);
  assert.equal(undone.state.brightness, 0);
  assert.equal(undone.history.future[0].brightness, 24);

  const redone = redoPhotoEdit(undone.history, undone.state);
  assert.ok(redone);
  assert.equal(redone.state.brightness, 24);
  assert.equal(undoPhotoEdit({ past: [], future: [] }, initial), null);
});

test('processes multi-image edit queues independently and returns to the right step', () => {
  assert.equal(getNextPhotoEditorIndex(0, 3, true), 1);
  assert.equal(getNextPhotoEditorIndex(2, 3, true), null);
  assert.equal(getNextPhotoEditorIndex(0, 3, false), null);
  assert.equal(getPhotoEditorStageAfterApply(true, 'caption'), 'review');
  assert.equal(getPhotoEditorStageAfterApply(false, 'caption'), 'caption');
  assert.equal(getPhotoEditorStageAfterCancel(true, 'caption'), 'review');
  assert.equal(getPhotoEditorStageAfterCancel(false, 'caption'), 'caption');
});

test('publishes the confirmed edit at each index without mutating original selections', () => {
  const firstOriginal = { name: 'first.jpg' } as File;
  const secondOriginal = { name: 'second.jpg' } as File;
  const firstEdit = { name: 'first-edited.jpg' } as File;
  const result = getFinalImageFiles([firstOriginal, secondOriginal], [firstEdit, null]);

  assert.deepEqual(result, [firstEdit, secondOriginal]);
  assert.equal(firstOriginal.name, 'first.jpg');
  assert.equal(secondOriginal.name, 'second.jpg');
});
