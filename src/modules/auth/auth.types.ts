export type ActivityType =
  | 'Running'
  | 'Walking'
  | 'Cycling'
  | 'Trail Running'
  | 'Trekking'
  | 'Yoga'
  | 'Strength'
  | 'Swimming'
  | 'HIIT'
  | 'Pickleball'
  | 'Dance'
  | 'Climbing'
  | 'Football'
  | 'Hiking'
  | 'Triathlon';

export type UserRole = 'attendee' | 'organiser';

export interface UserLocation {
  address: string;
  city: string;
  neighborhood?: string;
  coordinates?: {
    latitude: number;
    longitude: number;
  };
  isCurrentLocation: boolean;
}

export interface UserRecord {
  id: string;
  name: string;
  phone?: string;
  email?: string;
  avatarUrl?: string;
  activityInterests: ActivityType[];
  defaultNameVisibility: boolean;
  role: UserRole;
  createdAt: string;
  updatedAt: string;
  location?: UserLocation;
}

export interface RequestOtpDto {
  contact: string; // phone or email
  type: 'phone' | 'email';
}

export interface VerifyOtpDto {
  contact: string;
  type: 'phone' | 'email';
  otp: string;
  name?: string;
  role?: UserRole;
  interests?: ActivityType[];
}

export interface RefreshTokenDto {
  refreshToken: string;
}

export interface UpdateProfileDto {
  name?: string;
  avatarUrl?: string;
  activityInterests?: ActivityType[];
  defaultNameVisibility?: boolean;
  role?: UserRole;
  location?: UserLocation;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  expiresIn: string;
}

export interface AuthResponse {
  user: UserRecord;
  tokens: AuthTokens;
  isNewUser: boolean;
  hostPortal?: any;
}

export interface OtpSession {
  hashedOtp: string;
  salt: string;
  expiresAt: number; // unix timestamp in ms
  attempts: number;
  lastSentAt: number;
}
