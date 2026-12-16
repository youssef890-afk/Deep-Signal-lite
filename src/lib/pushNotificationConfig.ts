export function isPushNotificationsEnabled(flag: string | undefined): boolean {
  return flag === 'true';
}

export function shouldStartPushNotificationBootstrap(
  flag: string | undefined,
  userId: string | undefined,
  isNativePlatform: boolean,
): boolean {
  return isPushNotificationsEnabled(flag)
    && Boolean(userId?.trim())
    && isNativePlatform;
}
