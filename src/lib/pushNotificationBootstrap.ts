import { shouldStartPushNotificationBootstrap } from './pushNotificationConfig.ts';

type PushRegistrationModule = Pick<
  typeof import('./notifications'),
  'registerPushNotifications'
>;

type PushRegistrationLoader = () => Promise<PushRegistrationModule>;

export async function startPushNotificationBootstrap(
  flag: string | undefined,
  userId: string | undefined,
  isNativePlatform: boolean,
  loadModule: PushRegistrationLoader = () => import('./notifications'),
): Promise<string | null> {
  if (!shouldStartPushNotificationBootstrap(flag, userId, isNativePlatform) || !userId) return null;

  const { registerPushNotifications } = await loadModule();
  return registerPushNotifications(userId);
}
