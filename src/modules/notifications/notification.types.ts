export interface NotificationItem {
  id: string;
  userId?: string;
  title: string;
  subtitle?: string;
  message: string;
  category: 'ticket' | 'whatsapp' | 'waiver' | 'album' | 'reminder' | 'checkin' | 'community';
  timestamp: string;
  timeDisplay: string;
  read: boolean;
  actionScreen?: string;
  metadata?: Record<string, any>;
}
