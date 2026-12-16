import type { AudioHTMLAttributes, ImgHTMLAttributes, VideoHTMLAttributes } from 'react';
import { useSignedMediaUrl } from '@/lib/storageMedia';

type Props = Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'> & {
  src?: string | null;
};

export default function SignedMediaImage({ src, ...imageProps }: Props) {
  const media = useSignedMediaUrl(src);
  if (!media.url) return null;
  return <img {...imageProps} src={media.url} />;
}

type VideoProps = Omit<VideoHTMLAttributes<HTMLVideoElement>, 'src'> & {
  src?: string | null;
};

export function SignedMediaVideo({ src, ...videoProps }: VideoProps) {
  const media = useSignedMediaUrl(src);
  if (!media.url) return null;
  return <video {...videoProps} src={media.url} />;
}

type AudioProps = Omit<AudioHTMLAttributes<HTMLAudioElement>, 'src'> & {
  src?: string | null;
};

export function SignedMediaAudio({ src, ...audioProps }: AudioProps) {
  const media = useSignedMediaUrl(src);
  if (!media.url) return null;
  return <audio {...audioProps} src={media.url} />;
}
