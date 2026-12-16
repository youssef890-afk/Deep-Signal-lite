import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Check,
  Copy,
  Crop,
  RotateCw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Type,
  Undo2,
  Redo2,
  X,
} from 'lucide-react';
import {
  DEFAULT_PHOTO_EDIT_STATE,
  drawEditedPhoto,
  exportEditedPhoto,
  getPhotoCrop,
  recordPhotoEdit,
  redoPhotoEdit,
  undoPhotoEdit,
  type PhotoEditState,
  type PhotoEditHistory,
  type PhotoFilter,
  type PhotoTextLayer,
} from '@/components/photoEditorCanvas';

type EditorPanel = 'crop' | 'adjust' | 'filters' | 'text';

interface PhotoEditorProps {
  file: File;
  imageIndex: number;
  imageCount: number;
  onApply: (file: File) => void;
  onCancel: () => void;
}

interface DragSession {
  id: string;
  before: PhotoEditState;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
}

const FONT_OPTIONS = [
  { value: "'Noto Sans Arabic', Tahoma, sans-serif", label: 'Noto Sans Arabic' },
  { value: "Inter, 'Segoe UI', sans-serif", label: 'Inter' },
  { value: "Georgia, 'Noto Sans Arabic', serif", label: 'Georgia' },
  { value: "system-ui, 'Noto Sans Arabic', sans-serif", label: 'System' },
];

const FILTER_OPTIONS: Array<{ value: PhotoFilter; label: string; className: string }> = [
  { value: 'none', label: 'أصلي', className: 'bg-gradient-to-br from-neutral-600 to-neutral-900' },
  { value: 'mono', label: 'أبيض وأسود', className: 'bg-gradient-to-br from-neutral-100 to-neutral-700' },
  { value: 'warm', label: 'دافئ', className: 'bg-gradient-to-br from-orange-300 to-amber-900' },
  { value: 'cool', label: 'بارد', className: 'bg-gradient-to-br from-sky-300 to-blue-900' },
  { value: 'vintage', label: 'قديم', className: 'bg-gradient-to-br from-amber-200 to-stone-700' },
];

function cloneEditState(state: PhotoEditState): PhotoEditState {
  return { ...state, textLayers: state.textLayers.map((layer) => ({ ...layer })) };
}

function makeTextLayer(): PhotoTextLayer {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    text: 'اكتب هنا',
    x: 0.5,
    y: 0.5,
    fontFamily: FONT_OPTIONS[0].value,
    fontSize: 56,
    fontWeight: 700,
    color: '#ffffff',
    backgroundColor: '#000000',
    backgroundOpacity: 0.35,
    outlineColor: '#000000',
    outlineWidth: 0,
    shadow: true,
    alignment: 'center',
    rotation: 0,
  };
}

const controlClass = 'w-full accent-amber-400';
const selectClass = 'min-h-11 w-full rounded-xl border border-white/10 bg-neutral-900 px-3 text-sm text-white focus:outline-none focus:ring-2 focus:ring-amber-400';

