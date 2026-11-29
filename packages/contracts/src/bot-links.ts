export type BotLinkChannel = 'telegram' | 'vk';
export type BotLinkConnection = {id:BotLinkChannel;label:string;available:boolean;connected:boolean};
export type BotLinksStatus = {channels:BotLinkConnection[]};
export type BotLinkInvitation = {channel:BotLinkChannel;url:string;startPayload:string;expiresAt:string};
