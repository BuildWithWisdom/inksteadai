export type UserOnboardingState =
  | 'AWAITING_NAME'
  | 'AWAITING_STORE'
  | 'AWAITING_CATEGORY'
  | 'ACTIVE';

export interface UserAccount {
  phone: string;
  name?: string;
  state: UserOnboardingState;
  isRegistered: boolean;
  preferredStores?: string[];
  preferredBrands?: string[];
  preferredCategories?: string[];
  sizePreference?: string;
  location?: string;
  createdAt: number;
  lastActiveAt: number;
}

export interface ChatHistoryTurn {
  id?: number;
  phone: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
}
