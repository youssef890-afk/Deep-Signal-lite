import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  FileText,
  Image as ImageIcon,
  Video,
  Music2,
  ArrowLeft,
  Send,
  Loader2,
  Plus,
  Trash2,
  Check,
} from 'lucide-react';

import { supabase } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import SmartPostAssistant from '@/components/SmartPostAssistant';
import { useModalScrollLock } from '@/hooks/useModalLayer';
import { directionForLanguage, getStoredLanguage, translate } from '@/lib/i18n';
import { appFeatures } from '@/lib/appFeatures';
import { compressImage } from '@/utils/compressImage';
import PhotoEditor from '@/components/PhotoEditor';
import {
  getFinalImageFiles,
  getNextPhotoEditorIndex,
  getPhotoEditorStageAfterCancel,
  getPhotoEditorStageAfterApply,
  type PhotoEditorReturnStage,
} from '@/components/photoEditorWorkflow';
import {
  getPostMediaUploadErrorMessage,
  MAX_POST_MEDIA_BYTES,
  MediaFileValidationError,
  preparePostMediaFile,
  retryPostStorageUpload,
  type PostMediaKind,
} from '@/lib/postMediaUpload';

type ContentType = 'none' | 'text' | 'image' | 'video' | 'audio';

type VideoType = 'reel' | 'video';
type ImageStage = 'select' | 'editing' | 'review' | 'caption';
interface UploadedPostMedia {
  path: string;
  url: string;
}

