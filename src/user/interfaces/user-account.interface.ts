export type UserOnboardingState =
  | 'AWAITING_NAME'
  | 'AWAITING_PREFERENCES'
  | 'ACTIVE';

export interface UserAccount {
  phone: string;
  name?: string;
  state: UserOnboardingState;
  isRegistered: boolean;
  preferredBrands: string[];
  preferredCategories: string[];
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
