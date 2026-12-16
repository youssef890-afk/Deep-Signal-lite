import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';
import { supabase } from './supabase';
import { isPushNotificationsEnabled } from './pushNotificationConfig';

const registrationsInFlight = new Map<string, Promise<string | null>>();

async function registerDevice(userId: string): Promise<string | null> {
  if (!isPushNotificationsEnabled(import.meta.env.VITE_ENABLE_PUSH_NOTIFICATIONS)) return null;
  if (!Capacitor.isNativePlatform()) return null;

  const platform = Capacitor.getPlatform();
  if (platform !== 'android' && platform !== 'ios') {
    throw new Error(`Push notifications are unsupported on platform "${platform}".`);
  }

  let permission = await PushNotifications.checkPermissions();
  if (permission.receive !== 'granted') {
    permission = await PushNotifications.requestPermissions();
  }
  if (permission.receive !== 'granted') return null;

  let registrationListener: PluginListenerHandle | undefined;
  let registrationErrorListener: PluginListenerHandle | undefined;
  let timeoutId: number | undefined;

  try {
    let resolveToken!: (token: string) => void;
    let rejectToken!: (error: Error) => void;
    const tokenPromise = new Promise<string>((resolve, reject) => {
      resolveToken = resolve;
      rejectToken = reject;
    });
    void tokenPromise.catch(() => {});

    registrationListener = await PushNotifications.addListener(
      'registration',
      (token) => resolveToken(token.value),
    );
    registrationErrorListener = await PushNotifications.addListener(
      'registrationError',
      (error) => rejectToken(new Error(error.error)),
    );
    timeoutId = window.setTimeout(
      () => rejectToken(new Error('Timed out while registering for push notifications.')),
      30_000,
    );

    const [, token] = await Promise.all([PushNotifications.register(), tokenPromise]);
    const { data: { user: authenticatedUser }, error: authError } = await supabase.auth.getUser();
    if (authError) throw new Error(`Could not verify the signed-in user: ${authError.message}`);
    if (authenticatedUser?.id !== userId) {
      throw new Error('The signed-in user changed before the push token could be saved.');
    }

    const { error } = await supabase.from('user_devices').upsert(
      { user_id: userId, fcm_token: token, platform },
      { onConflict: 'user_id,fcm_token' },
    );
    if (error) throw new Error(`Could not save the push notification token: ${error.message}`);
    return token;
  } finally {
    if (timeoutId !== undefined) window.clearTimeout(timeoutId);
    await Promise.all([
      registrationListener?.remove(),
      registrationErrorListener?.remove(),
    ]);
  }
}

export function registerPushNotifications(userId: string): Promise<string | null> {
  if (!isPushNotificationsEnabled(import.meta.env.VITE_ENABLE_PUSH_NOTIFICATIONS)) return Promise.resolve(null);
  if (!userId.trim()) return Promise.reject(new Error('A signed-in user is required.'));
  const inFlight = registrationsInFlight.get(userId);
  if (inFlight) return inFlight;

  const registration = registerDevice(userId).finally(() => {
    if (registrationsInFlight.get(userId) === registration) {
      registrationsInFlight.delete(userId);
    }
  });
  registrationsInFlight.set(userId, registration);
  return registration;
}

type SendPushToUserOptions = {
  userId: string;
  title: string;
  body: string;
  messageId: string;
};

export async function sendPushToUser({
  userId,
  title,
  body,
  messageId,
}: SendPushToUserOptions): Promise<void> {
  if (!isPushNotificationsEnabled(import.meta.env.VITE_ENABLE_PUSH_NOTIFICATIONS)) return;

  const sanitizedBody = [...body]
    .map((character) => {
      const code = character.charCodeAt(0);
      return code <= 0x1f || code === 0x7f ? ' ' : character;
    })
    .join('')
    .trim();
  const notificationBody = body === 'Voice message'
    ? body
    : [...sanitizedBody].slice(0, 160).join('');

  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError) throw new Error(`Could not verify the signed-in user: ${authError.message}`);
  if (!user) throw new Error('Sign in before sending a push notification.');

  const { error } = await supabase.functions.invoke('send-push-notification', {
    body: {
      user_id: userId,
      title,
      body: notificationBody,
      message_id: messageId,
    },
  });
  if (error) throw new Error(`Could not send push notification: ${error.message}`);
}
