import type { MayaAnnouncementLanguage, NotificationRecord } from './types.js';

export interface MayaMultilingualAnnouncement {
  en: string;
  ta: string;
  tanglish: string;
  preferredLanguage: 'en' | 'ta' | 'tanglish';
  selectedText: string;
}

function getSafeItemName(n: NotificationRecord): string | null {
  const fromMeta = n.metadata?.item_name;
  if (typeof fromMeta === 'string' && fromMeta.trim()) return fromMeta.trim();
  return null;
}

export function buildMayaAnnouncement(
  n: NotificationRecord,
  preferredLang: MayaAnnouncementLanguage = 'auto',
  userLang?: string
): MayaMultilingualAnnouncement {
  const itemName = getSafeItemName(n);
  const daysLeft =
    n.metadata?.days_left !== undefined && n.metadata?.days_left !== null
      ? Number(n.metadata.days_left)
      : null;

  let en = `${n.title}. ${n.message}`.slice(0, 260);
  let ta = `${n.title}. ${n.message}`.slice(0, 260);
  let tanglish = `${n.title}. ${n.message}`.slice(0, 260);

  if (n.category === 'expiry' && itemName) {
    if (daysLeft !== null && daysLeft < 0) {
      const ago = Math.abs(daysLeft);
      en = `Heads up! Your ${itemName} expired ${ago} day${ago === 1 ? '' : 's'} ago. Please check and discard it safely.`;
      ta = `கவனம்! உங்களுடைய ${itemName} ${ago} நாட்களுக்கு முன்பு காலாவதியாகிவிட்டது. பாதுகாப்பாக சரிபார்க்கவும்.`;
      tanglish = `Hey! Ungal ${itemName} ${ago} day${ago === 1 ? '' : 's'} munnadi expire aagiduchu. Safe-ah check pannunga.`;
    } else if (daysLeft === 0) {
      en = `Hey! Your ${itemName} expires today. Would you like me to find a recipe to use it?`;
      ta = `உங்களுடைய ${itemName} இன்று காலாவதியாகிறது. அதைப் பயன்படுத்த ஒரு recipe கண்டுபிடிக்கட்டுமா?`;
      tanglish = `Hey! Ungal ${itemName} innaikku expire aaguthu. Athukku recipe suggest pannava?`;
    } else if (daysLeft === 1) {
      en = `Hey! Your ${itemName} expires tomorrow. Would you like me to find a recipe?`;
      ta = `உங்களுடைய ${itemName} நாளை காலாவதியாகிறது. அதைப் பயன்படுத்த ஒரு recipe கண்டுபிடிக்கட்டுமா?`;
      tanglish = `Hey! Ungal ${itemName} nalaikku expire aaguthu. Athukku recipe suggest pannava?`;
    } else if (daysLeft !== null) {
      en = `Friendly reminder: your ${itemName} expires in ${daysLeft} days.`;
      ta = `நினைவூட்டல்: உங்களுடைய ${itemName} ${daysLeft} நாட்களில் காலாவதியாகிறது.`;
      tanglish = `Reminder! Ungal ${itemName} ${daysLeft} days-la expire aaguthu.`;
    }
  } else if (n.category === 'medicine') {
    const label = itemName || n.title;
    en = `Medicine reminder: ${label}. Please check your Kitchen Mate schedule.`;
    ta = `மருந்து நினைவூட்டல்: ${label}. தயவுசெய்து சரிபார்க்கவும்.`;
    tanglish = `Medicine reminder! ${label}. Time-ku check pannunga.`;
  } else if (n.category === 'use_first') {
    en = `Use First reminder: ${n.title}.`;
    ta = `முதலில் பயன்படுத்துங்கள்: ${n.title}.`;
    tanglish = `Use First reminder! ${n.title}.`;
  } else if (n.event_type === 'notification.test') {
    en = 'Hey! Maya voice notifications are active and working smoothly.';
    ta = 'வணக்கம்! மாயா குரல் அறிவிப்புகள் சரியாக இயங்குகின்றன.';
    tanglish = 'Hey! Maya voice notifications super-ah work aaguthu!';
  }

  let resolved: 'en' | 'ta' | 'tanglish' = 'en';
  if (preferredLang === 'ta' || preferredLang === 'tanglish' || preferredLang === 'en') {
    resolved = preferredLang;
  } else if (userLang === 'ta') {
    resolved = 'ta';
  } else if (userLang === 'tanglish') {
    resolved = 'tanglish';
  }

  const selectedText = resolved === 'ta' ? ta : resolved === 'tanglish' ? tanglish : en;
  return {
    en,
    ta,
    tanglish,
    preferredLanguage: resolved,
    selectedText,
  };
}
