import { NotificationItem } from './notification.types';

const INITIAL_NOTIFICATIONS: NotificationItem[] = [
  {
    id: 'notif_wa_pass',
    title: '💬 WHATSAPP PASS DISPATCHED',
    subtitle: 'Verified pass & safety details sent from Alt Crew Official',
    message: 'Your official ticket pass and pre-verified safety waiver details were delivered via Alt Crew Official WhatsApp to your registered mobile.',
    category: 'whatsapp',
    timestamp: new Date(Date.now() - 1000 * 60 * 12).toISOString(),
    timeDisplay: '12m ago',
    read: false,
    actionScreen: '10_youre_in',
    metadata: {
      phone: '+91 95152 33587',
      ticketId: 'ALT-TK-20413',
    },
  },
  {
    id: 'notif_ticket_confirmed',
    title: '⚡ SPOT CONFIRMED · SUNDAY LONG RUN',
    subtitle: 'Ticket Pass #ALT-TK-20413 · Fast & Spicy Pace Group',
    message: 'Your spot is locked in for Sunday, 11 Oct at 06:00 AM. Meeting point: Cubbon Park Bandstand, Bengaluru.',
    category: 'ticket',
    timestamp: new Date(Date.now() - 1000 * 60 * 15).toISOString(),
    timeDisplay: '15m ago',
    read: false,
    actionScreen: '12_my_tickets',
    metadata: {
      ticketId: 'ALT-TK-20413',
      eventId: 'evt_sunday_long_run',
    },
  },
  {
    id: 'notif_waiver_verified',
    title: '🛡️ WAIVER SIGNED & PRE-VERIFIED',
    subtitle: 'Legal liability waiver v3.0 certified · No gate signing needed',
    message: 'Your non-repudiation digital seal was sealed with SHA-256 integrity. Gate check-in is instantaneous.',
    category: 'waiver',
    timestamp: new Date(Date.now() - 1000 * 60 * 20).toISOString(),
    timeDisplay: '20m ago',
    read: false,
    actionScreen: 'smart_waiver',
    metadata: {
      waiverVersion: '3.0',
    },
  },
  {
    id: 'notif_album_ready',
    title: '📸 FLASH ALBUM IS READY (12 PHOTOS)',
    subtitle: 'Official race & pace pack photos are live in the Vault',
    message: 'Host and media volunteers published high-res photos. Available for high-res download for the next 24 hours.',
    category: 'album',
    timestamp: new Date(Date.now() - 1000 * 60 * 60 * 3).toISOString(),
    timeDisplay: '3h ago',
    read: true,
    actionScreen: '14_flash_album',
    metadata: {
      eventId: 'evt_sunday_long_run',
    },
  },
  {
    id: 'notif_event_reminder',
    title: '⏰ TOMORROW, 06:00 AM · SESSION REMINDER',
    subtitle: 'Sunday Long Run starts at 6:00 AM · Hydrate well',
    message: 'Cubbon Park Bandstand, Bengaluru. Look for the orange Alt Crew banner near the pavilion.',
    category: 'reminder',
    timestamp: new Date(Date.now() - 1000 * 60 * 60 * 8).toISOString(),
    timeDisplay: '8h ago',
    read: true,
    actionScreen: '06_event_details',
  },
];

class NotificationService {
  private notifications: NotificationItem[] = [...INITIAL_NOTIFICATIONS];

  getNotifications(userId?: string): NotificationItem[] {
    if (!userId) return [...this.notifications];
    return this.notifications.filter((n) => !n.userId || n.userId === userId);
  }

  addNotification(item: Partial<NotificationItem>): NotificationItem {
    const newNotif: NotificationItem = {
      id: item.id || `notif_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
      title: item.title || 'NEW NOTIFICATION',
      subtitle: item.subtitle,
      message: item.message || '',
      category: item.category || 'reminder',
      timestamp: item.timestamp || new Date().toISOString(),
      timeDisplay: item.timeDisplay || 'Just now',
      read: item.read ?? false,
      actionScreen: item.actionScreen,
      metadata: item.metadata,
      userId: item.userId,
    };

    this.notifications = [newNotif, ...this.notifications.filter((n) => n.id !== newNotif.id)];

    // Log dispatch (WhatsApp handled by frontend deep links, no server-side API calls)
    console.log(`[NOTIFICATION] New: ${newNotif.title} → ${newNotif.metadata?.phone || 'in-app'}`);

    return newNotif;
  }

  markAsRead(id: string): boolean {
    const target = this.notifications.find((n) => n.id === id);
    if (target) {
      target.read = true;
      return true;
    }
    return false;
  }

  markAllAsRead(userId?: string): void {
    this.notifications.forEach((n) => {
      if (!userId || !n.userId || n.userId === userId) {
        n.read = true;
      }
    });
  }
}

export const notificationService = new NotificationService();
