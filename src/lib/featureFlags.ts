export interface AppFeatureFlags {
  games: boolean;
  lite: boolean;
  voiceRooms: boolean;
  jokalAI: boolean;
  avatarStudio: boolean;
  creatorTools: boolean;
  productivityTools: boolean;
  gameCreationStudio: boolean;
  aiVoiceGeneration: boolean;
  aiVideoGeneration: boolean;
  liteSettings: boolean;
}

type FeatureRoute = 'games' | 'jokalAI' | 'avatarStudio';

const featureRoutes: Record<FeatureRoute, readonly string[]> = {
  games: ['/games'],
  jokalAI: ['/jokal'],
  avatarStudio: ['/avatar-studio'],
};

export function getAppFeatureFlags(flavor: string | undefined): AppFeatureFlags {
  if (flavor === undefined || flavor === 'lite') {
    return {
      games: false,
      lite: true,
      voiceRooms: true,
      jokalAI: true,
      avatarStudio: false,
      creatorTools: false,
      productivityTools: false,
      gameCreationStudio: false,
      aiVoiceGeneration: true,
      aiVideoGeneration: false,
      liteSettings: true,
    };
  }

  if (flavor === 'max') {
    return {
      games: true,
      lite: false,
      voiceRooms: true,
      jokalAI: true,
      avatarStudio: true,
      creatorTools: true,
      productivityTools: false,
      gameCreationStudio: false,
      aiVoiceGeneration: true,
      aiVideoGeneration: false,
      liteSettings: true,
    };
  }

  throw new Error(`Unsupported VITE_APP_FLAVOR "${flavor}". Use "lite" or "max".`);
}

export function isFeatureRouteEnabled(pathname: string, features: AppFeatureFlags): boolean {
  for (const feature of Object.keys(featureRoutes) as FeatureRoute[]) {
    const matchesFeatureRoute = featureRoutes[feature].some(
      (route) => pathname === route || pathname.startsWith(`${route}/`),
    );
    if (matchesFeatureRoute) return features[feature];
  }

  return true;
}