export default function PhotoEditor({
  file,
  imageIndex,
  imageCount,
  onApply,
  onCancel,
}: PhotoEditorProps) {
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [loadError, setLoadError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [edit, setEdit] = useState<PhotoEditState>(() => cloneEditState(DEFAULT_PHOTO_EDIT_STATE));
  const [history, setHistory] = useState<PhotoEditHistory>({ past: [], future: [] });
  const [panel, setPanel] = useState<EditorPanel>('adjust');
  const [selectedTextId, setSelectedTextId] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const dragRef = useRef<DragSession | null>(null);

  useEffect(() => {
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onCancel();
    };
    window.addEventListener('keydown', cancelOnEscape, true);
    return () => window.removeEventListener('keydown', cancelOnEscape, true);
  }, [onCancel]);

  useEffect(() => {
    let active = true;
    const objectUrl = URL.createObjectURL(file);
    const nextImage = new Image();

    nextImage.onload = () => {
      if (!active) return;
      imageRef.current = nextImage;
      setImage(nextImage);
      setLoadError('');
    };
    nextImage.onerror = () => {
      if (active) setLoadError('تعذر فتح هذه الصورة. جرّب صيغة صورة أخرى.');
    };
    nextImage.src = objectUrl;

    return () => {
      active = false;
      nextImage.onload = null;
      nextImage.onerror = null;
      imageRef.current = null;
      URL.revokeObjectURL(objectUrl);
    };
  }, [file]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !image) return;
    try {
      drawEditedPhoto(canvas, image, edit, 1200, selectedTextId ?? undefined);
      setLoadError('');
    } catch (error) {
      console.error('Photo preview render failed:', error);
      setLoadError(error instanceof Error ? error.message : 'تعذر عرض معاينة الصورة.');
    }
  }, [edit, image, selectedTextId]);

  function commit(next: PhotoEditState) {
    setHistory((current) => recordPhotoEdit(current, edit));
    setEdit(next);
  }

  function undo() {
    const result = undoPhotoEdit(history, edit);
    if (!result) return;
    setHistory(result.history);
    setEdit(result.state);
  }

  function redo() {
    const result = redoPhotoEdit(history, edit);
    if (!result) return;
    setHistory(result.history);
    setEdit(result.state);
  }

  function resetEdits() {
    commit(cloneEditState(DEFAULT_PHOTO_EDIT_STATE));
    setSelectedTextId(null);
  }

  function updateTextLayer(id: string, changes: Partial<PhotoTextLayer>) {
    commit({
      ...edit,
      textLayers: edit.textLayers.map((layer) => layer.id === id ? { ...layer, ...changes } : layer),
    });
  }

  function getCanvasPoint(event: PointerEvent<HTMLCanvasElement>) {
    const canvas = event.currentTarget;
    const bounds = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - bounds.left) / bounds.width,
      y: (event.clientY - bounds.top) / bounds.height,
    };
  }

  function handleCanvasPointerDown(event: PointerEvent<HTMLCanvasElement>) {
    if (!edit.textLayers.length) return;
    const point = getCanvasPoint(event);
    const nearest = [...edit.textLayers].reverse().find((layer) => (
      Math.abs(layer.x - point.x) < 0.28 && Math.abs(layer.y - point.y) < 0.2
    ));
    if (!nearest) return;

    event.currentTarget.setPointerCapture(event.pointerId);
    setSelectedTextId(nearest.id);
    dragRef.current = {
      id: nearest.id,
      before: cloneEditState(edit),
      startX: point.x,
      startY: point.y,
      originX: nearest.x,
      originY: nearest.y,
    };
  }

  function handleCanvasPointerMove(event: React.PointerEvent<HTMLCanvasElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    const point = getCanvasPoint(event);
    const dx = point.x - drag.startX;
    const dy = point.y - drag.startY;
    setEdit((current) => ({
      ...current,
      textLayers: current.textLayers.map((layer) => layer.id === drag.id
        ? { ...layer, x: Math.min(1, Math.max(0, drag.originX + dx)), y: Math.min(1, Math.max(0, drag.originY + dy)) }
        : layer),
    }));
  }

  function finishCanvasDrag() {
    const drag = dragRef.current;
    if (!drag) return;
    const moved = edit.textLayers.some((layer) => {
      const before = drag.before.textLayers.find((item) => item.id === layer.id);
      return before && (before.x !== layer.x || before.y !== layer.y);
    });
    if (moved) {
      setHistory((current) => recordPhotoEdit(current, drag.before));
    }
    dragRef.current = null;
  }

  function addTextLayer() {
    const layer = makeTextLayer();
    commit({ ...edit, textLayers: [...edit.textLayers, layer] });
    setSelectedTextId(layer.id);
  }

  function duplicateTextLayer() {
    const selected = edit.textLayers.find((layer) => layer.id === selectedTextId);
    if (!selected) return;
    const copy = { ...selected, id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, x: Math.min(0.9, selected.x + 0.05), y: Math.min(0.9, selected.y + 0.05) };
    commit({ ...edit, textLayers: [...edit.textLayers, copy] });
    setSelectedTextId(copy.id);
  }

  function deleteTextLayer() {
    if (!selectedTextId) return;
    commit({ ...edit, textLayers: edit.textLayers.filter((layer) => layer.id !== selectedTextId) });
    setSelectedTextId(null);
  }

  async function applyEdits() {
    const source = imageRef.current;
    if (!source || exporting) return;
    setExporting(true);
    setLoadError('');
    try {
      await document.fonts?.ready;
      const result = await exportEditedPhoto(source, file, edit);
      onApply(result);
    } catch (error) {
      console.error('Photo export failed:', error);
      setLoadError(error instanceof Error ? error.message : 'تعذر تصدير الصورة المعدلة.');
    } finally {
      setExporting(false);
    }
  }

  const selectedLayer = edit.textLayers.find((layer) => layer.id === selectedTextId) ?? null;
  let cropAxis: 'horizontal' | 'vertical' | 'none' = 'none';
  if (image && edit.aspectRatio !== 'original') {
    const crop = getPhotoCrop(image.naturalWidth, image.naturalHeight, edit);
    const orientedWidth = Math.abs(edit.rotation % 180) === 90 ? image.naturalHeight : image.naturalWidth;
    const orientedHeight = Math.abs(edit.rotation % 180) === 90 ? image.naturalWidth : image.naturalHeight;
    if (crop.width < orientedWidth - 0.5) cropAxis = 'horizontal';
    else if (crop.height < orientedHeight - 0.5) cropAxis = 'vertical';
  }

  const updateAdjustment = (key: 'brightness' | 'contrast' | 'saturation' | 'exposure', value: number) => {
    commit({ ...edit, [key]: value });
  };

  const panelButtons: Array<{ id: EditorPanel; label: string; icon: ReactNode }> = [
    { id: 'crop', label: 'قص', icon: <Crop className="h-4 w-4" /> },
    { id: 'adjust', label: 'ضبط', icon: <SlidersHorizontal className="h-4 w-4" /> },
    { id: 'filters', label: 'فلاتر', icon: <Sparkles className="h-4 w-4" /> },
    { id: 'text', label: 'نص', icon: <Type className="h-4 w-4" /> },
  ];

  return createPortal(
    <div className="fixed inset-0 z-[260] flex h-[100dvh] flex-col bg-neutral-950 text-white" dir="rtl" role="dialog" aria-modal="true" aria-labelledby="photo-editor-title">
      <header className="flex min-h-16 shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-neutral-950/95 px-3 sm:px-5">
        <div className="flex min-w-0 items-center gap-2">
          <button type="button" onClick={onCancel} disabled={exporting} aria-label="إلغاء تحرير الصورة" className="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-white/75 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:opacity-50">
            <X className="h-5 w-5" />
          </button>
          <div className="min-w-0">
            <h2 id="photo-editor-title" className="truncate text-sm font-bold sm:text-base">تحرير الصورة</h2>
            <p className="text-[11px] text-white/50">الصورة {imageIndex + 1} من {imageCount}</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button type="button" onClick={undo} disabled={!history.past.length || exporting} aria-label="تراجع" className="grid h-10 w-10 place-items-center rounded-xl text-white/75 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:opacity-30">
            <Undo2 className="h-5 w-5" />
          </button>
          <button type="button" onClick={redo} disabled={!history.future.length || exporting} aria-label="إعادة" className="grid h-10 w-10 place-items-center rounded-xl text-white/75 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:opacity-30">
            <Redo2 className="h-5 w-5" />
          </button>
          <button type="button" onClick={() => void applyEdits()} disabled={!image || exporting} className="flex min-h-10 items-center gap-2 rounded-xl bg-amber-500 px-3 text-sm font-bold text-zinc-950 hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 disabled:opacity-50 sm:px-4">
            {exporting ? <span className="h-4 w-4 animate-spin rounded-full border-2 border-zinc-900/30 border-t-zinc-900" /> : <Check className="h-4 w-4" />}
            <span>{exporting ? 'جارٍ التصدير' : 'تطبيق الصورة'}</span>
          </button>
        </div>
      </header>

      <main className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <section className="grid min-h-[190px] flex-1 place-items-center overflow-hidden bg-black/50 p-3 sm:p-5" aria-label="معاينة الصورة">
          {loadError && !image ? (
            <p role="alert" className="max-w-sm text-center text-sm text-rose-300">{loadError}</p>
          ) : !image ? (
            <div className="h-8 w-8 animate-spin rounded-full border-2 border-white/20 border-t-amber-400" role="status" aria-label="جارٍ تحميل الصورة" />
          ) : (
            <canvas
              ref={canvasRef}
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={finishCanvasDrag}
              onPointerCancel={finishCanvasDrag}
              className="h-auto max-h-[43dvh] max-w-full touch-none object-contain shadow-2xl lg:max-h-[calc(100dvh-7rem)]"
              aria-label="اسحب طبقة النص لتحريكها"
            />
          )}
          {loadError && image && <p role="alert" className="absolute bottom-24 max-w-[90%] rounded-lg bg-rose-950/90 px-3 py-2 text-center text-xs text-rose-100">{loadError}</p>}
        </section>

        <aside className="flex max-h-[47dvh] min-h-0 shrink-0 flex-col border-t border-white/10 bg-neutral-950 lg:max-h-none lg:w-[360px] lg:border-l lg:border-t-0">
          <nav className="grid shrink-0 grid-cols-4 border-b border-white/10" aria-label="أدوات تحرير الصورة">
            {panelButtons.map((item) => (
              <button key={item.id} type="button" onClick={() => setPanel(item.id)} aria-pressed={panel === item.id} className={`flex min-h-12 flex-col items-center justify-center gap-1 text-[11px] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-400 ${panel === item.id ? 'text-amber-300' : 'text-white/55 hover:text-white'}`}>
                {item.icon}{item.label}
              </button>
            ))}
          </nav>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4 pb-[calc(env(safe-area-inset-bottom)+1rem)]">
            {panel === 'crop' && (
              <>
                <div>
                  <p className="mb-2 text-xs font-semibold text-white/70">نسبة الأبعاد</p>
                  <div className="grid grid-cols-4 gap-2">
                    {([
                      ['original', 'أصلية'],
                      ['1:1', '1:1'],
                      ['4:5', '4:5'],
                      ['16:9', '16:9'],
                    ] as const).map(([ratio, label]) => (
                      <button key={ratio} type="button" onClick={() => commit({ ...edit, aspectRatio: ratio })} aria-pressed={edit.aspectRatio === ratio} className={`min-h-10 rounded-lg border px-1 text-xs ${edit.aspectRatio === ratio ? 'border-amber-400 bg-amber-400/10 text-amber-200' : 'border-white/10 bg-white/[0.03] text-white/65'}`}>
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                {cropAxis === 'horizontal' && (
                  <>
                    <label className="block text-xs text-white/70">تحريك القص أفقياً
                      <input className={`${controlClass} mt-2`} type="range" min="0" max="100" value={Math.round(edit.cropX * 100)} onChange={(event) => commit({ ...edit, cropX: Number(event.target.value) / 100 })} />
                    </label>
                  </>
                )}
                {cropAxis === 'vertical' && (
                  <label className="block text-xs text-white/70">تحريك القص عمودياً
                    <input className={`${controlClass} mt-2`} type="range" min="0" max="100" value={Math.round(edit.cropY * 100)} onChange={(event) => commit({ ...edit, cropY: Number(event.target.value) / 100 })} />
                  </label>
                )}
                <button type="button" onClick={() => commit({ ...edit, rotation: (edit.rotation + 90) % 360 })} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-white/10 bg-white/[0.04] text-sm hover:bg-white/[0.08]">
                  <RotateCw className="h-4 w-4" /> تدوير 90°
                </button>
              </>
            )}

            {panel === 'adjust' && (
              <>
                {([
                  ['brightness', 'السطوع', -100, 100, 1],
                  ['contrast', 'التباين', -100, 100, 1],
                  ['saturation', 'التشبع', -100, 100, 1],
                  ['exposure', 'التعريض', -2, 2, 0.1],
                ] as const).map(([key, label, min, max, step]) => (
                  <label key={key} className="block text-xs text-white/70">
                    <span className="flex justify-between"><span>{label}</span><span className="text-white/45">{edit[key]}</span></span>
                    <input className={`${controlClass} mt-2`} type="range" min={min} max={max} step={step} value={edit[key]} onChange={(event) => updateAdjustment(key, Number(event.target.value))} />
                  </label>
                ))}
                <button type="button" onClick={resetEdits} className="min-h-10 w-full rounded-xl border border-white/10 text-xs text-white/70 hover:bg-white/[0.05]">إعادة ضبط كل التعديلات</button>
              </>
            )}

            {panel === 'filters' && (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-2">
                {FILTER_OPTIONS.map((option) => (
                  <button key={option.value} type="button" onClick={() => commit({ ...edit, filter: option.value })} aria-pressed={edit.filter === option.value} className={`overflow-hidden rounded-xl border text-right ${edit.filter === option.value ? 'border-amber-400' : 'border-white/10'}`}>
                    <span className={`block h-16 ${option.className}`} />
                    <span className="block px-3 py-2 text-xs text-white/80">{option.label}</span>
                  </button>
                ))}
                <button type="button" onClick={resetEdits} className="min-h-10 rounded-xl border border-white/10 text-xs text-white/70 hover:bg-white/[0.05]">إعادة الضبط</button>
              </div>
            )}

            {panel === 'text' && (
              <>
                <button type="button" onClick={addTextLayer} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-amber-500/15 text-sm font-semibold text-amber-200 hover:bg-amber-500/25">
                  <Type className="h-4 w-4" /> إضافة نص
                </button>

                {edit.textLayers.length > 0 && (
                  <div className="flex gap-2 overflow-x-auto pb-1">
                    {edit.textLayers.map((layer, index) => (
                      <button key={layer.id} type="button" onClick={() => setSelectedTextId(layer.id)} aria-pressed={layer.id === selectedTextId} className={`min-h-9 shrink-0 rounded-lg border px-3 text-xs ${layer.id === selectedTextId ? 'border-amber-400 text-amber-200' : 'border-white/10 text-white/60'}`}>
                        نص {index + 1}
                      </button>
                    ))}
                  </div>
                )}

                {selectedLayer && (
                  <>
                    <textarea value={selectedLayer.text} onChange={(event) => updateTextLayer(selectedLayer.id, { text: event.target.value })} maxLength={240} rows={2} dir="auto" className="min-h-20 w-full resize-y rounded-xl border border-white/10 bg-neutral-900 p-3 text-sm text-white focus:outline-none focus:ring-2 focus:ring-amber-400" aria-label="محتوى طبقة النص" />
                    <label className="block text-xs text-white/70">نوع الخط
                      <select className={`${selectClass} mt-2`} value={selectedLayer.fontFamily} onChange={(event) => updateTextLayer(selectedLayer.id, { fontFamily: event.target.value })}>
                        {FONT_OPTIONS.map((font) => <option key={font.value} value={font.value}>{font.label}</option>)}
                      </select>
                    </label>
                    <div className="grid grid-cols-2 gap-3">
                      <label className="text-xs text-white/70">حجم الخط
                        <input className={`${controlClass} mt-2`} type="range" min="16" max="112" value={selectedLayer.fontSize} onChange={(event) => updateTextLayer(selectedLayer.id, { fontSize: Number(event.target.value) })} />
                      </label>
                      <label className="text-xs text-white/70">سماكة الخط
                        <select className={`${selectClass} mt-2`} value={selectedLayer.fontWeight} onChange={(event) => updateTextLayer(selectedLayer.id, { fontWeight: Number(event.target.value) })}>
                          <option value="400">عادي</option><option value="600">متوسط</option><option value="700">عريض</option><option value="800">ثقيل</option>
                        </select>
                      </label>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <label className="flex min-h-11 items-center justify-between rounded-xl border border-white/10 bg-neutral-900 px-3 text-xs text-white/70">لون النص<input type="color" value={selectedLayer.color} onChange={(event) => updateTextLayer(selectedLayer.id, { color: event.target.value })} className="h-7 w-9 cursor-pointer rounded border-0 bg-transparent" /></label>
                      <label className="flex min-h-11 items-center justify-between rounded-xl border border-white/10 bg-neutral-900 px-3 text-xs text-white/70">الخلفية<input type="color" value={selectedLayer.backgroundColor} onChange={(event) => updateTextLayer(selectedLayer.id, { backgroundColor: event.target.value })} className="h-7 w-9 cursor-pointer rounded border-0 bg-transparent" /></label>
                    </div>
                    <label className="block text-xs text-white/70">شفافية الخلفية: {Math.round(selectedLayer.backgroundOpacity * 100)}%
                      <input className={`${controlClass} mt-2`} type="range" min="0" max="100" value={Math.round(selectedLayer.backgroundOpacity * 100)} onChange={(event) => updateTextLayer(selectedLayer.id, { backgroundOpacity: Number(event.target.value) / 100 })} />
                    </label>
                    <div className="grid grid-cols-2 gap-3">
                      <label className="flex min-h-11 items-center justify-between rounded-xl border border-white/10 bg-neutral-900 px-3 text-xs text-white/70">لون الحد<input type="color" value={selectedLayer.outlineColor} onChange={(event) => updateTextLayer(selectedLayer.id, { outlineColor: event.target.value })} className="h-7 w-9 cursor-pointer rounded border-0 bg-transparent" /></label>
                      <label className="text-xs text-white/70">سماكة الحد
                        <input className={`${controlClass} mt-2`} type="range" min="0" max="8" value={selectedLayer.outlineWidth} onChange={(event) => updateTextLayer(selectedLayer.id, { outlineWidth: Number(event.target.value) })} />
                      </label>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      {([
                        ['left', 'يسار', <AlignLeft className="h-4 w-4" />],
                        ['center', 'وسط', <AlignCenter className="h-4 w-4" />],
                        ['right', 'يمين', <AlignRight className="h-4 w-4" />],
                      ] as const).map(([alignment, label, icon]) => (
                        <button key={alignment} type="button" onClick={() => updateTextLayer(selectedLayer.id, { alignment })} aria-label={`محاذاة ${label}`} aria-pressed={selectedLayer.alignment === alignment} className={`grid min-h-10 place-items-center rounded-lg border ${selectedLayer.alignment === alignment ? 'border-amber-400 text-amber-200' : 'border-white/10 text-white/60'}`}>{icon}</button>
                      ))}
                    </div>
                    <label className="block text-xs text-white/70">تدوير النص: {selectedLayer.rotation}°
                      <input className={`${controlClass} mt-2`} type="range" min="-180" max="180" value={selectedLayer.rotation} onChange={(event) => updateTextLayer(selectedLayer.id, { rotation: Number(event.target.value) })} />
                    </label>
                    <label className="flex min-h-10 items-center gap-2 text-xs text-white/70">
                      <input type="checkbox" checked={selectedLayer.shadow} onChange={(event) => updateTextLayer(selectedLayer.id, { shadow: event.target.checked })} className="accent-amber-400" /> ظل للنص
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <button type="button" onClick={duplicateTextLayer} className="flex min-h-10 items-center justify-center gap-2 rounded-lg border border-white/10 text-xs text-white/75 hover:bg-white/[0.05]"><Copy className="h-4 w-4" />نسخ الطبقة</button>
                      <button type="button" onClick={deleteTextLayer} className="flex min-h-10 items-center justify-center gap-2 rounded-lg border border-rose-500/30 text-xs text-rose-200 hover:bg-rose-500/10"><Trash2 className="h-4 w-4" />حذف الطبقة</button>
                    </div>
                    <p className="text-[11px] text-white/40">اسحب النص داخل الصورة لتغيير موضعه.</p>
                  </>
                )}
              </>
            )}
          </div>
        </aside>
      </main>
    </div>,
    document.body,
  );
}
