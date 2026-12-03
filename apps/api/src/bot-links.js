import crypto from 'node:crypto';
import { hasPermission } from '../../../packages/contracts/src/permissions.ts';
import { contextCan } from './domain/context-access.js';

const key = phone => String(phone || '').replace(/\D/g, '').replace(/^8(?=\d{10}$)/, '7');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const fail = (message, status = 400) => Object.assign(new Error(message), {status});
export const botStartPayload = code => `wh_${code}`;
export function botLinkUrl(channel, code, settings) {
  if (!/^[A-F0-9]{24}$/.test(code)) throw fail('Ссылка подключения недействительна');
  let url;
  if (channel === 'telegram') {
    try { url = new URL(settings.telegramBotUrl); } catch { throw fail('Telegram пока не подключён',503); }
    const name=url.pathname.slice(1);
    if(url.protocol!=='https:'||url.hostname!=='t.me'||url.port||url.username||url.password||! /^[a-zA-Z0-9_]{5,32}$/.test(name)||! /bot$/i.test(name))throw fail('Telegram пока не подключён',503);
    url=new URL('https://t.me/'+name);url.searchParams.set('start',botStartPayload(code));
  } else if(channel==='vk') {
    if(!/^[1-9][0-9]{0,19}$/.test(String(settings.vkGroupId)))throw fail('VK пока не подключён',503);
    url=new URL('https://vk.me/club'+settings.vkGroupId);url.searchParams.set('ref',botStartPayload(code));url.searchParams.set('ref_source','wirehouse');
  } else throw fail('Выберите Telegram или VK');
  return url.href;
}
export function botLinkChannels(db, actor, settings) {
  const active=db.getActiveOtpBindingsForUser(actor);
  return ['telegram','vk'].map(channel=>{
    let available=Boolean(channel==='telegram'?settings.telegramBotToken&&settings.telegramWebhookSecret:settings.vkGroupToken&&settings.vkWebhookSecret&&settings.vkGroupId);
    try{botLinkUrl(channel,'A'.repeat(24),settings);}catch{available=false;}
    return {id:channel,label:channel==='telegram'?'Telegram':'VK',available,connected:active.some(row=>row.channel===channel)};
  });
}
export function isBotStartLink(text) {
  return /^\/start(?:@[a-zA-Z0-9_]{5,32})?\s+wh_/i.test(String(text??'').trim());
}
export function verifiedTelegramPhone(message) {
  if (message?.chat?.type !== 'private' || !message.from?.id || String(message.chat.id) !== String(message.from.id)) return '';
  if (!message.contact?.user_id || String(message.contact.user_id) !== String(message.from.id)) return '';
  const phone = key(message.contact.phone_number);
  return /^\d{10,15}$/.test(phone) ? `+${phone}` : '';
}
export function issueBotLink(db, actor, userId, channel, now = Date.now()) {
  if (!['telegram', 'vk'].includes(channel)) throw fail('Выберите Telegram или VK');
  const user = db.getUserById(userId || actor.id);
  if (!user?.is_active || !key(user.phone)) throw fail('У пользователя должен быть указан телефон');
  const canInviteOther = hasPermission(actor, 'users.manage') && (actor.role === 'admin' ||
    (actor.role === 'manager' && user.role === 'worker' && contextCan(db, actor, 'users.manage', 'properties', user.property_id)));
  if (actor.id !== user.id && !canInviteOther) throw fail('Нет доступа к пользователю', 403);
  const code = crypto.randomBytes(12).toString('hex').toUpperCase();
  const expiresAt = new Date(now + 15 * 60 * 1000).toISOString();
  db.transaction(() => {
    db.data.bot_link_codes = db.data.bot_link_codes.filter(c => Date.parse(c.expiresAt) > now && !(c.userId === user.id && c.channel === channel));
    db.data.bot_link_codes.push({hash:digest(code), userId:user.id, phone:key(user.phone), channel, expiresAt});
    db.audit(actor, 'bot_link_issued', 'user', user.id, {channel, expiresAt});
  });
  return {code, command:`/link ${code}`, channel, expiresAt};
}
export function bindBotUser(db, user, channel, recipientId, displayName = '') {
  if (!user?.is_active || !recipientId) throw fail('Учётная запись недоступна');
  const other = db.getOtpBindingByRecipient(channel, recipientId);
  if (other && other.user_id !== user.id) throw fail('Этот аккаунт мессенджера уже подключён к другому пользователю');
  return db.transaction(() => {
    const binding = db.upsertOtpBinding({channel, phone:user.phone, userId:user.id, tenantId:user.tenant_id, recipientId, displayName});
    db.audit(user, 'bot_linked', 'user', user.id, {channel});
    return binding;
  });
}
export function consumeBotLink(db, channel, recipientId, text, displayName = '', now = Date.now()) {
  const input=String(text||'').trim();
  const code = (input.match(/^\/link\s+([A-Fa-f0-9]{24})$/i)?.[1]??input.match(/^\/start(?:@[a-zA-Z0-9_]{5,32})?\s+wh_([A-Fa-f0-9]{24})$/i)?.[1])?.toUpperCase();
  if (!code) throw fail('Откройте подключение к мессенджеру в профиле');
  return db.transaction(() => {
    const entry = db.data.bot_link_codes.find(c => c.hash === digest(code) && c.channel === channel && Date.parse(c.expiresAt) > now);
    if (!entry) throw fail('Код недействителен или истёк. Получите новый код в кабинете');
    const user = db.getUserById(entry.userId);
    if (!user?.is_active || key(user.phone) !== entry.phone) throw fail('Доступ или телефон изменился. Получите новый код');
    const binding = bindBotUser(db, user, channel, recipientId, displayName);
    db.data.bot_link_codes = db.data.bot_link_codes.filter(c => c !== entry);
    return binding;
  });
}