function createMediaUploadId(): string {
  return globalThis.crypto?.randomUUID?.()
    ?? `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

async function prepareImageForPostUpload(file: File): Promise<File> {
  const normalized = await preparePostMediaFile(file, 'image', { maxBytes: null });
  if (normalized.size <= MAX_POST_MEDIA_BYTES) {
    return preparePostMediaFile(normalized, 'image');
  }

  if (!['image/jpeg', 'image/png', 'image/webp'].includes(normalized.type)) {
    throw new MediaFileValidationError('الصورة أكبر من حد التخزين، ولا يمكن ضغط هذه الصيغة بأمان داخل التطبيق.');
  }

  let compressed: File;
  try {
    compressed = await compressImage(normalized);
  } catch {
    throw new MediaFileValidationError('تعذر ضغط الصورة الكبيرة على هذا الجهاز. احتفظنا بالملف؛ اختر نسخة أصغر وحاول مجدداً.');
  }
  if (compressed.size >= normalized.size) {
    throw new MediaFileValidationError('تعذر تقليل حجم الصورة بما يكفي. اختر نسخة أصغر وحاول مجدداً.');
  }
  return preparePostMediaFile(compressed, 'image');
}

interface CreatePostModalProps {
  isOpen: boolean;
  onClose: () => void;
  onPostCreated?: () => void;
}

interface TextBackground {
  id: string;
  className: string;
  previewClass: string;
  label: string;
}

const TEXT_BACKGROUNDS: TextBackground[] = [
  {
    id: 'sunset',
    className: 'bg-gradient-to-br from-accent via-accent to-orange-400',
    previewClass: 'bg-gradient-to-br from-accent via-accent to-orange-400',
    label: 'غروب',
  },
  {
    id: 'purple',
    className: 'bg-gradient-to-br from-purple-600 via-fuchsia-500 to-accent',
    previewClass: 'bg-gradient-to-br from-purple-600 via-fuchsia-500 to-accent',
    label: 'بنفسجي',
  },
  {
    id: 'ocean',
    className: 'bg-gradient-to-br from-cyan-500 via-blue-600 to-indigo-700',
    previewClass: 'bg-gradient-to-br from-cyan-500 via-blue-600 to-indigo-700',
    label: 'بحر',
  },
  {
    id: 'fire',
    className: 'bg-gradient-to-br from-red-600 via-orange-500 to-yellow-400',
    previewClass: 'bg-gradient-to-br from-red-600 via-orange-500 to-yellow-400',
    label: 'نار',
  },
  {
    id: 'green',
    className: 'bg-gradient-to-br from-emerald-500 via-green-500 to-teal-700',
    previewClass: 'bg-gradient-to-br from-emerald-500 via-green-500 to-teal-700',
    label: 'أخضر',
  },
  {
    id: 'dark',
    className: 'bg-gradient-to-br from-neutral-800 via-neutral-900 to-black',
    previewClass: 'bg-gradient-to-br from-neutral-800 via-neutral-900 to-black',
    label: 'داكن',
  },
];

export const CreatePostModal: React.FC<CreatePostModalProps> = ({
  isOpen,
  onClose,
  onPostCreated,
}) => {
  const { user } = useAuth();
  useModalScrollLock(isOpen);

  const [contentType, setContentType] =
    useState<ContentType>('none');

  const [videoType, setVideoType] =
    useState<VideoType>('reel');

  const [content, setContent] = useState('');

  const [selectedFiles, setSelectedFiles] =
    useState<File[]>([]);

  const [previewUrls, setPreviewUrls] =
    useState<string[]>([]);

  const [editedImageFiles, setEditedImageFiles] =
    useState<Array<File | null>>([]);

  const [imageStage, setImageStage] =
    useState<ImageStage>('select');

  const [editingImageIndex, setEditingImageIndex] =
    useState<number | null>(null);

  const [editorQueue, setEditorQueue] = useState(false);

  const [editorReturnStage, setEditorReturnStage] =
    useState<PhotoEditorReturnStage>('review');

  const [selectedBackground, setSelectedBackground] =
    useState('sunset');

  const [loading, setLoading] = useState(false);
  const [fileError, setFileError] = useState('');
  const [fileNotice, setFileNotice] = useState('');
  const [uploadError, setUploadError] = useState('');
  const [uploadStatus, setUploadStatus] = useState('');
  const [mediaPreviewError, setMediaPreviewError] = useState('');
  const [canRetryUpload, setCanRetryUpload] = useState(false);
  const [needsDuplicateConfirmation, setNeedsDuplicateConfirmation] = useState(false);
  const publishInFlightRef = useRef(false);
  const uploadPathByFileRef = useRef(new WeakMap<File, string>());
  const uploadedMediaByFileRef = useRef(new WeakMap<File, UploadedPostMedia>());

  const resetState = useCallback(() => {
    previewUrls.forEach((url) => {
      URL.revokeObjectURL(url);
    });

    setContentType('none');
    setVideoType('reel');
    setContent('');
    setSelectedFiles([]);
    setPreviewUrls([]);
    setEditedImageFiles([]);
    setImageStage('select');
    setEditingImageIndex(null);
    setEditorQueue(false);
    setEditorReturnStage('review');
    setSelectedBackground('sunset');
    setLoading(false);
    setFileError('');
    setFileNotice('');
    setUploadError('');
    setUploadStatus('');
    setMediaPreviewError('');
    setCanRetryUpload(false);
    setNeedsDuplicateConfirmation(false);
  }, [previewUrls]);

  const handlePhotoEditorCancel = useCallback(() => {
    setImageStage(getPhotoEditorStageAfterCancel(editorQueue, editorReturnStage));
    setEditingImageIndex(null);
    setEditorQueue(false);
  }, [editorQueue, editorReturnStage]);

  useEffect(() => {
    if (isOpen) return;

    setPreviewUrls((urls) => {
      urls.forEach((url) => URL.revokeObjectURL(url));
      return urls.length ? [] : urls;
    });
    setContentType((current) => current === 'none' ? current : 'none');
    setVideoType((current) => current === 'reel' ? current : 'reel');
    setContent((current) => current ? '' : current);
    setSelectedFiles((current) => current.length ? [] : current);
    setEditedImageFiles((current) => current.length ? [] : current);
    setImageStage((current) => current === 'select' ? current : 'select');
    setEditingImageIndex((current) => current === null ? current : null);
    setEditorQueue((current) => current ? false : current);
    setEditorReturnStage((current) => current === 'review' ? current : 'review');
    setSelectedBackground((current) => current === 'sunset' ? current : 'sunset');
    setLoading((current) => current ? false : current);
    setFileError((current) => current ? '' : current);
    setFileNotice((current) => current ? '' : current);
    setUploadError((current) => current ? '' : current);
    setUploadStatus((current) => current ? '' : current);
    setMediaPreviewError((current) => current ? '' : current);
    setCanRetryUpload((current) => current ? false : current);
    setNeedsDuplicateConfirmation((current) => current ? false : current);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || loading) return;
      event.preventDefault();

      if (imageStage === 'editing') {
        handlePhotoEditorCancel();
        return;
      }

      const hasDraft = content.trim().length > 0 || selectedFiles.length > 0 || contentType !== 'none';
      if (hasDraft && !window.confirm('هل تريد إغلاق إنشاء المنشور والتخلص من المسودة؟')) return;

      resetState();
      onClose();
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [content, contentType, handlePhotoEditorCancel, imageStage, isOpen, loading, onClose, resetState, selectedFiles]);

  function closeModal() {
    if (loading) return;

    const hasDraft = content.trim().length > 0 || selectedFiles.length > 0 || contentType !== 'none';
    if (hasDraft && !window.confirm('هل تريد إغلاق إنشاء المنشور والتخلص من المسودة؟')) return;

    resetState();
    onClose();
  }

  function handleSelectType(type: ContentType) {
    previewUrls.forEach((url) => URL.revokeObjectURL(url));
    setContentType(type);

    setSelectedFiles([]);
    setPreviewUrls([]);
    setEditedImageFiles([]);
    setImageStage('select');
    setEditingImageIndex(null);
    setEditorQueue(false);
    setFileError('');
    setFileNotice('');
    setUploadError('');
    setUploadStatus('');
    setMediaPreviewError('');
    setCanRetryUpload(false);
    setNeedsDuplicateConfirmation(false);

    if (type === 'text') {
      setSelectedBackground('sunset');
    }
  }

  async function handleFilesChange(
    event: React.ChangeEvent<HTMLInputElement>
  ) {
    const input = event.currentTarget;
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (files.length === 0 || loading) return;

    const kind: PostMediaKind | null = contentType === 'image'
      ? 'image'
      : contentType === 'video'
        ? 'video'
        : contentType === 'audio'
          ? 'audio'
          : null;
    if (!kind) return;

    const results = await Promise.all(files.map(async (file) => {
      try {
        const prepared = await preparePostMediaFile(file, kind, {
          maxBytes: kind === 'image' ? null : MAX_POST_MEDIA_BYTES,
        });
        return { file: prepared, error: null };
      } catch (error) {
        return { file: null, error: getPostMediaUploadErrorMessage(error) };
      }
    }));
    const validFiles = results.flatMap((result) => result.file ? [result.file] : []);
    const invalidNames = results.flatMap((result, index) => result.error ? [files[index].name] : []);
    const normalizedNames = results.flatMap((result, index) => (
      result.file
        && (result.file.name !== files[index].name || result.file.type !== files[index].type)
        ? [files[index].name]
        : []
    ));
    setFileNotice(
      normalizedNames.length
        ? `تم تحديد صيغة ${normalizedNames.length} ملف من محتواه. صُححت بيانات MIME/الامتداد فقط؛ لم يتم تحويل الملف.`
        : '',
    );
    if (invalidNames.length > 0) {
      const firstError = results.find((result) => result.error)?.error;
      setFileError(`${firstError}${invalidNames.length > 1 ? ` (عدد الملفات المرفوضة: ${invalidNames.length})` : ` (${invalidNames[0]})`}`);
    } else {
      setFileError('');
    }
    if (validFiles.length === 0) return;

    setUploadError('');
    setUploadStatus('');
    setMediaPreviewError('');
    setCanRetryUpload(false);
    setNeedsDuplicateConfirmation(false);
    const chosenFiles = kind === 'image' ? validFiles : validFiles.slice(0, 1);
    const urls = chosenFiles.map((file) => URL.createObjectURL(file));
    previewUrls.forEach((url) => URL.revokeObjectURL(url));

    setSelectedFiles(chosenFiles);
    setPreviewUrls(urls);

    if (kind === 'image') {
      setEditedImageFiles(chosenFiles.map(() => null));
      setImageStage('editing');
      setEditingImageIndex(0);
      setEditorQueue(true);
      setEditorReturnStage('review');
    } else {
      setEditedImageFiles([]);
    }
  }

  function removeImage(index: number) {
    const previewUrl = previewUrls[index];
    if (previewUrl) URL.revokeObjectURL(previewUrl);

    setSelectedFiles((prev) =>
      prev.filter((_, i) => i !== index)
    );

    setEditedImageFiles((prev) => prev.filter((_, i) => i !== index));
    setPreviewUrls((prev) => prev.filter((_, i) => i !== index));
    if (selectedFiles.length <= 1) setImageStage('select');
  }

  function handlePhotoEditorApply(file: File) {
    if (editingImageIndex === null) return;
    const index = editingImageIndex;
    const nextPreviewUrl = URL.createObjectURL(file);
    const previousPreviewUrl = previewUrls[index];
    if (previousPreviewUrl) URL.revokeObjectURL(previousPreviewUrl);

    setEditedImageFiles((current) => current.map((item, currentIndex) => currentIndex === index ? file : item));
    setPreviewUrls((current) => current.map((url, currentIndex) => currentIndex === index ? nextPreviewUrl : url));

    const nextIndex = getNextPhotoEditorIndex(index, selectedFiles.length, editorQueue);
    if (nextIndex !== null) {
      setEditingImageIndex(nextIndex);
      return;
    }

    setEditingImageIndex(null);
    setImageStage(getPhotoEditorStageAfterApply(editorQueue, editorReturnStage));
    setEditorQueue(false);
  }

  function openPhotoEditor(index: number, returnStage: PhotoEditorReturnStage) {
    setEditorQueue(false);
    setEditorReturnStage(returnStage);
    setEditingImageIndex(index);
    setImageStage('editing');
  }

  function handleImageBack() {
    if (imageStage === 'caption') {
      setImageStage('review');
      return;
    }
    if (imageStage === 'review') {
      setImageStage('select');
      return;
    }
    handleSelectType('none');
  }

  async function uploadFile(
    file: File,
    userId: string,
    onRetry: () => void,
  ): Promise<UploadedPostMedia> {
    const cachedMedia = uploadedMediaByFileRef.current.get(file);
    if (cachedMedia) return cachedMedia;

    let filePath = uploadPathByFileRef.current.get(file);
    if (!filePath) {
      const extension = file.name.split('.').pop()?.toLowerCase() || 'bin';
      filePath = `${userId}/${createMediaUploadId()}.${extension}`;
      uploadPathByFileRef.current.set(file, filePath);
    }

    const uploaded = await retryPostStorageUpload(async () => {
      const { data, error } = await supabase.storage.from('posts').upload(filePath, file, {
        cacheControl: '3600',
        contentType: file.type,
        upsert: true,
      });
      if (error) throw error;
      if (!data || data.path !== filePath) {
        throw new Error('Storage returned an unexpected uploaded file path.');
      }

      const { data: publicUrl } = supabase.storage.from('posts').getPublicUrl(filePath);
      if (!publicUrl.publicUrl) throw new Error('Storage did not return a media URL.');
      return { path: filePath, url: publicUrl.publicUrl };
    }, onRetry);
    uploadedMediaByFileRef.current.set(file, uploaded);
    return uploaded;
  }

  async function handlePublish() {
    if (!user) {
      alert('خاصك تكون مسجل الدخول أولاً.');
      return;
    }

    if (contentType === 'none') {
      alert('اختار نوع المحتوى أولاً.');
      return;
    }

    if (contentType === 'text') {
      if (!content.trim()) {
        alert('كتب شي نص قبل النشر.');
        return;
      }
    }

    if (contentType === 'image') {
      if (selectedFiles.length === 0) {
        alert('اختار صورة واحدة على الأقل.');
        return;
      }
    }

    if (contentType === 'video') {
      if (selectedFiles.length !== 1) {
        alert('اختار فيديو واحد.');
        return;
      }
    }

    if (contentType === 'audio' && selectedFiles.length !== 1) {
      alert('اختار ملفاً صوتياً واحداً.');
      return;
    }

    if (publishInFlightRef.current) return;
    publishInFlightRef.current = true;
    setLoading(true);
    setFileError('');
    setUploadError('');
    setCanRetryUpload(false);
    setNeedsDuplicateConfirmation(false);
    setUploadStatus('جارٍ التحقق من الملفات...');

    let publishStage: 'validating' | 'uploading' | 'saving' = 'validating';
    try {
      let publishImages: File[] = [];
      let publishSingleFile: File | null = null;
      try {
        if (contentType === 'image') {
          publishImages = await Promise.all(
            getFinalImageFiles(selectedFiles, editedImageFiles)
              .map(prepareImageForPostUpload),
          );
        } else if (contentType === 'video') {
          publishSingleFile = await preparePostMediaFile(selectedFiles[0], 'video');
        } else if (contentType === 'audio') {
          publishSingleFile = await preparePostMediaFile(selectedFiles[0], 'audio');
        }
      } catch (error) {
        setFileError(getPostMediaUploadErrorMessage(error));
        setUploadStatus('');
        return;
      }

      setFileError('');
      const imageUrls: string[] = [];
      let videoUrl: string | null = null;
      let audioUrl: string | null = null;

      if (contentType === 'text') {
        publishStage = 'saving';
        setUploadStatus('جارٍ حفظ المنشور...');
        const { error } = await supabase
          .from('posts')
          .insert({
            user_id: user.id,
            post_type: 'text',
            caption: content.trim(),
            background_style: selectedBackground,
            media_urls: [],
            image_url: null,
            video_url: null,
            video_type: null,
          });

        if (error) {
          throw new Error(
            `خطأ في حفظ المنشور: ${error.message}`
          );
        }
      }

      if (contentType === 'image') {
        publishStage = 'uploading';
        for (const [index, file] of publishImages.entries()) {
          setUploadStatus(`جارٍ رفع الصورة ${index + 1} من ${publishImages.length}...`);
          const uploaded = await uploadFile(file, user.id, () => {
            setUploadStatus(`انقطع رفع الصورة ${index + 1}؛ جارٍ إعادة المحاولة...`);
          });
          imageUrls.push(uploaded.url);
        }

        const firstImage = imageUrls[0] || null;

        publishStage = 'saving';
        setUploadStatus('تم رفع الصور. جارٍ حفظ المنشور...');
        const { error } = await supabase
          .from('posts')
          .insert({
            user_id: user.id,
            post_type: 'image',
            caption: content.trim() || null,
            background_style: null,
            media_urls: imageUrls,
            image_url: firstImage,
            video_url: null,
            video_type: null,
          });

        if (error) {
          throw new Error(
            `خطأ في حفظ الصور: ${error.message}`
          );
        }
      }

      if (contentType === 'video') {
        publishStage = 'uploading';
        setUploadStatus('جارٍ رفع الفيديو...');
        if (!publishSingleFile) throw new Error('لم يتم تحديد ملف الفيديو.');
        const uploaded = await uploadFile(publishSingleFile, user.id, () => {
          setUploadStatus('انقطع رفع الفيديو؛ جارٍ إعادة المحاولة...');
        });
        videoUrl = uploaded.url;

        const type =
          videoType === 'reel'
            ? 'reel'
            : 'video';

        publishStage = 'saving';
        setUploadStatus('تم رفع الفيديو. جارٍ حفظ المنشور...');
        const { error } = await supabase
          .from('posts')
          .insert({
            user_id: user.id,
            post_type: type,
            caption: content.trim() || null,
            background_style: null,
            media_urls: [videoUrl],
            image_url: null,
            video_url: videoUrl,
            video_type: videoType,
          });

        if (error) {
          throw new Error(
            `خطأ في حفظ الفيديو: ${error.message}`
          );
        }
      }

      if (contentType === 'audio') {
        publishStage = 'uploading';
        setUploadStatus('جارٍ رفع الملف الصوتي...');
        if (!publishSingleFile) throw new Error('لم يتم تحديد الملف الصوتي.');
        const uploaded = await uploadFile(publishSingleFile, user.id, () => {
          setUploadStatus('انقطع رفع الملف الصوتي؛ جارٍ إعادة المحاولة...');
        });
        audioUrl = uploaded.url;

        publishStage = 'saving';
        setUploadStatus('تم رفع الملف الصوتي. جارٍ حفظ المنشور...');
        const { error } = await supabase
          .from('posts')
          .insert({
            user_id: user.id,
            post_type: 'audio',
            caption: content.trim() || null,
            media_urls: [audioUrl],
            image_url: null,
            video_url: null,
            video_type: null,
          });

        if (error) throw new Error(`خطأ في حفظ الملف الصوتي: ${error.message}`);
      }

      alert('تم نشر المحتوى بنجاح 🎉');

      onPostCreated?.();

      resetState();
      onClose();
    } catch (error) {
      console.error('Create content error:', error);
      if (publishStage === 'uploading') {
        setUploadError(getPostMediaUploadErrorMessage(error));
        setCanRetryUpload(true);
      } else {
        const detail = error instanceof Error ? error.message : 'خطأ غير معروف';
        setNeedsDuplicateConfirmation(publishStage === 'saving');
        setUploadError(
          publishStage === 'saving'
            ? `تعذر تأكيد حفظ المنشور: ${detail}. بقيت الملفات المختارة محفوظة؛ تحقق من الموجز قبل إعادة المحاولة.`
            : detail,
        );
      }
    } finally {
      publishInFlightRef.current = false;
      setLoading(false);
      setUploadStatus('');
    }
  }

  function requestPublish() {
    if (
      needsDuplicateConfirmation
      && !window.confirm('قد يكون المنشور السابق قد حُفظ بالفعل. تحقق من الموجز أولاً؛ هل تريد المحاولة مرة أخرى؟')
    ) {
      return;
    }
    setNeedsDuplicateConfirmation(false);
    void handlePublish();
  }

  if (!isOpen) return null;

  return createPortal(
    <div
      role="presentation"
      dir={directionForLanguage(getStoredLanguage())}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeModal();
      }}
      className="fixed inset-0 z-[200] flex items-end justify-center bg-black/80 backdrop-blur-md sm:items-center"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="create-post-modal-title"
        onMouseDown={(event) => event.stopPropagation()}
        className="flex max-h-[85dvh] w-full flex-col overflow-hidden rounded-t-3xl border border-white/10 bg-neutral-950 text-white shadow-2xl sm:max-w-md sm:rounded-3xl"
      >

        {/* HEADER */}
        <div className="sticky top-0 z-20 shrink-0 border-b border-white/10 bg-neutral-950/95 px-5 py-4 backdrop-blur-md">

          <div className="flex items-center justify-between">

            <div className="flex items-center gap-3">

              {contentType !== 'none' && (
                <button
                  type="button"
                  onClick={() => contentType === 'image' ? handleImageBack() : handleSelectType('none')}
                  disabled={loading}
                  className="
                    w-9 h-9
                    rounded-full
                    bg-neutral-900
                    border border-white/10
                    flex items-center justify-center
                  "
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>
              )}

              <div>
                <h2 id="create-post-modal-title" className="text-lg font-bold">
                  {contentType === 'none'
                    ? 'إنشاء محتوى'
                    : contentType === 'text'
                    ? 'منشور نصي'
                    : contentType === 'image'
                    ? 'منشور صور'
                    : contentType === 'audio'
                    ? 'منشور صوتي'
                    : 'فيديو / Reels'}
                </h2>

                <p className="text-[11px] text-neutral-500">
                  شارك شيئاً مع مجتمع Deep-Signal
                </p>
              </div>

            </div>

            <button
              type="button"
              onClick={closeModal}
              disabled={loading}
              aria-label={translate(getStoredLanguage(), 'closeDialog')}
              className="
                w-9 h-9
                rounded-full
                bg-neutral-900
                border border-white/10
                flex items-center justify-center
              "
            >
              <X className="w-5 h-5" />
            </button>

          </div>
        </div>

        <div
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[env(safe-area-inset-bottom)]"
        >
        {(fileError || fileNotice || uploadError || uploadStatus || mediaPreviewError) && (
          <div className="space-y-2 px-5 pt-4" aria-live="polite">
            {fileError && <p role="alert" className="rounded-xl border border-rose-400/25 bg-rose-950/40 px-3 py-2 text-sm text-rose-200">{fileError}</p>}
            {fileNotice && <p role="status" className="rounded-xl border border-white/10 bg-neutral-900 px-3 py-2 text-sm text-white/75">{fileNotice}</p>}
            {mediaPreviewError && <p role="status" className="rounded-xl border border-amber-400/25 bg-amber-950/30 px-3 py-2 text-sm text-amber-100">{mediaPreviewError}</p>}
            {uploadError && (
              <div role="alert" className="rounded-xl border border-rose-400/25 bg-rose-950/40 px-3 py-3 text-sm text-rose-200">
                <p>{uploadError}</p>
                {canRetryUpload && (
                  <button type="button" onClick={requestPublish} disabled={loading} className="mt-2 rounded-lg bg-white/10 px-3 py-2 font-semibold text-white hover:bg-white/15 disabled:opacity-50">
                    إعادة محاولة الرفع
                  </button>
                )}
              </div>
            )}
            {uploadStatus && loading && <p role="status" className="rounded-xl border border-white/10 bg-neutral-900 px-3 py-2 text-sm text-white/75">{uploadStatus}</p>}
          </div>
        )}
        <div inert={loading} aria-busy={loading}>
        {/* TYPE SELECTOR */}
        {contentType === 'none' && (
          <div className="p-5">

            <p className="text-sm text-neutral-400 mb-4">
              اختار نوع المحتوى اللي بغيتي تنشر:
            </p>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">

              {/* TEXT */}
              <button
                type="button"
                onClick={() =>
                  handleSelectType('text')
                }
                className="
                  group
                  rounded-2xl
                  p-4
                  bg-neutral-900
                  border border-white/10
                  hover:border-[var(--accent)]/50
                  transition-all
                "
              >
                <div className="
                  w-12 h-12
                  mx-auto mb-3
                  rounded-2xl
                  bg-gradient-to-br
                  from-[var(--accent)]
                  to-[var(--accent)]
                  flex items-center justify-center
                ">
                  <FileText className="w-6 h-6" />
                </div>

                <span className="text-xs font-semibold">
                  منشور نصي
                </span>
              </button>

              {/* IMAGE */}
              <button
                type="button"
                onClick={() =>
                  handleSelectType('image')
                }
                className="
                  group
                  rounded-2xl
                  p-4
                  bg-neutral-900
                  border border-white/10
                  hover:border-[var(--accent)]/50
                  transition-all
                "
              >
                <div className="
                  w-12 h-12
                  mx-auto mb-3
                  rounded-2xl
                  bg-gradient-to-br
                  from-[var(--accent)]
                  to-[var(--accent)]
                  flex items-center justify-center
                ">
                  <ImageIcon className="w-6 h-6" />
                </div>

                <span className="text-xs font-semibold">
                  صور
                </span>
              </button>

              {/* VIDEO */}
              <button
                type="button"
                onClick={() =>
                  handleSelectType('video')
                }
                className="
                  group
                  rounded-2xl
                  p-4
                  bg-neutral-900
                  border border-white/10
                  hover:border-[var(--accent)]/50
                  transition-all
                "
              >
                <div className="
                  w-12 h-12
                  mx-auto mb-3
                  rounded-2xl
                  bg-gradient-to-br
                  from-[var(--accent)]
                  to-[var(--accent)]
                  flex items-center justify-center
                ">
                  <Video className="w-6 h-6" />
                </div>

                <span className="text-xs font-semibold">
                  فيديو
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleSelectType('audio')}
                className="group rounded-2xl border border-white/10 bg-neutral-900 p-4 transition-all hover:border-[var(--accent)]/50"
              >
                <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-[var(--accent)] to-[var(--accent)]">
                  <Music2 className="h-6 w-6" />
                </div>
                <span className="text-xs font-semibold">صوت / تلاوة</span>
              </button>

            </div>

          </div>
        )}

        {/* TEXT POST */}
        {contentType === 'text' && (
          <div className="p-5 space-y-5">

            {/* LIVE PREVIEW */}
            <div
              className={`
                ${TEXT_BACKGROUNDS.find(
                  (item) =>
                    item.id === selectedBackground
                )?.className || ''}
                min-h-[260px]
                rounded-3xl
                p-6
                flex items-center justify-center
                text-center
                shadow-xl
              `}
            >
              <p className="
                text-xl
                sm:text-2xl
                font-bold
                leading-relaxed
                break-words
              ">
                {content.trim()
                  ? content
                  : 'كتب هنا شنو بغيتي تقول...'}
              </p>
            </div>

            {/* TEXT */}
            <textarea
              value={content}
              onChange={(event) =>
                setContent(event.target.value)
              }
              placeholder="شنو كيدور فبالك؟"
              maxLength={500}
              className="
                w-full
                min-h-[120px]
                bg-neutral-900
                border border-white/10
                rounded-2xl
                p-4
                text-sm
                text-white
                placeholder:text-neutral-600
                resize-none
                focus:outline-none
                focus:border-[var(--accent)]/50
              "
            />

            {appFeatures.creatorTools && <SmartPostAssistant text={content} onApply={setContent} />}

            <div className="flex justify-between text-[11px] text-neutral-500">
              <span>
                اختار الخلفية
              </span>

              <span>
                {content.length}/500
              </span>
            </div>

            {/* BACKGROUNDS */}
            <div className="grid grid-cols-6 gap-2">

              {TEXT_BACKGROUNDS.map(
                (background) => (
                  <button
                    key={background.id}
                    type="button"
                    onClick={() =>
                      setSelectedBackground(
                        background.id
                      )
                    }
                    className={`
                      relative
                      h-12
                      rounded-xl
                      ${background.previewClass}
                      border-2
                      ${
                        selectedBackground ===
                        background.id
                          ? 'border-white'
                          : 'border-transparent'
                      }
                    `}
                    aria-label={
                      background.label
                    }
                  >
                    {selectedBackground ===
                      background.id && (
                      <Check className="
                        absolute
                        inset-0
                        m-auto
                        w-5 h-5
                      " />
                    )}
                  </button>
                )
              )}

            </div>

            <button
              type="button"
              onClick={requestPublish}
              disabled={loading}
              className="
                w-full
                py-3.5
                rounded-2xl
                bg-gradient-to-r
                from-[var(--accent)]
                via-[var(--accent)]
                to-[var(--accent)]
                font-bold
                flex
                items-center
                justify-center
                gap-2
                disabled:opacity-50
              "
            >
              {loading ? (
                <Loader2 className="
                  w-5 h-5
                  animate-spin
                " />
              ) : (
                <Send className="w-5 h-5" />
              )}

              نشر المنشور
            </button>

          </div>
        )}

        {/* IMAGE POST */}
        {contentType === 'image' && (
          <div className="p-5 space-y-5">
            {imageStage === 'select' && (
              <>
                <p className="text-sm text-white/65">اختار صورة واحدة أو عدة صور. سيتم تحرير كل صورة على حدة.</p>
                <label className="flex min-h-[150px] cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed border-white/20 bg-neutral-900 transition hover:border-[var(--accent)]/50">
                  <Plus className="mb-2 h-8 w-8 text-[var(--accent)]" />
                  <span className="text-sm font-semibold">{selectedFiles.length ? 'تغيير الصور' : 'اختيار الصور'}</span>
                  <span className="mt-1 text-[11px] text-neutral-500">يمكنك اختيار أكثر من صورة</span>
                  <input type="file" accept="image/*,.heic,.heif" multiple onChange={handleFilesChange} className="hidden" />
                </label>
                {selectedFiles.length > 0 && (
                  <>
                    <p className="text-xs text-white/55">تم اختيار {selectedFiles.length} صورة.</p>
                    <button type="button" onClick={() => { setImageStage('editing'); setEditingImageIndex(0); setEditorQueue(true); }} className="w-full rounded-2xl bg-amber-500 py-3.5 font-bold text-zinc-950 hover:bg-amber-400">
                      متابعة تحرير الصور
                    </button>
                  </>
                )}
              </>
            )}

            {imageStage === 'editing' && (
              <div className="grid min-h-40 place-items-center text-center text-sm text-white/60">
                <div><ImageIcon className="mx-auto mb-2 h-8 w-8 text-amber-300" />محرر الصورة مفتوح</div>
              </div>
            )}

            {imageStage === 'review' && (
              <>
                <div>
                  <h3 className="text-base font-bold">معاينة الصور النهائية</h3>
                  <p className="mt-1 text-xs text-white/50">راجع كل صورة قبل الانتقال إلى الوصف والنشر.</p>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  {previewUrls.map((url, index) => (
                    <div key={`${url}-${index}`} className="relative overflow-hidden rounded-2xl border border-white/10 bg-neutral-900">
                      <img
                        src={url}
                        alt={`معاينة الصورة ${index + 1}`}
                        onError={() => setMediaPreviewError(`تعذرت معاينة الصورة ${index + 1} بهذا الجهاز. قد لا يدعم WebView صيغة HEIC/HEIF؛ الملف الأصلي محفوظ ويمكن نشره دون تحويل.`)}
                        className="aspect-square w-full object-contain"
                      />
                      <span className="absolute bottom-2 left-2 rounded-lg bg-black/75 px-2 py-1 text-[10px]">{index + 1}/{selectedFiles.length}</span>
                      <div className="absolute right-2 top-2 flex gap-1">
                        <button type="button" onClick={() => openPhotoEditor(index, 'review')} aria-label={`تعديل الصورة ${index + 1}`} className="grid h-9 w-9 place-items-center rounded-full bg-black/75 text-white hover:bg-black">
                          <ImageIcon className="h-4 w-4" />
                        </button>
                        <button type="button" onClick={() => removeImage(index)} aria-label={`حذف الصورة ${index + 1}`} className="grid h-9 w-9 place-items-center rounded-full bg-black/75 text-white hover:bg-rose-900">
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
                <button type="button" onClick={() => setImageStage('caption')} disabled={!selectedFiles.length} className="w-full rounded-2xl bg-amber-500 py-3.5 font-bold text-zinc-950 hover:bg-amber-400 disabled:opacity-50">
                  التالي: إضافة الوصف
                </button>
              </>
            )}

            {imageStage === 'caption' && (
              <>
                <textarea
                  value={content}
                  onChange={(event) => setContent(event.target.value)}
                  placeholder="أضف وصفاً للصور..."
                  className="min-h-[100px] w-full resize-none rounded-2xl border border-white/10 bg-neutral-900 p-4 text-sm focus:border-[var(--accent)]/50 focus:outline-none"
                />
                <div className="grid grid-cols-3 gap-2">
                  {previewUrls.map((url, index) => (
                    <button key={`${url}-${index}`} type="button" onClick={() => openPhotoEditor(index, 'caption')} className="relative overflow-hidden rounded-xl border border-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400" aria-label={`تعديل الصورة ${index + 1}`}>
                      <img
                        src={url}
                        alt={`الصورة ${index + 1}`}
                        onError={() => setMediaPreviewError(`تعذرت معاينة الصورة ${index + 1} بهذا الجهاز. قد لا يدعم WebView صيغة HEIC/HEIF؛ الملف الأصلي محفوظ ويمكن نشره دون تحويل.`)}
                        className="aspect-square w-full object-cover"
                      />
                      <span className="absolute inset-x-0 bottom-0 bg-black/70 py-1 text-[10px]">تعديل {index + 1}</span>
                    </button>
                  ))}
                </div>
                <button type="button" onClick={() => setImageStage('review')} className="w-full rounded-xl border border-white/10 py-3 text-sm text-white/75 hover:bg-white/[0.05]">
                  الرجوع إلى معاينة الصور
                </button>
                <button
                  type="button"
                  onClick={requestPublish}
                  disabled={loading || selectedFiles.length === 0}
                  className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-[var(--accent)] via-[var(--accent)] to-[var(--accent)] py-3.5 font-bold text-white disabled:opacity-50"
                >
                  {loading ? <Loader2 className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5" />}
                  نشر الصور
                </button>
              </>
            )}

          </div>
        )}

        {/* VIDEO / REELS */}
        {contentType === 'video' && (
          <div className="p-5 space-y-5">

            {/* VIDEO TYPE */}
            <div>
              <p className="
                text-sm
                font-semibold
                mb-3
              ">
                نوع الفيديو
              </p>

              <div className="
                grid
                grid-cols-2
                gap-3
              ">

                <button
                  type="button"
                  onClick={() =>
                    setVideoType('reel')
                  }
                  className={`
                    p-4
                    rounded-2xl
                    border
                    ${
                      videoType === 'reel'
                        ? 'border-[var(--accent)] bg-[var(--accent)]/10'
                        : 'border-white/10 bg-neutral-900'
                    }
                  `}
                >
                  <div className="text-lg mb-1">
                    🎬
                  </div>

                  <div className="text-sm font-bold">
                    Reels
                  </div>

                  <div className="
                    text-[10px]
                    text-neutral-500
                    mt-1
                  ">
                    فيديو قصير
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setVideoType('video')
                  }
                  className={`
                    p-4
                    rounded-2xl
                    border
                    ${
                      videoType === 'video'
                        ? 'border-[var(--accent)] bg-[var(--accent)]/10'
                        : 'border-white/10 bg-neutral-900'
                    }
                  `}
                >
                  <div className="text-lg mb-1">
                    📹
                  </div>

                  <div className="text-sm font-bold">
                    فيديو عادي
                  </div>

                  <div className="
                    text-[10px]
                    text-neutral-500
                    mt-1
                  ">
                    منشور فيديو
                  </div>
                </button>

              </div>
            </div>

            {/* DESCRIPTION */}
            <textarea
              value={content}
              onChange={(event) =>
                setContent(event.target.value)
              }
              placeholder="أضف وصفاً للفيديو..."
              className="
                w-full
                min-h-[100px]
                bg-neutral-900
                border border-white/10
                rounded-2xl
                p-4
                text-sm
                resize-none
                focus:outline-none
                focus:border-[var(--accent)]/50
              "
            />

            {appFeatures.creatorTools && <SmartPostAssistant text={content} onApply={setContent} />}

            {/* VIDEO PREVIEW */}
            {previewUrls[0] && (
              <div className="
                rounded-2xl
                overflow-hidden
                bg-black
                border border-white/10
              ">
                <video
                  src={previewUrls[0]}
                  controls
                  onError={() => setMediaPreviewError('تعذرت معاينة هذا الفيديو على الجهاز. قد لا يدعم Android WebView الترميز الداخلي؛ لم نغيّر الملف. إذا لم يعمل بعد النشر، جرّب MP4 بترميز H.264.')}
                  className="
                    w-full
                    max-h-[420px]
                    object-contain
                  "
                />
              </div>
            )}

            {/* VIDEO PICKER */}
            <label className="
              flex
              flex-col
              items-center
              justify-center
              min-h-[120px]
              rounded-2xl
              border
              border-dashed
              border-white/20
              bg-neutral-900
              cursor-pointer
              hover:border-[var(--accent)]/50
              transition
            ">
              <Video className="
                w-8 h-8
                text-[var(--accent)]
                mb-2
              " />

              <span className="text-sm font-semibold">
                {selectedFiles.length
                  ? 'تغيير الفيديو'
                  : 'اختيار فيديو'}
              </span>

              <span className="
                text-[11px]
                text-neutral-500
                mt-1
              ">
                اختر فيديو من الهاتف
              </span>

              <input
                type="file"
                accept="video/*,.mov,.mp4,.3gp,.webm,.mkv"
                onChange={handleFilesChange}
                className="hidden"
              />
            </label>

            <button
              type="button"
              onClick={requestPublish}
              disabled={loading}
              className="
                w-full
                py-3.5
                rounded-2xl
                bg-gradient-to-r
                from-[var(--accent)]
                via-[var(--accent)]
                to-[var(--accent)]
                font-bold
                flex
                items-center
                justify-center
                gap-2
                disabled:opacity-50
              "
            >
              {loading ? (
                <Loader2 className="
                  w-5 h-5
                  animate-spin
                " />
              ) : (
                <Send className="w-5 h-5" />
              )}

              نشر {videoType === 'reel'
                ? 'Reels'
                : 'الفيديو'}
            </button>

          </div>
        )}

        {contentType === 'audio' && (
          <div className="space-y-5 p-5" dir="rtl">
            <textarea
              value={content}
              onChange={(event) => setContent(event.target.value)}
              placeholder="عنوان أو وصف اختياري للتسجيل الصوتي..."
              maxLength={500}
              className="min-h-[90px] w-full resize-none rounded-2xl border border-white/10 bg-neutral-900 p-4 text-sm text-white placeholder:text-neutral-500 focus:border-[var(--accent)]/50 focus:outline-none"
            />

            {previewUrls[0] && (
              <div className="rounded-2xl border border-[var(--accent)]/20 bg-neutral-900 p-4">
                <audio
                  src={previewUrls[0]}
                  controls
                  onError={() => setMediaPreviewError('تعذرت معاينة هذا الملف الصوتي على الجهاز. لم نغيّر الملف؛ اختر صيغة يدعمها المتصفح إذا لم يعمل بعد النشر.')}
                  className="w-full"
                />
                <p className="mt-2 truncate text-xs text-white/50">{selectedFiles[0]?.name}</p>
              </div>
            )}

            <label className="flex min-h-28 cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed border-white/20 bg-neutral-900 transition hover:border-[var(--accent)]/50">
              <Music2 className="mb-2 h-8 w-8 text-[var(--accent)]" />
              <span className="text-sm font-semibold">{selectedFiles.length ? 'تغيير الملف الصوتي' : 'اختيار ملف صوتي'}</span>
              <span className="mt-1 text-[11px] text-neutral-500">MP3 أو WAV أو أي صيغة صوت يدعمها المتصفح</span>
              <input type="file" accept="audio/*,.m4a,.mp3,.wav,.ogg,.aac,.webm" onChange={handleFilesChange} className="hidden" />
            </label>

            <button
              type="button"
              onClick={requestPublish}
              disabled={loading || selectedFiles.length !== 1}
              className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-[var(--accent)] to-[var(--accent)] py-3.5 font-bold text-white transition disabled:opacity-50"
            >
              {loading ? <Loader2 className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5" />}
              نشر التسجيل الصوتي
            </button>
          </div>
        )}

        </div>
        </div>
      </div>
      {contentType === 'image' && editingImageIndex !== null && selectedFiles[editingImageIndex] && (
        <PhotoEditor
          key={`${editingImageIndex}-${selectedFiles[editingImageIndex].lastModified}-${selectedFiles[editingImageIndex].name}`}
          file={editedImageFiles[editingImageIndex] ?? selectedFiles[editingImageIndex]}
          imageIndex={editingImageIndex}
          imageCount={selectedFiles.length}
          onApply={handlePhotoEditorApply}
          onCancel={handlePhotoEditorCancel}
        />
      )}
    </div>,
    document.body
  );
};
