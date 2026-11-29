export interface Profile {
  id: string;
  username: string;
  full_name: string | null;
  avatar_url: string | null;
  bio: string | null;
  created_at: string;
  cover_url?: string | null;
  display_id?: number | string | null;
}

export interface Post {
  id: string;
  user_id: string;
  image_url: string | null;
  caption: string | null;
  likes_count: number;
  created_at: string;
  video_url: string | null;
}

export interface Like {
  id: string;
  post_id: string;
  user_id: string;
  created_at: string;
}

export interface Follow {
  id: string;
  follower_id: string;
  following_id: string;
  created_at: string;
}

export interface Message {
  id: string;
  sender_id: string;
  receiver_id: string;
  content: string;
  created_at: string;
  read_at: string | null;
  message_type?: 'text' | 'audio';
  audio_url?: string | null;
  audio_duration_ms?: number | null;
}

export interface PostWithDetails extends Post {
  profile: Profile | null;
  likes: Like[];
  like_count: number;
  has_liked: boolean;
}

export interface Conversation {
  otherUser: Profile;
  lastMessage: Message | null;
  unreadCount: number;
}
