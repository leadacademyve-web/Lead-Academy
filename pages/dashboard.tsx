import { ChangeEvent, ClipboardEvent, DragEvent, FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { supabase } from '@/src/lib/supabaseClient';
import { getLiveAccessByEmail } from '@/src/lib/liveAccess';
import { COUNTRY_OPTIONS, DEFAULT_COUNTRY_CODE, findCountryByCode } from '@/src/lib/countries';
import { clearLocalSessionToken, validateSingleSession } from '@/src/lib/singleSession';

type ClassVideo = {
  id: string;
  title: string;
  description: string | null;
  video_url: string;
  published_at: string | null;
  class_date: string | null;
  is_live: boolean;
  is_published: boolean;
};

type ChatMessage = {
  id: string;
  user_email: string | null;
  user_name: string | null;
  body: string;
  image_url: string | null;
  created_at: string | null;
};

type LiveAudiencePresence = {
  user_id: string;
  user_email: string | null;
  user_name: string | null;
  is_watching: boolean;
  last_seen: string;
};

type LibraryItem = {
  id: string;
  title: string;
  kind: 'download' | 'image' | 'video';
  url: string;
  description: string;
};

const plans = [
  {
    key: 'week',
    title: '$99 x 5 clases de operaciones en vivo',
    description: 'Elige cómo quieres pagar este acceso al portal.',
    buttonLabel: 'Comprar este plan',
    subscriptionPriceKey: 'NEXT_PUBLIC_STRIPE_PRICE_WEEKLY',
    oneTimePriceKey: 'NEXT_PUBLIC_STRIPE_PRICE_WEEKLY_ONE_TIME',
  },
  {
    key: 'twoWeeks',
    title: '$189 x 10 clases de operaciones en vivo',
    description: 'Elige cómo quieres pagar este acceso al portal.',
    buttonLabel: 'Comprar este plan',
    subscriptionPriceKey: 'NEXT_PUBLIC_STRIPE_PRICE_TWO_WEEKS',
    oneTimePriceKey: 'NEXT_PUBLIC_STRIPE_PRICE_TWO_WEEKS_ONE_TIME',
  },
  {
    key: 'fourWeeks',
    title: '$369 x 20 clases de operaciones en vivo',
    description: 'Elige cómo quieres pagar este acceso al portal.',
    buttonLabel: 'Comprar este ',
    subscriptionPriceKey: 'NEXT_PUBLIC_STRIPE_PRICE_FOUR_WEEKS',
    oneTimePriceKey: 'NEXT_PUBLIC_STRIPE_PRICE_FOUR_WEEKS_ONE_TIME',
  },
  {
    key: 'intensiveApril2026',
    title: '$500 Curso Intensivo + 5 clases gratuitas de operaciones en vivo',
    description: 'Curso intensivo',
    buttonLabel: 'Inscribirme',
    subscriptionPriceKey: 'NEXT_PUBLIC_STRIPE_PRICE_INTENSIVE_ONE_TIME',
    oneTimePriceKey: 'NEXT_PUBLIC_STRIPE_PRICE_INTENSIVE_ONE_TIME',
  },
];

function formatDate(value?: string | null) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-US');
}

// Calendario regular NYSE/Nasdaq; cierres extraordinarios mediante configuración.
function nyDay(d = new Date()) { return new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(d); }
function dayKey(d: Date) { return d.toISOString().slice(0,10); }
function shiftDay(d: Date,n: number) { return new Date(d.getTime()+n*86400000); }
function marketHoliday(d: Date) {
  const y=d.getUTCFullYear(); const key=dayKey(d);
  const fixed=(m:number,n:number)=>new Date(Date.UTC(y,m-1,n,12));
  const observed=(m:number,n:number)=>{const x=fixed(m,n);return dayKey(shiftDay(x,x.getUTCDay()===6?-1:x.getUTCDay()===0?1:0));};
  const nth=(m:number,w:number,n:number)=>{const x=fixed(m,1);return dayKey(shiftDay(x,(w-x.getUTCDay()+7)%7+7*(n-1)));};
  const may=fixed(5,31);
  const A=y%19,B=Math.floor(y/100),C=y%100,D=Math.floor(B/4),E=B%4,F=Math.floor((B+8)/25),G=Math.floor((B-F+1)/3),H=(19*A+B-D-G+15)%30,I=Math.floor(C/4),K=C%4,L=(32+2*E+2*I-H-K)%7,M=Math.floor((A+11*H+22*L)/451),N=H+L-7*M+114;
  const easter=fixed(Math.floor(N/31),N%31+1);
  const jan=fixed(1,1);
  return [dayKey(shiftDay(jan,jan.getUTCDay()===0?1:0)),nth(1,1,3),nth(2,1,3),dayKey(shiftDay(easter,-2)),dayKey(shiftDay(may,-((may.getUTCDay()+6)%7))),observed(6,19),observed(7,4),nth(9,1,1),nth(11,4,4),observed(12,25)].includes(key);
}
// NYSE/Nasdaq regular daytime sessions for the capital plan and personal journal.
// Known extraordinary full-day closures can be added here when officially announced.
const journalExceptionalMarketClosures=new Set(['2025-01-09']);
function journalMarketTradingDay(date:Date):boolean{
  const weekday=date.getUTCDay();
  return weekday!==0&&weekday!==6&&!marketHoliday(date)&&!journalExceptionalMarketClosures.has(dayKey(date));
}
function journalMarketEarlyClose(date:Date):boolean{
  if(!journalMarketTradingDay(date))return false;
  const key=dayKey(date);
  const november=new Date(Date.UTC(date.getUTCFullYear(),10,1,12));
  const thanksgiving=shiftDay(november,(4-november.getUTCDay()+7)%7+21);
  return key.endsWith('-07-03')||key.endsWith('-12-24')||key===dayKey(shiftDay(thanksgiving,1));
}

function calendarDisplay(finished:string[],cancelled:string[],course:string) {
  const today=nyDay(); const base=new Date(today+'T12:00:00Z');
  const courseStart=/^\d{4}-\d{2}-\d{2}/.test(course)?new Date(course.slice(0,10)+'T12:00:00Z'):null;
  const courseDays=courseStart&&Number.isFinite(+courseStart)?[dayKey(courseStart),dayKey(shiftDay(courseStart,1))]:[];
  const format=(key:string)=>new Intl.DateTimeFormat('es-ES',{timeZone:'UTC',weekday:'long',day:'numeric',month:'long',year:'numeric'}).format(new Date(key+'T12:00:00Z'));
  let d=base; while(d.getUTCDay()===0||d.getUTCDay()===6||marketHoliday(d)||cancelled.includes(dayKey(d))||finished.includes(dayKey(d))||courseDays.includes(dayKey(d))) d=shiftDay(d,1);
  const key=dayKey(d); const hour=Number(new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'numeric',hourCycle:'h23'}).format(new Date()));
  const thanksgiving=new Date(Date.UTC(d.getUTCFullYear(),10,1,12)); const friday=shiftDay(thanksgiving,(4-thanksgiving.getUTCDay()+7)%7+22);
  const early=key===dayKey(friday)||key.endsWith('-12-24')||key.endsWith('-07-03');
  return {date:format(key),time:'9:00 AM · Nueva York',pending:key===today&&hour>=9,early,course:courseDays.filter(k=>k>=today&&!finished.includes(k)).map(format).join(' / ')};
}

function formatNextClassDateNY(value?: string | null) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';

  try {
    const datePart = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(d);

    const timePart = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(d);

    const normalizedDate = datePart.charAt(0).toUpperCase() + datePart.slice(1);
    return `${normalizedDate} - ${timePart} - New York Time`;
  } catch {
    return formatDate(value);
  }
}

function formatReplayTitle(publishedAt?: string | null, fallbackTitle?: string | null) {
  const custom = String(fallbackTitle || '').trim();
  if (custom) return custom;
  if (!publishedAt) return 'Clase grabada';

  const d = new Date(publishedAt);
  if (Number.isNaN(d.getTime())) return 'Clase grabada';

  try {
    const parts = new Intl.DateTimeFormat('es-ES', {
      timeZone: 'America/New_York',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).formatToParts(d);

    const day = parts.find((part) => part.type === 'day')?.value || '';
    const month = parts.find((part) => part.type === 'month')?.value || '';
    const year = parts.find((part) => part.type === 'year')?.value || '';

    if (day && month && year) {
      return `Clase del dia ${day} de ${month} de ${year}`;
    }
  } catch {
    // ignore Intl formatting errors
  }

  return `Clase del dia ${d.getDate()} de ${d.getMonth() + 1} de ${d.getFullYear()}`;
}

function labelForVideo(video: ClassVideo) {
  if (video.is_live) return 'Clase en vivo';
  // class_date is the actual class day; published_at only controls publication/access.
  if (video.class_date) {
    const dateOnly = video.class_date.slice(0, 10);
    return formatReplayTitle(`${dateOnly}T12:00:00Z`, null);
  }
  return formatReplayTitle(video.published_at, video.title);
}

function sublabelForVideo(video: ClassVideo) {
  if (video.is_live) return 'Clase en vivo';
  if (String(video.id).startsWith('library-video-')) return 'Video';
  return 'Clase grabada';
}

function buildLiveVideo(streamUrl: string): ClassVideo | null {
  if (!streamUrl) return null;

  return {
    id: 'env-live',
    title: 'Clase en vivo',
    description: 'Streaming configurado desde variable de entorno.',
    video_url: streamUrl,
    published_at: null,
    class_date: null,
    is_live: true,
    is_published: true,
  };
}

function normalizeLibraryVideos(rows: Partial<ClassVideo>[], streamUrl: string) {
  const liveFromDb = rows.find((video) => video.is_live && video.video_url);
  const replayRows = rows
    .filter((video) => !video.is_live && video.video_url)
    .sort((a, b) => {
      const aTs = new Date(String(a.published_at || '')).getTime();
      const bTs = new Date(String(b.published_at || '')).getTime();
      return bTs - aTs;
    })
    .slice(0, 5)
    .map((video) => ({
      id: String(video.id || ''),
      title: String(video.title || ''),
      description: video.description ? String(video.description) : null,
      video_url: String(video.video_url || ''),
      published_at: video.published_at ? String(video.published_at) : null,
      class_date: video.class_date ? String(video.class_date) : null,
      is_live: false,
      is_published: true,
    } as ClassVideo));

  const liveVideo = liveFromDb
    ? ({
        id: String(liveFromDb.id || 'db-live'),
        title: 'Clase en vivo',
        description: liveFromDb.description ? String(liveFromDb.description) : null,
        video_url: String(liveFromDb.video_url || ''),
        published_at: liveFromDb.published_at ? String(liveFromDb.published_at) : null,
        is_live: true,
        is_published: true,
      } as ClassVideo)
    : buildLiveVideo(streamUrl);

  return liveVideo ? [liveVideo, ...replayRows] : replayRows;
}

function isCloudflarePlayerUrl(url: string) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' &&
      (parsed.hostname === 'cloudflarestream.com' || parsed.hostname.endsWith('.cloudflarestream.com')) &&
      /^\/[^/]+\/iframe\/?$/.test(parsed.pathname);
  } catch {
    return false;
  }
}

// Cloudflare Stream player poster experiment. Only modifies the playback iframe URL.
// If the live WebRTC player ignores `poster`, this has no effect on the stream.
function withCloudflareLivePoster(url: string) {
  if (!isCloudflarePlayerUrl(url)) return url;
  try {
    const playerUrl = new URL(url);
    playerUrl.searchParams.set('poster', 'https://lead-academy-lake.vercel.app/Thumbnail.avif');
    return playerUrl.toString();
  } catch {
    return url;
  }
}

function isEmbedUrl(url: string) {
  return /(player\.vimeo\.com|vimeo\.com\/event|loom\.com\/embed)/i.test(url) || isCloudflarePlayerUrl(url);
}

function splitPhone(fullPhone?: string | null) {
  const raw = String(fullPhone || '').replace(/\s+/g, '').trim();
  if (!raw) return { code: DEFAULT_COUNTRY_CODE, number: '' };

  const match = COUNTRY_OPTIONS
    .slice()
    .sort((a, b) => b.code.length - a.code.length)
    .find((item) => raw.startsWith(item.code));

  if (match) {
    return {
      code: match.code,
      number: raw.slice(match.code.length).replace(/\D/g, ''),
    };
  }

  return {
    code: DEFAULT_COUNTRY_CODE,
    number: raw.replace(/\D/g, ''),
  };
}

function getDisplayName(user: any) {
  const metadata = user?.user_metadata || {};
  const rawName =
    metadata.full_name ||
    metadata.name ||
    metadata.first_name ||
    metadata.display_name ||
    '';

  const cleaned = String(rawName).trim();
  if (cleaned) {
    const firstName = cleaned.split(' ')[0]?.trim();
    return firstName || cleaned;
  }

  const email = String(user?.email || '').trim();
  if (!email) return 'Estudiante';

  const localPart = email.split('@')[0] || '';
  const normalized = localPart
    .replace(/[._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalized) return 'Estudiante';

  const firstWord = normalized.split(' ')[0] || normalized;
  return firstWord.charAt(0).toUpperCase() + firstWord.slice(1);
}

function formatNYDate() {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    }).format(new Date());
  } catch {
    return '';
  }
}

function formatNYTime() {
  try {
    return new Intl.DateTimeFormat('es-US', {
      timeZone: 'America/New_York',
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    }).format(new Date());
  } catch {
    return '';
  }
}

function formatChatMessageTime(value?: string | null) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';

  try {
    return new Intl.DateTimeFormat('es-US', {
      timeZone: 'America/New_York',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
      month: 'numeric',
      day: 'numeric',
    }).format(d);
  } catch {
    return '';
  }
}


function chatMessageTimestampValue(message: ChatMessage) {
  const ts = new Date(String(message.created_at || '')).getTime();
  return Number.isNaN(ts) ? 0 : ts;
}

function isNewerChatMessage(message: ChatMessage, previousMessages: ChatMessage[]) {
  if (!previousMessages.length) return false;

  const previousIds = new Set(previousMessages.map((item) => item.id));
  if (previousIds.has(message.id)) return false;

  const newestPreviousTs = Math.max(...previousMessages.map(chatMessageTimestampValue), 0);
  const messageTs = chatMessageTimestampValue(message);

  return !messageTs || !newestPreviousTs || messageTs >= newestPreviousTs;
}

function browserCanNotify() {
  return typeof window !== 'undefined' && 'Notification' in window;
}



function isImageFile(file: File) {
  return file.type.startsWith('image/');
}

function sanitizeChatImage(file: File) {
  if (!isImageFile(file)) {
    throw new Error('Solo se permiten imágenes.');
  }

  const maxBytes = 8 * 1024 * 1024;
  if (file.size > maxBytes) {
    throw new Error('La imagen supera el límite de 8 MB.');
  }

  return file;
}

async function uploadChatImage(file: File) {
  const safeFile = sanitizeChatImage(file);
  const extensionFromName = safeFile.name.split('.').pop()?.trim().toLowerCase();
  const extensionFromType = safeFile.type.split('/')[1]?.trim().toLowerCase();
  const extension = extensionFromName || extensionFromType || 'png';
  const fileName = `chat-${Date.now()}-${Math.random().toString(36).slice(2)}.${extension}`;

  const { error: uploadError } = await supabase.storage
    .from('Chat-Images')
    .upload(fileName, safeFile, {
      cacheControl: '3600',
      upsert: false,
      contentType: safeFile.type || 'image/png',
    });

  if (uploadError) {
    throw uploadError;
  }

  const { data } = supabase.storage.from('Chat-Images').getPublicUrl(fileName);
  return data.publicUrl;
}


const EMOJI_CATEGORIES = [
  {
    label: 'Trading',
    emojis: ['📈', '📉', '💰', '💵', '💸', '🚀', '🔥', '📊', '🐂', '🐻', '🏦', '💹', '🪙', '📌', '✅', '⚠️'],
  },
  {
    label: 'Reacciones',
    emojis: ['😀', '😄', '😁', '😎', '🤩', '👏', '🙌', '👍', '👊', '🙏', '🔥', '💯', '✨', '🎯', '💪', '❤️'],
  },
  {
    label: 'Ideas',
    emojis: ['🧠', '🤔', '😮', '😯', '😅', '😂', '😬', '😴', '😤', '🤯', '📝', '📚', '⏰', '👀', '🎉', '📣'],
  },
];

const STRATEGY_VIDEO_URLS = {
  aperturaBajista: '',
  aperturaAlcista: '',
  rupturaBajista: '',
  rupturaAlcista: '',
};

function strategyLibraryItem(args: {
  id: string;
  title: string;
  videoUrl: string;
  fallbackImageUrl: string;
}): LibraryItem {
  const videoUrl = args.videoUrl.trim();

  return {
    id: args.id,
    title: args.title,
    kind: videoUrl ? 'video' : 'image',
    url: videoUrl || args.fallbackImageUrl,
    description: videoUrl ? 'Reproducir video' : 'Imagen de estrategia',
  };
}

const LIBRARY_ITEMS: LibraryItem[] = [
{
  id: 'tc2000-layout hora',
  title: 'TC2000 Marco tiempo Hora',
  kind: 'download',
  url: 'https://www.tc2000.com/~u16xJ9',
  description: 'Abrir en TC2000',
},
  {
  id: 'tc2000-layout 15 min',
  title: 'TC2000 Marco tiempo Hora / 15 min',
  kind: 'download',
  url: 'https://www.tc2000.com/~Zx7zTO',
  description: 'Abrir en TC2000',
},
  {
    id: 'video-configuracion-tc2000',
    title: 'Configuración TC2000',
    kind: 'video',
    url: 'https://player.vimeo.com/video/1185325573',
    description: 'Reproducir video',
  },
  {
  id: 'video-compra-venta-thinkorswim',
  title: 'Compra y venta en Thinkorswim',
  kind: 'video',
  url: 'https://player.vimeo.com/video/1203267471',
  description: 'Reproducir video',
},
  {
    id: 'est-apertura-bajista',
    title: 'Est. Apertura bajista',
    kind: 'video',
  url: 'https://player.vimeo.com/video/1203247156',
  description: 'Reproducir video',
  },
  {
    id: 'est-apertura-alcista',
    title: 'Est. Apertura alcista',
    kind: 'video',
  url: 'https://player.vimeo.com/video/1203261585',
  description: 'Reproducir video',
  },
  {
    id: 'est-ruptura-bajista',
    title: 'Est. Ruptura bajista',
    kind: 'video',
  url: 'https://player.vimeo.com/video/1203247158',
  description: 'Reproducir video',
  },
  {
    id: 'est-ruptura-alcista',
    title: 'Est. Ruptura alcista',
    kind: 'video',
  url: 'https://player.vimeo.com/video/1203247159',
  description: 'Reproducir video',
  },
];



function totalClassesForPlan(plan?: string | null) {
  switch (String(plan || '').toUpperCase()) {
    case 'WEEKLY':
      return 5;
    case 'TWO_WEEKS':
      return 10;
    case 'FOUR_WEEKS':
      return 20;
    default:
      return null;
  }
}


function normalizeEmailList(raw: string) {
  return raw
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}


const TODAY_CLASS_TOPIC_KEY = 'today_class_topic';

function isChatAdminEmail(email?: string | null) {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return false;

  const envEmails = normalizeEmailList(process.env.NEXT_PUBLIC_CHAT_ADMIN_EMAILS || '');
  const fallbackEmails = ['lead@leadacademy.com.ve'];
  return [...envEmails, ...fallbackEmails].includes(normalized);
}


type TradeStrategy = string;
type TradeOptionType = 'CALL' | 'PUT';
type LiveTrade = {
  id: string;
  ticker: string;
  option_type: TradeOptionType;
  strategy: TradeStrategy;
  result_pct: number;
  created_at: string;
  live_session_id?: string | null;
  balance_after_trade?: number | null;
  plan_strategy_id?: string | null;
  trade_source?: 'REAL' | 'EDUCATIONAL';
};

// Read every page before publishing the personal journal. Keep the owner filter
// on every request, and never return partially loaded or duplicated records.
async function loadCompletePersonalJournal(userId:string,ascending=false,isCurrent:()=>boolean=()=>true):Promise<LiveTrade[]|null>{
  const pageSize=500;
  const rows:LiveTrade[]=[];
  const seen=new Set<string>();
  let offset=0;
  let expectedTotal:number|null=null;
  while(isCurrent()){
    const {data,error,count}=await supabase.from('student_trade_journal')
      .select('id,ticker,option_type,strategy,result_pct,created_at,balance_after_trade,plan_strategy_id',offset===0?{count:'exact'}:undefined)
      .eq('user_id',userId)
      .order('created_at',{ascending})
      .order('id',{ascending})
      .range(offset,offset+pageSize-1);
    if(!isCurrent())return null;
    if(error)throw error;
    const page=(data||[]) as LiveTrade[];
    if(offset===0&&typeof count==='number')expectedTotal=count;
    if(page.length===0){
      if(expectedTotal!==null&&offset<expectedTotal)throw new Error('El historial cambió durante la carga. Vuelve a abrir la bitácora.');
      break;
    }
    for(const trade of page){
      if(seen.has(trade.id))throw new Error('El historial cambió durante la carga. Vuelve a abrir la bitácora.');
      seen.add(trade.id);rows.push({...trade,trade_source:'REAL'});
    }
    offset+=page.length;
    if(expectedTotal!==null&&offset>=expectedTotal)break;
  }
  return isCurrent()?rows:null;
}

// REAL OFICIAL uses its existing shared real-trade scope, never student rows.
async function loadCompleteOfficialJournal(isCurrent:()=>boolean=()=>true):Promise<LiveTrade[]|null>{
  const pageSize=500;
  const rows:LiveTrade[]=[];
  const seen=new Set<string>();
  let offset=0;
  let expectedTotal:number|null=null;
  while(isCurrent()){
    const {data,error,count}=await supabase.from('live_trade_journal')
      .select('id,ticker,option_type,strategy,result_pct,created_at,live_session_id,trade_source',offset===0?{count:'exact'}:undefined)
      .eq('trade_source','REAL')
      .order('created_at',{ascending:false})
      .order('id',{ascending:false})
      .range(offset,offset+pageSize-1);
    if(!isCurrent())return null;
    if(error)throw error;
    const page=(data||[]) as LiveTrade[];
    if(offset===0&&typeof count==='number')expectedTotal=count;
    if(page.length===0){
      if(expectedTotal!==null&&offset<expectedTotal)throw new Error('El historial cambió durante la carga. Vuelve a abrir la bitácora.');
      break;
    }
    for(const trade of page){
      if(seen.has(trade.id))throw new Error('El historial cambió durante la carga. Vuelve a abrir la bitácora.');
      seen.add(trade.id);rows.push(trade);
    }
    offset+=page.length;
    if(expectedTotal!==null&&offset>=expectedTotal)break;
  }
  return isCurrent()?rows:null;
}

const DEFAULT_TRADE_STRATEGIES: TradeStrategy[] = ['Apertura Alcista', 'Apertura Bajista', 'Ruptura Alcista', 'Ruptura Bajista'];

function formatPortalNumber(value: number, decimals = 0) {
  const n = Number(value || 0);
  return new Intl.NumberFormat('es-ES', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(n);
}

function formatPortalMoney(value: number, signed = false) {
  const n = Number(value || 0);
  const sign = signed && n > 0 ? '+' : '';
  return `${sign}$${formatPortalNumber(n, 2)}`;
}

function tradePct(value: number) {
  const n = Number(value || 0);
  return `${n > 0 ? '+' : ''}${formatPortalNumber(n, 1)}%`;
}

/** The reset date belongs to the personal chart only; journal entries and plans are never modified. */
function PersonalBalanceHistory({account,scope,strategyName,trades,loading,locked}:{
  account:string;scope:string;strategyName:string;trades:LiveTrade[];loading:boolean;locked:boolean;
}){
  const [history,setHistory]=useState<{status:'loading'|'ready'|'error';owner:string;resetAt:string|null}>({status:'loading',owner:'',resetAt:null});
  const [hoverId,setHoverId]=useState<string|null>(null);
  const [confirm,setConfirm]=useState(false);
  const [working,setWorking]=useState(false);
  const [notice,setNotice]=useState('');
  const resetLock=useRef(false);

  useEffect(()=>{
    let alive=true;
    setHistory({status:'loading',owner:'',resetAt:null});
    setHoverId(null);setConfirm(false);setNotice('');
    void (async()=>{
      try{
        const {data:auth,error:authError}=await supabase.auth.getUser();
        if(authError||!auth.user||auth.user.email?.toLowerCase()!==account.toLowerCase())throw new Error('Sesión no disponible');
        const owner=auth.user.id;
        const {data,error}=await supabase.from('student_balance_history_resets').select('reset_at').eq('user_id',owner).eq('scope_key',scope).maybeSingle();
        if(error)throw error;
        const resetAt=data?.reset_at??null;
        if(resetAt!==null&&!Number.isFinite(Date.parse(resetAt)))throw new Error('Fecha inválida');
        if(alive)setHistory({status:'ready',owner,resetAt});
      }catch{
        if(alive)setHistory({status:'error',owner:'',resetAt:null});
      }
    })();
    return()=>{alive=false;};
  },[account,scope]);

  const rows=useMemo(()=>{
    const cutoff=history.resetAt===null?null:Date.parse(history.resetAt);
    return trades.map((trade,index)=>({trade,number:trades.length-index,balance:Number(trade.balance_after_trade)}))
      .reverse().filter(({trade,balance})=>trade.balance_after_trade!=null&&Number.isFinite(balance)&&(cutoff===null||Date.parse(trade.created_at)>cutoff));
  },[trades,history.resetAt]);
  const canReset=history.status==='ready'&&!!history.owner&&!loading&&!locked&&!working&&rows.length>0;
  async function resetHistory(){
    if(!confirm||!canReset||resetLock.current)return;
    resetLock.current=true;setWorking(true);setNotice('');
    try{
      const {data,error}=await supabase.rpc('reset_my_balance_history',{p_scope:scope,p_expected_user_id:history.owner});
      if(error||typeof data!=='string'||!Number.isFinite(Date.parse(data)))throw new Error('No se pudo confirmar el reinicio');
      setHistory(current=>({...current,resetAt:data}));
      setHoverId(null);setConfirm(false);
      setNotice('Historial reiniciado.');
    }catch{
      setNotice('No se pudo confirmar el reinicio. Recarga la página para verificar el estado.');
    }finally{resetLock.current=false;setWorking(false);}
  }

  const vals=rows.map(row=>row.balance);
  const lo=vals.length?Math.min(...vals):0,hi=vals.length?Math.max(...vals):0,span=Math.max(1,hi-lo);
  const x=(i:number)=>10+680*i/Math.max(1,vals.length-1);
  const y=(v:number)=>90-80*(v-lo)/span;
  const hoverIndex=hoverId===null?-1:rows.findIndex(row=>row.trade.id===hoverId);
  const hovered=hoverIndex>=0?rows[hoverIndex]:null;
  const hoverX=hoverIndex>=0?x(hoverIndex)/7:0;
  const isLoading=loading||history.status==='loading';
  return <div style={{background:'#081b30',border:'1px solid #284465',borderRadius:12,padding:10,flexShrink:0}}>
    <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:8,flexWrap:'wrap'}}>
      <b>BALANCE REAL POR TRADE</b>
      <button type="button" className="btn btn-secondary" disabled={!canReset} onClick={()=>{setHoverId(null);setNotice('');setConfirm(true);}} style={{minHeight:30,padding:'5px 10px',fontSize:12,fontWeight:900,border:'1px solid rgba(77,145,255,.48)',background:'linear-gradient(180deg,rgba(31,94,188,.30),rgba(17,52,108,.26))',opacity:canReset?1:.55,cursor:canReset?'pointer':'default'}}>Reiniciar historial</button>
    </div>
    <small style={{display:'block'}}>{isLoading?'Cargando historial de saldos…':`${formatPortalNumber(rows.length)} saldos registrados · no incluye saldos históricos desconocidos`}</small>
    {history.status==='error'&&<small role="status" style={{display:'block',color:'#fbbf24'}}>No se pudo verificar el reinicio guardado. Se muestran los saldos disponibles; recarga la página para habilitar el reinicio.</small>}
    {notice&&!confirm&&<small role="status" style={{display:'block',color:'#86efac'}}>{notice}</small>}
    {!isLoading&&vals.length>0?<><strong>{formatPortalMoney(vals[vals.length-1])}</strong>
      <div style={{width:'100%',maxWidth:700,height:100,margin:'0 auto',position:'relative',cursor:'crosshair',userSelect:'none'}} onPointerLeave={()=>setHoverId(null)} onPointerCancel={()=>setHoverId(null)}>
        <svg viewBox="0 0 700 100" tabIndex={0} aria-label="Balance real por trade. Usa las flechas izquierda y derecha para explorar los saldos." style={{width:'100%',height:100}} onBlur={()=>setHoverId(null)} onKeyDown={e=>{
          if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
            e.preventDefault();
            const next=hoverIndex<0?(e.key==='ArrowLeft'?rows.length-1:0):Math.max(0,Math.min(rows.length-1,hoverIndex+(e.key==='ArrowLeft'?-1:1)));
            setHoverId(rows[next].trade.id);
          }else if(e.key==='Escape')setHoverId(null);
        }} onPointerMove={e=>{
          const rect=e.currentTarget.getBoundingClientRect();
          const ratio=Math.max(0,Math.min(1,((e.clientX-rect.left)/Math.max(1,rect.width)*700-10)/680));
          setHoverId(rows[Math.round(ratio*(rows.length-1))].trade.id);
        }} onPointerDown={e=>{
          const rect=e.currentTarget.getBoundingClientRect();
          const ratio=Math.max(0,Math.min(1,((e.clientX-rect.left)/Math.max(1,rect.width)*700-10)/680));
          setHoverId(rows[Math.round(ratio*(rows.length-1))].trade.id);
        }}>
          <rect x="0" y="0" width="700" height="100" fill="transparent" pointerEvents="all"/>
          {vals.length>1&&<polyline fill="none" stroke="#4ade80" strokeWidth="2" points={vals.map((v,i)=>`${x(i)},${y(v)}`).join(' ')}/>}
          {hovered&&<line x1={x(hoverIndex)} x2={x(hoverIndex)} y1="4" y2="96" stroke="rgba(255,255,255,.28)" strokeWidth="1" />}
          {vals.map((v,i)=><circle key={rows[i].trade.id} cx={x(i)} cy={y(v)} r={hoverIndex===i?5:3} fill="#60a5fa" stroke={hoverIndex===i?'#dbeafe':'none'} strokeWidth="2"/>)}
        </svg>
        {hovered&&<div role="status" style={{position:'absolute',top:4,...(hoverX>50?{right:`clamp(0px, ${100-hoverX}% + 10px, calc(100% - 200px))`}:{left:`clamp(0px, ${hoverX}% + 10px, calc(100% - 200px))`}),width:200,maxWidth:'100%',boxSizing:'border-box',pointerEvents:'none',padding:'9px 12px',borderRadius:10,border:'1px solid rgba(96,165,250,.35)',background:'rgba(3,13,28,.96)',boxShadow:'0 10px 30px rgba(0,0,0,.35)',fontSize:13,lineHeight:1.4,zIndex:3}}>
          <div style={{fontWeight:950,color:'#fff',fontSize:14}}>Trade #{formatPortalNumber(hovered.number)} · {hovered.trade.ticker}</div>
          <div style={{fontSize:11,color:'#cbd5e1'}}>{new Date(hovered.trade.created_at).toLocaleString('en-US',{timeZone:'America/New_York',month:'2-digit',day:'2-digit',year:'numeric',hour:'numeric',minute:'2-digit',hour12:true})} NY</div>
          <div style={{marginTop:4}}>Balance: <strong style={{fontSize:14}}>{formatPortalMoney(hovered.balance)}</strong></div>
          <div>Resultado: <strong style={{color:Number(hovered.trade.result_pct)>=0?'#4ade80':'#f87171'}}>{tradePct(Number(hovered.trade.result_pct))}</strong></div>
        </div>}
      </div>
    </>:<div style={{height:119,display:'grid',placeItems:'center',color:'#94a3b8',fontSize:13,textAlign:'center'}}>{isLoading?'Cargando…':history.resetAt?'Esperando nuevos saldos reales.':'Aún no hay saldos reales registrados.'}</div>}
    {confirm&&<div onMouseDown={e=>{if(e.target===e.currentTarget&&!working){setConfirm(false);setNotice('');}}} style={{position:'fixed',inset:0,zIndex:10030,background:'rgba(0,0,0,.72)',backdropFilter:'blur(8px)',display:'grid',placeItems:'center',padding:20}}>
      <div role="dialog" aria-modal="true" aria-label="Reiniciar historial de saldos" style={{width:'min(500px,94vw)',maxWidth:'100%',boxSizing:'border-box',borderRadius:22,border:'1px solid rgba(255,255,255,.14)',background:'#0b172a',boxShadow:'0 30px 90px rgba(0,0,0,.58)',padding:24,color:'#fff'}}>
        <h2 style={{margin:'0 0 9px',fontSize:24}}>¿Reiniciar historial de saldos?</h2>
        <p style={{margin:0,color:'rgba(255,255,255,.76)',fontSize:13.5,lineHeight:1.55}}>La gráfica de <b>{strategyName}</b> comenzará desde cero. Los {formatPortalNumber(rows.length)} saldos registrados dejarán de mostrarse en esta gráfica; tus trades reales, estadísticas, saldo actual y plan financiero seguirán intactos.</p>
        {notice&&<p role="alert" style={{color:'#fbbf24',fontSize:13}}>{notice}</p>}
        <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:10,marginTop:20}}>
          <button type="button" className="btn btn-secondary" disabled={working} onClick={()=>{setConfirm(false);setNotice('');}} style={{minHeight:46,fontWeight:900}}>Cancelar</button>
          <button type="button" disabled={!canReset} onClick={resetHistory} style={{minHeight:46,borderRadius:11,border:'1px solid rgba(248,113,113,.5)',background:'linear-gradient(180deg,#b72b35,#8f1f29)',color:'#fff',fontWeight:950,cursor:working?'wait':'pointer',opacity:canReset?1:.65}}>{working?'Reiniciando…':'Sí, reiniciar historial'}</button>
        </div>
      </div>
    </div>}
  </div>;
}

type PortalIconName = 'videos' | 'chat' | 'book' | 'calendar' | 'live' | 'play' | 'classes' | 'profile' | 'support' | 'arrow' | 'download' | 'external' | 'image' | 'wifi' | 'pause';

function PortalIcon({ name, size = 20 }: { name: PortalIconName; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };

  if (name === 'wifi') return <svg {...common}><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M8.5 16.05a6 6 0 0 1 7 0"/><path d="M12 20h.01"/></svg>;
  if (name === 'pause') return <svg {...common}><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>;
  if (name === 'videos') return <svg {...common}><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/><path d="m10 8 5 3-5 3z"/></svg>;
  if (name === 'chat') return <svg {...common}><path d="M21 12a8 8 0 0 1-8 8H6l-4 2 1.5-4A8 8 0 1 1 21 12z"/><path d="M8 12h.01M12 12h.01M16 12h.01"/></svg>;
  if (name === 'book') return <svg {...common}><path d="M4 4h6a3 3 0 0 1 3 3v13a3 3 0 0 0-3-3H4z"/><path d="M20 4h-6a3 3 0 0 0-3 3v13a3 3 0 0 1 3-3h6z"/></svg>;
  if (name === 'calendar') return <svg {...common}><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18"/><path d="M8 14h.01M12 14h.01M16 14h.01"/></svg>;
  if (name === 'live') return <svg {...common}><circle cx="12" cy="12" r="2"/><path d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7"/><path d="M5.5 5.5a9 9 0 0 0 0 13M18.5 5.5a9 9 0 0 1 0 13"/></svg>;
  if (name === 'play') return <svg {...common}><circle cx="12" cy="12" r="9"/><path d="m10 8 6 4-6 4z"/></svg>;
  if (name === 'classes') return <svg {...common}><path d="M3 10 12 5l9 5-9 5z"/><path d="M7 12v5c3 2 7 2 10 0v-5"/></svg>;
  if (name === 'profile') return <svg {...common}><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>;
  if (name === 'support') return <svg {...common}><path d="M4 13v-2a8 8 0 0 1 16 0v2"/><path d="M4 13H2v5h4v-5zM20 13h2v5h-4v-5z"/><path d="M18 19c-1 2-3 2-5 2"/></svg>;
  if (name === 'download') return <svg {...common}><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>;
  if (name === 'external') return <svg {...common}><path d="M14 5h5v5"/><path d="M10 14 19 5"/><path d="M19 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h6"/></svg>;
  if (name === 'image') return <svg {...common}><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 15-5-5L5 20"/></svg>;
  return <svg {...common}><path d="M5 12h14M14 7l5 5-5 5"/></svg>;
}

const planDefaults={initial:5000,balance:5000,goal:1000000,peak:5000,win:65,tp:12,sl:15,exposure:10,limit:55,daily:3,cost:.3,dayStart:5000,done:0,dayLoss:3,mode:'decreasing',tiers:[{at:25000,pct:7.5},{at:50000,pct:5},{at:100000,pct:3},{at:250000,pct:2},{at:500000,pct:1}]};
type CapitalPlan = typeof planDefaults & {active:boolean; baseline?: {at:number; seed:number; config:typeof planDefaults; balance:number; peak:number; calendarVersion?:1|2}; consumed?:number[]; scenarioSeed?:number; scenarioAt?:number};
type ProjectedTrade={at:number; investment:number; result:number; balance:number; type:TradeOptionType};
type JournalCalendarEntry =
  | {kind:'real';key:string;at:number;number:number;trade:LiveTrade}
  | {kind:'projected';key:string;at:number;number:number;trade:ProjectedTrade};

const journalNYDateFormat = new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
const journalNYTimeFormat = new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'numeric',minute:'2-digit',hour12:true});
function journalNYDateKey(at:number):string{
  if(!Number.isFinite(at))return '';
  const parts=journalNYDateFormat.formatToParts(new Date(at));
  const part=(name:string)=>parts.find(p=>p.type===name)?.value||'';
  return part('year')+'-'+part('month')+'-'+part('day');
}
function journalMonthIndex(at:number):number{
  const [year,month]=journalNYDateKey(at).split('-').map(Number);
  return year*12+month-1;
}
function journalMonthCells(monthIndex:number){
  const year=Math.floor(monthIndex/12),month=monthIndex-year*12;
  const first=new Date(Date.UTC(year,month,1));
  const firstColumn=first.getUTCDay(); // DOM · LUN · MAR · MIÉ · JUE · VIE · SÁB
  const totalDays=new Date(Date.UTC(year,month+1,0)).getUTCDate();
  const weekCount=Math.ceil((firstColumn+totalDays)/7);
  const cells=Array.from({length:weekCount*7},(_,index)=>{
    const date=new Date(Date.UTC(year,month,1-firstColumn+index));
    const inMonth=date.getUTCMonth()===month;
    const closed=!journalMarketTradingDay(date);
    return {key:dayKey(date),day:date.getUTCDate(),inMonth,closed,weekend:index%7===0||index%7===6,earlyClose:!closed&&journalMarketEarlyClose(date)};
  });
  return {first,weekCount,cells};
}
function journalCalendarEntries(trades:LiveTrade[],projected:ProjectedTrade[]){
  const entries:JournalCalendarEntry[]=[
    ...trades.map((trade,index):JournalCalendarEntry=>({kind:'real',key:'real:'+trade.id,at:Date.parse(trade.created_at),number:trades.length-index,trade})),
    ...projected.slice(0,1000).map((trade,index):JournalCalendarEntry=>({kind:'projected',key:'projected:'+trade.at,at:trade.at,number:trades.length+index+1,trade}))
  ];
  const byDay=new Map<string,JournalCalendarEntry[]>();
  for(const entry of entries){
    const date=journalNYDateKey(entry.at);
    if(!date)continue;
    const day=byDay.get(date)||[];
    day.push(entry);byDay.set(date,day);
  }
  for(const day of byDay.values())day.sort((a,b)=>a.at-b.at||a.number-b.number);
  return byDay;
}

function JournalHistorySwitch({calendar,onChange}:{calendar:boolean;onChange:(calendar:boolean)=>void}){
  return <div role="group" aria-label="Presentación del historial" style={{display:'inline-flex',border:'1px solid #355475',borderRadius:8,overflow:'hidden',flexShrink:0,background:'#07172a'}}>
    {([{label:'LISTA',value:false},{label:'CALENDARIO',value:true}]).map(option=><button key={option.label} type="button" aria-pressed={calendar===option.value} onClick={()=>onChange(option.value)} style={{border:0,borderRight:option.value?0:'1px solid #355475',background:calendar===option.value?'linear-gradient(180deg,#246fe8,#185ac6)':'transparent',color:calendar===option.value?'#fff':'#b8cbe0',fontWeight:900,fontFamily:'inherit',fontSize:11,padding:'7px 12px',cursor:'pointer',whiteSpace:'nowrap'}}>{option.label}</button>)}
  </div>;
}

function MonthlyTradeCalendar({monthIndex,onMonthChange,now,trades,projected,showProjections,canDelete,strategyName,selectedSlot,showTradeForm,loading,top,right,onResize,onResizeKey,onMaximize,onList,onProjected,onDelete}:{
  monthIndex:number;onMonthChange:(value:number)=>void;now:number;trades:LiveTrade[];projected:ProjectedTrade[];showProjections:boolean;canDelete:boolean;
  strategyName:string;selectedSlot:number|null;showTradeForm:boolean;loading:boolean;top:number;right:number;
  onResize:(e:any)=>void;onResizeKey:(e:any)=>void;onMaximize:()=>void;onList:()=>void;onProjected?:(trade:ProjectedTrade)=>void;onDelete:(id:string)=>void;
}){
  const [detailId,setDetailId]=useState<string|null>(null);
  const detail=detailId?trades.find(t=>t.id===detailId):null;
  const detailNumber=detail?trades.length-trades.findIndex(t=>t.id===detail.id):0;
  const {first,weekCount,cells}=useMemo(()=>journalMonthCells(monthIndex),[monthIndex]);
  const byDay=useMemo(()=>journalCalendarEntries(trades,showProjections?projected:[]),[trades,projected,showProjections]);
  const today=journalNYDateKey(now);
  const monthTitle=new Intl.DateTimeFormat('es-ES',{timeZone:'UTC',month:'long',year:'numeric'}).format(first);
  // The market calendar only restricts projections. Historical rows are always
  // shown on their actual recorded New York date, even if entered while closed.
  const entriesForCell=(cell:typeof cells[number])=>cell.inMonth?(byDay.get(cell.key)||[]).filter(entry=>entry.kind==='real'||!cell.closed):[];
  const monthEntries=cells.flatMap(entriesForCell);
  const realCount=monthEntries.filter(entry=>entry.kind==='real').length;
  const projectedCount=monthEntries.length-realCount;
  const navStyle={border:'1px solid #355475',background:'#10243a',color:'#fff',padding:'5px 10px',borderRadius:7,fontWeight:850,fontSize:12,cursor:'pointer',fontFamily:'inherit',whiteSpace:'nowrap' as const};
  const statusColor=(result:number)=>result>0?'#4ade80':result<0?'#f87171':'#cbd5e1';
  const realStatus=(result:number)=>result>0?'Exitoso':result<0?'No exitoso':'Neutral';
  const fullDate=(at:number)=>new Date(at).toLocaleString('en-US',{timeZone:'America/New_York',month:'2-digit',day:'2-digit',year:'numeric',hour:'numeric',minute:'2-digit',hour12:true})+' NY';
  return <div aria-label="Calendario mensual de trades" style={{position:'absolute',top:`clamp(0px, ${Math.max(0,top)}px, max(0px, calc(100% - 360px)))`,left:0,right,bottom:0,zIndex:5,border:'1px solid #284465',borderRadius:14,background:'#061729',boxShadow:'0 -8px 26px rgba(0,0,0,.25)',display:'flex',flexDirection:'column',minWidth:0,minHeight:0,overflow:'hidden'}}>
    <div role="separator" aria-orientation="horizontal" aria-label="Arrastra para ampliar o reducir el calendario" tabIndex={0} onPointerDown={onResize} onKeyDown={onResizeKey} onDoubleClick={onMaximize} title="Arrastra hacia arriba o abajo · doble clic para ampliar" style={{height:12,flex:'0 0 12px',cursor:'ns-resize',touchAction:'none',display:'grid',placeItems:'center',userSelect:'none'}}><div style={{width:76,height:4,borderRadius:999,background:'rgba(96,165,250,.60)'}}/></div>
    <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',flexWrap:'wrap',gap:6,padding:'4px 12px 9px',flexShrink:0}}>
      <div style={{display:'flex',alignItems:'baseline',flexWrap:'wrap',gap:8}}><b style={{fontSize:14}}>TRADES RECIENTES</b><span style={{color:'#94a3b8',fontSize:11}}>{loading?'Cargando…':`${formatPortalNumber(realCount)} reales${showProjections?` · ${formatPortalNumber(projectedCount)} proyectados${projected.length>1000?' · Límite de 1,000 proyecciones':''}`:''}`}</span></div>
      <div style={{display:'flex',alignItems:'center',gap:7,flexWrap:'wrap'}}>
        <button type="button" style={navStyle} onClick={onMaximize} title="Ampliar calendario al máximo">Ampliar</button>
        <JournalHistorySwitch calendar={true} onChange={calendar=>{if(!calendar)onList();}}/>
      </div>
    </div>
    <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',flexWrap:'wrap',gap:8,padding:'6px 12px 9px',borderTop:'1px solid rgba(96,165,250,.13)',flexShrink:0}}>
      <div style={{display:'flex',alignItems:'center',gap:6}}>
        <button type="button" aria-label="Mes anterior" onClick={()=>onMonthChange(monthIndex-1)} style={{...navStyle,fontSize:16,padding:'1px 11px'}}>‹</button>
        <div aria-live="polite" style={{fontSize:18,fontWeight:950,minWidth:170,textAlign:'center',textTransform:'capitalize'}}>{monthTitle}</div>
        <button type="button" aria-label="Mes siguiente" onClick={()=>onMonthChange(monthIndex+1)} style={{...navStyle,fontSize:16,padding:'1px 11px'}}>›</button>
        <button type="button" onClick={()=>onMonthChange(journalMonthIndex(now))} style={navStyle}>Hoy</button>
      </div>
      <div style={{display:'flex',alignItems:'center',flexWrap:'wrap',gap:10,fontSize:11,color:'#b8cbe0'}}>
        <span><b style={{color:'#4ade80'}}>●</b> Real exitoso</span><span><b style={{color:'#f87171'}}>●</b> Real no exitoso</span>{showProjections&&<span><b style={{color:'#60a5fa'}}>●</b> Proyectado</span>}<span style={{opacity:.7}}>Hora NY</span>
      </div>
    </div>
    <div style={{display:'grid',gridTemplateColumns:'repeat(7,minmax(0,1fr))',margin:'0 8px',border:'1px solid #284465',borderBottom:0,borderRadius:'8px 8px 0 0',overflow:'hidden',flexShrink:0}}>
      {['DOM','LUN','MAR','MIÉ','JUE','VIE','SÁB'].map((day,i)=><div key={day} style={{textAlign:'center',padding:'5px 0',fontSize:11,fontWeight:850,color:i===0||i===6?'#71869c':'#cbd5e1',background:i===0||i===6?'#081727':'#10243a',borderRight:i===6?0:'1px solid #284465'}}>{day}</div>)}
    </div>
    <div aria-label={monthTitle} style={{display:'grid',gridTemplateColumns:'repeat(7,minmax(0,1fr))',gridTemplateRows:`repeat(${weekCount},minmax(0,1fr))`,flex:1,minHeight:0,margin:'0 8px 8px',border:'1px solid #284465',borderRadius:'0 0 8px 8px',overflow:'hidden'}}>
      {cells.map((cell,index)=>{
        const usable=cell.inMonth&&!cell.closed;
        const entries=loading?[]:entriesForCell(cell);
        const isToday=cell.inMonth&&cell.key===today;
        return <div key={cell.key} data-calendar-day={cell.inMonth?cell.key:undefined} data-market-closed={cell.inMonth&&cell.closed?cell.key:undefined} style={{display:'flex',flexDirection:'column',minWidth:0,minHeight:0,overflow:'hidden',borderRight:index%7===6?0:'1px solid #284465',borderBottom:index>=cells.length-7?0:'1px solid #284465',background:usable?'#0c1e32':'#071320',boxShadow:isToday?'inset 0 0 0 1px #60a5fa':'none',padding:3,boxSizing:'border-box'}}>
          {cell.inMonth&&<div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:3,flexShrink:0,padding:'1px 3px 3px',fontSize:12,fontWeight:900,color:!usable?'#687d93':isToday?'#93c5fd':'#e2e8f0'}}>
            <span style={{background:isToday&&usable?'#245caa':'transparent',borderRadius:5,padding:'0 3px'}}>{cell.day}{isToday?' · HOY':''}{cell.earlyClose&&<span style={{fontSize:9,color:'#fbbf24',marginLeft:4}}>CIERRE 1 PM</span>}</span>{entries.length>0&&<span style={{fontWeight:700,fontSize:9,color:'#9eb4cd'}}>{entries.length} {entries.length===1?'trade':'trades'}</span>}
          </div>}
          {cell.inMonth&&cell.closed&&(!cell.weekend||entries.length>0)&&<div style={{flex:entries.length? '0 0 auto':1,display:'grid',placeItems:'center',fontSize:10,fontWeight:800,color:'#71869c',textAlign:'center',paddingBottom:entries.length?3:0}}>{entries.length?'Mercado cerrado · registro histórico':'Mercado cerrado'}</div>}
          {entries.length>0&&<div aria-label={`${entries.length} trades de este día`} style={{display:'flex',flexDirection:'column',gap:3,minHeight:0,flex:1,overflowY:'auto',overflowX:'hidden',overscrollBehavior:'contain',scrollbarWidth:'thin'}}>
            {entries.map(entry=>{
              const isProjected=entry.kind==='projected';
              const result=entry.kind==='projected'?entry.trade.result:Number(entry.trade.result_pct);
              const type=entry.kind==='projected'?entry.trade.type:entry.trade.option_type;
              const ticker=entry.kind==='projected'?'SIM':entry.trade.ticker;
              const strategy=entry.kind==='projected'?strategyName:entry.trade.strategy;
              const selected=isProjected&&showTradeForm&&selectedSlot===entry.at;
              const status=isProjected?(selected?'EDITANDO':'PROYECTADO'):realStatus(result);
              const date=fullDate(entry.at);
              const line=entry.kind==='projected'?`${formatPortalMoney(entry.trade.investment)} → ${formatPortalMoney(entry.trade.balance)}`:strategy;
              const accent=isProjected?'#60a5fa':statusColor(result);
              const title=`Trade #${entry.number} · ${date} · ${ticker} ${type} · ${strategy} · ${tradePct(result)} · ${status}`+(isProjected?' · '+line:'');
              return <button key={entry.key} type="button" title={title} aria-label={title} aria-pressed={isProjected?selected:undefined} onClick={()=>{if(entry.kind==='projected'){setDetailId(null);if(showProjections)onProjected?.(entry.trade);}else setDetailId(entry.trade.id);}} style={{fontFamily:'inherit',width:'100%',textAlign:'left',border:`1px solid ${selected?'#60a5fa':isProjected?'#294b72':'transparent'}`,borderLeft:`3px solid ${accent}`,borderRadius:5,background:selected?'#214d79':isProjected?'#122b45':result>0?'#0d302d':result<0?'#35232d':'#182a3b',color:'#e2e8f0',boxShadow:selected?'inset 0 0 0 1px #60a5fa':'none',padding:'3px 4px',fontSize:10,lineHeight:1.13,display:'grid',gap:2,cursor:'pointer',flexShrink:0,boxSizing:'border-box',minWidth:0}}>
                <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:3,minWidth:0}}><span style={{whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>#{formatPortalNumber(entry.number)} · {journalNYTimeFormat.format(new Date(entry.at))}</span><b style={{fontSize:11,color:statusColor(result),flexShrink:0,whiteSpace:'nowrap'}}>{tradePct(result)}</b></div>
                <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:3,minWidth:0}}><b style={{fontSize:11,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{ticker} <span style={{color:type==='CALL'?'#4ade80':'#f87171'}}>{type}</span></b><span style={{fontSize:9,fontWeight:800,color:isProjected?'#93c5fd':statusColor(result),whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{status}</span></div>
                <div style={{whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis',fontSize:10,color:isProjected?'#c7dcf5':'#a9bfce'}}>{line}</div>
              </button>;
            })}
          </div>}
        </div>;
      })}
    </div>
    {detail&&<div onMouseDown={e=>{if(e.target===e.currentTarget)setDetailId(null);}} style={{position:'fixed',inset:0,zIndex:10030,background:'rgba(0,0,0,.72)',display:'grid',placeItems:'center',padding:20}}>
      <div role="dialog" aria-modal="true" aria-label="Detalle del trade real" style={{width:'min(440px,94vw)',maxWidth:'100%',boxSizing:'border-box',background:'#0b172a',color:'#fff',border:'1px solid #355475',borderRadius:14,padding:22,boxShadow:'0 16px 60px #0008'}}>
        <h2 style={{margin:'0 0 12px',fontSize:22}}>Trade #{formatPortalNumber(detailNumber)} · {detail.ticker}</h2>
        <div style={{display:'grid',gap:9,fontSize:15}}>
          <div>Fecha / hora: <b>{fullDate(Date.parse(detail.created_at))}</b></div>
          <div>Tipo: <b style={{color:detail.option_type==='CALL'?'#4ade80':'#f87171'}}>{detail.option_type}</b></div>
          <div>Estrategia: <b>{detail.strategy}</b></div>
          <div>Resultado: <b style={{color:statusColor(Number(detail.result_pct))}}>{tradePct(Number(detail.result_pct))}</b></div>
          <div>Estado: <b style={{color:statusColor(Number(detail.result_pct))}}>{realStatus(Number(detail.result_pct))}</b></div>
          {detail.balance_after_trade!=null&&Number.isFinite(Number(detail.balance_after_trade))&&<div>Saldo después del trade: <b>{formatPortalMoney(Number(detail.balance_after_trade))}</b></div>}
        </div>
        <div style={{display:'flex',justifyContent:canDelete?'space-between':'flex-end',gap:10,marginTop:20}}>
          {canDelete&&<button type="button" className="btn btn-secondary" style={{color:'#f87171'}} onClick={()=>{if(!canDelete)return;setDetailId(null);onDelete(detail.id);}}>Eliminar trade</button>}
          <button type="button" className="btn btn-secondary" onClick={()=>setDetailId(null)}>Cerrar</button>
        </div>
      </div>
    </div>}
  </div>;
}

function projectionRows(p:CapitalPlan,start:number,b:number,h:number,seed:number,skip:number[]=[],calendarVersion:1|2=2):ProjectedTrade[]{
 const rows:ProjectedTrade[]=[]; const daily=Math.max(1,Math.min(20,Math.round(p.daily))); const ny=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}); const parts=ny.formatToParts(new Date(start)); const get=(k:string)=>Number(parts.find(x=>x.type===k)?.value); let day=Date.UTC(get('year'),get('month')-1,get('day')); const excluded=new Set(skip); let n=0;
 const offset=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',timeZoneName:'shortOffset'});
 for(let d=0;d<36525&&rows.length<10000&&b>0&&b<p.goal;d++,day+=86400000){const tradingDate=new Date(day);const weekday=tradingDate.getUTCDay();if(weekday===0||weekday===6||(calendarVersion===2&&!journalMarketTradingDay(tradingDate)))continue;const earlyClose=calendarVersion===2&&journalMarketEarlyClose(tradingDate);const zone=offset.formatToParts(new Date(day+16*3600000)).find(x=>x.type==='timeZoneName')?.value||'GMT-5';const hours=Number(zone.replace('GMT',''))||-5;
 for(let i=0;i<daily&&b>0&&b<p.goal&&rows.length<10000;i++){const minutesAfterOpen=Math.floor(i*360/daily);if(earlyClose&&585+minutesAfterOpen>=780)continue;const at=day+(9.75-hours)*3600000+minutesAfterOpen*60000;if(at<=start||excluded.has(at))continue;const index=Math.floor(at/60000);const hash=(Math.imul(index^seed,1597334677)>>>0)/4294967296;const win=hash<p.win/100;const investment=planSize(p,b,h);if(investment<=0)return rows;const result=win?p.tp:-p.sl;b=Math.max(0,b+investment*(result-p.cost)/100);h=Math.max(h,b);rows.push({at,investment,result,balance:b,type:((Math.imul((index^seed^0x6d2b79f5),0x45d9f3b)>>>0)/4294967296<0.5?'CALL':'PUT')});n++;}}
 return rows;
}
function makeBaseline(p:CapitalPlan){const {baseline,consumed,active,scenarioSeed,scenarioAt,...config}=p;return {at:scenarioAt??Date.now(),seed:scenarioSeed??Math.floor(Math.random()*2147483647),config,balance:p.balance,peak:p.peak,calendarVersion:2 as const};}
function RacePanel({p,real,now}:{p:CapitalPlan;real:LiveTrade[];now:number}){
 const base=p.baseline;const original=useMemo(()=>base?projectionRows({...base.config,active:true},base.at,base.balance,base.peak,base.seed,[],base.calendarVersion===2?2:1):[],[base]);const future=useMemo(()=>base?projectionRows(p,now,p.balance,p.peak,base.seed,p.consumed):[],[p,now,base]);
 if(!base)return <div>Activa la referencia del plan para iniciar la comparación.</div>;
 const past=real.filter(t=>t.balance_after_trade!=null&&Date.parse(t.created_at)>=base.at&&Date.parse(t.created_at)<=now).sort((a,b)=>Date.parse(a.created_at)-Date.parse(b.created_at));const expected=original.filter(r=>r.at<=now).slice(-1)[0]?.balance??base.balance;const end=original.slice(-1)[0];const finish=future.slice(-1)[0];const target=end&&end.balance>=base.config.goal?end.at:null;const updated=p.balance>=p.goal?now:finish&&finish.balance>=p.goal?finish.at:null;const diff=p.balance-expected;const money=(v:number)=>v.toLocaleString('en-US',{style:'currency',currency:'USD'});const date=(v:number|null)=>v?new Date(v).toLocaleDateString('en-US',{timeZone:'America/New_York'}):'No alcanzada en simulación';const timePct=target?Math.max(0,Math.min(100,(now-base.at)/(target-base.at)*100)):0;const equivalent=original.find(r=>r.balance>=p.balance);const eq=target&&equivalent?Math.max(0,Math.min(100,(equivalent.at-base.at)/(target-base.at)*100)):0;
 const last=Math.max(now+86400000,end?.at??0,finish?.at??0);const max=Math.max(1,p.goal,base.config.goal,p.balance,...original.map(r=>r.balance),...future.map(r=>r.balance),...past.map(t=>Number(t.balance_after_trade)));const x=(t:number)=>110+680*(t-base.at)/Math.max(1,last-base.at);const y=(b:number)=>260-230*b/max;const line=(a:{at:number;balance:number}[])=>a.map(r=>`${x(r.at)},${y(r.balance)}`).join(' ');const start={at:base.at,balance:base.balance};const actual=[start,...past.map(t=>({at:Date.parse(t.created_at),balance:Number(t.balance_after_trade)})),{at:now,balance:p.balance}];
 const bar=(label:string,v:number,color:string)=><div style={{margin:'8px 0'}}>{label}: {v.toFixed(2)}%<div style={{height:9,background:'#24374c',borderRadius:8}}><div style={{height:9,width:`${Math.max(0,Math.min(100,v))}%`,background:color,borderRadius:8}}/></div></div>;
 return <div style={{background:'#081b30',border:'1px solid #284465',borderRadius:12,padding:16}}><h3>TIEMPO VS. CAPITAL · PLAN ORIGINAL Y ACTUAL</h3><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(170px,1fr))',gap:12}}><div>Esperado hoy<br/><b>{money(expected)}</b></div><div>Saldo real<br/><b>{money(p.balance)}</b></div><div style={{color:diff>=0?'#4ade80':'#f87171'}}>Diferencia<br/><b>{money(diff)}</b></div><div>Fecha original<br/><b>{date(target)}</b></div><div>Fecha recalculada<br/><b>{date(updated)}</b></div><div>Adelanto / atraso<br/><b>{target&&updated?Math.round((target-updated)/86400000)+' días (positivo = adelanto)':'Sin estimación'}</b></div></div>{bar('Capital esperado / meta original',expected/base.config.goal*100,'#60a5fa')}{bar('Capital real / meta original',p.balance/base.config.goal*100,'#4ade80')}{bar('Tiempo transcurrido',timePct,'#60a5fa')}{bar('Tiempo equivalente al capital (primer cruce)',p.balance>=base.config.goal?100:eq,'#4ade80')}<svg viewBox="0 0 810 300" style={{width:'100%',height:300}}>{[0,.25,.5,.75,1].map(v=><g key={v}><line x1="110" x2="790" y1={y(max*v)} y2={y(max*v)} stroke="#355475"/><text x="105" y={y(max*v)+4} textAnchor="end" fill="#cbd5e1" fontSize="12">{money(max*v)}</text></g>)}{[0,.25,.5,.75,1].map(v=><text key={v} x={110+680*v} y="285" textAnchor="middle" fill="#cbd5e1" fontSize="11">{date(base.at+(last-base.at)*v)}</text>)}<polyline points={line([start,...original])} fill="none" stroke="#60a5fa" strokeWidth="2"/><polyline points={line(actual)} fill="none" stroke="#4ade80" strokeWidth="3"/><polyline points={line([{at:now,balance:p.balance},...future])} fill="none" stroke="#4ade80" strokeDasharray="5 4" strokeWidth="2"/><line x1={x(now)} x2={x(now)} y1="15" y2="260" stroke="#fbbf24" strokeDasharray="3 3"/><text x={x(now)} y="12" fill="#fbbf24" fontSize="11">HOY</text>{actual.map((r,i)=><circle key={i} cx={x(r.at)} cy={y(r.balance)} r="3" fill="#4ade80"><title>{date(r.at)} · {money(r.balance)}</title></circle>)}</svg><small>Azul: referencia original · Verde: real · Verde punteado: futuro simulado. Horarios ilustrativos NY: las proyecciones actuales respetan jornadas bursátiles y cierres programados. {base.calendarVersion!==2?'Se conserva la referencia original de los planes anteriores al ajuste del calendario. ':''}Máximo 10,000 trades por escenario. No son señales de mercado.</small></div>;
}
function planSize(p:CapitalPlan,b:number,h:number){const f=p.exposure/100;let x=b*f;if(p.mode==='fixed')x=p.initial*f;if(p.mode==='protected')x=b<h*f?b*f:h*f;if(p.mode==='limited')x=Math.min(h*f,b*Math.max(p.limit,p.exposure)/100);if(p.mode==='decreasing'){let pct=p.exposure;for(const t of [...p.tiers].sort((a,b)=>a.at-b.at))if(h>=t.at)pct=Math.min(pct,t.pct);x=b*pct/100;}return Math.max(0,Math.min(b,x));}
function adjustedPlanReturn(p:CapitalPlan,raw:string):number|null {const closing=Number(raw.replace(/,/g,''));const investment=planSize(p,p.balance,p.peak);if(!raw.trim()||!Number.isFinite(closing)||closing<0||!Number.isFinite(investment)||investment<=0)return null;const pct=(closing-p.balance)/investment*100;return Number.isFinite(pct)?Number(pct.toFixed(6)):null;}
function MyCapitalPlan({account,saved,onSave,real,now}:{account:string;saved:CapitalPlan|null;onSave:(p:CapitalPlan)=>Promise<boolean>;real:LiveTrade[];now:number}) {
  const defaults={...planDefaults,active:false};
  const [p,setP]=useState<CapitalPlan>(saved||defaults); const [status,setStatus]=useState('');
  const [previewSeed,setPreviewSeed]=useState(()=>Math.floor(Math.random()*2147483647)); const [previewAt,setPreviewAt]=useState(()=>Date.now());
  const [resetOpen,setResetOpen]=useState(false); const [resetAmount,setResetAmount]=useState('');
  const [saving,setSaving]=useState(false); const [draft,setDraft]=useState<Partial<Record<'initial'|'goal',string>>>({});
  const dirty=useRef(false); const pending=useRef<CapitalPlan|null>(null); const running=useRef(false);
  const flush=async()=>{if(running.current)return;running.current=true;setSaving(true);try{while(pending.current){const next=pending.current;pending.current=null;if(!await onSave(next)){pending.current=null;setStatus('No se pudo guardar; recarga antes de operar');return;}setStatus('Plan guardado automáticamente');}}finally{running.current=false;dirty.current=false;setSaving(false);}};

  useEffect(()=>{if(!dirty.current)setP(saved||defaults);},[saved,account]);
  const updatePlan=(next:CapitalPlan,commit=true)=>{setP(next);if(saved?.active){dirty.current=true;if(commit){pending.current={...next,balance:saved.balance,peak:saved.peak,active:true};void flush();}}else setStatus('Cambios sin activar');};
  const change=(k:keyof typeof defaults,v:number|string,commit=true)=>{const next={...p,[k]:v};if(k==='exposure')next.limit=Math.max(next.limit,next.exposure);updatePlan(next,commit);};
  const money=(v:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(v);
  const amountText=(v:number)=>v.toLocaleString('en-US',{maximumFractionDigits:2});
  const parseAmount=(v:string)=>Number(v.replace(/[$,]/g,''));
  const size=(b:number,h:number)=>planSize(p,b,h);
  const peak=p.initial;const next=size(p.initial,peak);
  const currentBalance=saved?.baseline||saved?.active?saved.balance:p.initial;
  const currentPeak=saved?.baseline||saved?.active?Math.max(saved.peak,currentBalance):p.initial;
  const progress=Math.max(0,Math.min(100,currentBalance/p.goal*100));
  const previewRows=useMemo(()=>projectionRows(p,saved?.baseline?now:previewAt,currentBalance,currentPeak,saved?.baseline?.seed??previewSeed,saved?.baseline?p.consumed:[]),[p,saved?.baseline,now,previewAt,currentBalance,currentPeak,previewSeed]);
  const lastProjected=previewRows[previewRows.length-1];
  const projection={n:previewRows.length,pts:[currentBalance,...previewRows.map(r=>r.balance)],reached:currentBalance>=p.goal||!!lastProjected&&lastProjected.balance>=p.goal};
  const projectedDate=projection.reached?(currentBalance>=p.goal?now:lastProjected.at):null;

  const panel={background:'#081b30',border:'1px solid #284465',borderRadius:12,padding:16};const input={width:'100%',background:'#07172a',color:'#fff',border:'1px solid #355475',borderRadius:7,padding:8,fontSize:16};
  const field=(label:string,k:keyof typeof defaults,min:number,max:number,step=1,range=false)=><label key={k} style={{display:'grid',gap:5,fontSize:14,fontWeight:750}}>{label}{range&&<strong style={{fontSize:20}}>{String(p[k])}</strong>}<input style={input} type={range?'range':'number'} min={min} max={max} step={step} value={String(p[k])} onChange={e=>change(k,Math.max(min,Math.min(max,Number(e.target.value)||0)),!range)} onPointerUp={()=>{if(range)updatePlan(p);}} onKeyUp={()=>{if(range)updatePlan(p);}} onBlur={()=>{if(range&&dirty.current)updatePlan(p);}}/></label>;
  const moneyField=(label:string,k:'initial'|'goal',max:number,step:number)=><label style={{display:'grid',gap:6,fontSize:14,fontWeight:750}}>{label}<strong style={{fontSize:22,color:'#60a5fa'}}>{money(p[k])}</strong><input aria-label={label+' barra'} type="range" min={0} max={Math.max(max,p[k])} step={step} value={p[k]} onChange={e=>change(k,Math.max(1,Number(e.target.value)),false)} onPointerUp={()=>updatePlan(p)} onKeyUp={()=>updatePlan(p)} onBlur={()=>{if(dirty.current)updatePlan(p);}} style={{width:'100%'}}/><input aria-label={label+' monto exacto'} type="text" inputMode="decimal" style={input} value={draft[k]??amountText(p[k])} onChange={e=>setDraft(d=>({...d,[k]:e.target.value}))} onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}} onBlur={e=>{const v=parseAmount(e.target.value);if(e.target.value.trim()&&Number.isFinite(v)&&v>0)change(k,Math.min(1e9,v));setDraft(d=>({...d,[k]:undefined}));}}/></label>;
  const months=Math.ceil(projection.n/p.daily/252*12);const chart=projection.pts;const ymax=Math.max(1,p.goal,currentBalance,...chart);
  return <div className="mobile-capital-plan" style={{flex:1,minHeight:0,overflowY:'auto',display:'grid',gap:12,alignContent:'start'}}><div style={{...panel,display:'flex',justifyContent:'space-between',alignItems:'center',gap:12,flexWrap:'wrap'}}><div><h2 style={{margin:0}}>MI PLAN FINANCIERO</h2><small>Configura y guarda tu estrategia · seguimiento en MI BITÁCORA</small></div><div style={{display:'flex',alignItems:'center',gap:10,padding:'8px 12px',borderRadius:12,border:'1px solid #355475'}}><span style={{fontSize:12,fontWeight:900,color:!saved?.active?'#fff':'#94a3b8'}}>DESACTIVADO</span><button type="button" role="switch" aria-checked={!!saved?.active} aria-label="Activar o desactivar mi plan" disabled={!account||saving} onClick={async()=>{const active=!saved?.active;const base=saved?.baseline?{balance:saved.balance,peak:saved.peak}:{balance:p.initial,peak:p.initial};if(await onSave({...p,...base,active,...(active&&!saved?.baseline?{scenarioSeed:previewSeed,scenarioAt:previewAt}:{})}))setStatus(active?'Plan guardado y activado':'Plan desactivado');else setStatus('No se pudo guardar');}} style={{width:46,height:27,border:0,borderRadius:999,padding:3,cursor:'pointer',background:saved?.active?'#22c55e':'#475569'}}><span style={{display:'block',width:21,height:21,borderRadius:'50%',background:'#fff',transform:saved?.active?'translateX(19px)':'translateX(0)',transition:'transform .18s ease'}}/></button><span style={{fontSize:12,fontWeight:900,color:saved?.active?'#4ade80':'#94a3b8'}}>ACTIVADO</span></div><span style={{minWidth:180,fontSize:12}}>{status}</span><button className="btn btn-secondary" style={{marginLeft:"auto",minHeight:48,padding:"10px 16px",fontSize:13,fontWeight:950,border:"1px solid rgba(77,145,255,.48)",background:"linear-gradient(180deg,rgba(31,94,188,.30),rgba(17,52,108,.26))",visibility:saved?.active?"hidden":"visible"}} disabled={saving||!!saved?.active} onClick={()=>{if(saved?.active)return;setResetAmount(String(saved?.balance??p.initial));setResetOpen(true);}}>NUEVO PLAN</button></div>{resetOpen&&<div style={{position:'fixed',inset:0,zIndex:10001,background:'#000b',display:'grid',placeItems:'center'}}><div role="dialog" aria-modal="true" style={{...panel,width:400,maxWidth:'90vw'}}><h3>Nuevo plan financiero</h3><p>Reinicia el saldo y máximo del plan. Tu bitácora real permanece intacta.</p><label>Nuevo capital inicial ($)<input style={input} value={resetAmount} onChange={e=>setResetAmount(e.target.value)}/></label><div style={{display:'flex',gap:10,marginTop:16}}><button className="btn" onClick={()=>setResetOpen(false)}>Cancelar</button><button className="btn btn-primary" disabled={saving||!Number.isFinite(parseAmount(resetAmount))||parseAmount(resetAmount)<=0} onClick={async()=>{const n=parseAmount(resetAmount);setSaving(true);try{if(saved?.active)return;const fresh={...p,baseline:undefined,consumed:[],initial:n,balance:n,peak:n,dayStart:n,done:0,active:false};if(await onSave(fresh)){setP(fresh);setPreviewSeed(Math.floor(Math.random()*2147483647));setPreviewAt(Date.now());setResetOpen(false);setStatus('Nuevo plan creado');}else setStatus('No se pudo crear el plan');}finally{setSaving(false);}}}>Confirmar</button></div></div></div>}
  <div style={{...panel,display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(170px,1fr))',gap:14}}>{moneyField('Capital inicial ($)','initial',100000,100)}{moneyField('Meta financiera ($)','goal',1000000,1000)}</div>
  <div style={panel}><div style={{display:'flex',gap:8,flexWrap:'wrap',marginBottom:14}}>{[['fixed','Monto fijo'],['protected','% Protegido'],['compound','Compuesto puro'],['limited','Protegido con límite'],['decreasing','Exposición decreciente']].map(([v,l])=><button key={v} className="btn btn-secondary" style={{background:p.mode===v?'#2563eb':'#10263e',fontWeight:850}} onClick={()=>change('mode',v)}>{l}</button>)}</div><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(170px,1fr))',gap:14}}>{field('Trades por día','daily',1,20,1,true)}{field('Win rate (%)','win',0,100,1,true)}{field('TP (%)','tp',1,100,1,true)}{field('SL (%)','sl',1,100,1,true)}{field('Inversión inicial por trade (%)','exposure',1,100,1,true)}{field('Costos por trade (%)','cost',0,5,.1,true)}{p.mode==='limited'&&field('Límite máximo de exposición (%)','limit',p.exposure,100,1,true)}</div>{p.mode==='decreasing'&&<div style={{marginTop:14}}><b>Escalones por máximo histórico alcanzado</b>{p.tiers.map((t,i)=><div key={i} style={{display:'flex',gap:10,marginTop:6}}><label>Capital ($)<input type="text" inputMode="decimal" style={input} value={amountText(t.at)} onChange={e=>{const v=parseAmount(e.target.value);if(Number.isFinite(v))updatePlan({...p,tiers:p.tiers.map((x,j)=>j===i?{...x,at:Math.max(0,v)}:x)});}}/></label><label>Exposición (%)<input type="number" style={input} min={0.1} max={100} step={.1} value={t.pct} onChange={e=>updatePlan({...p,tiers:p.tiers.map((x,j)=>j===i?{...x,pct:Math.max(.1,Math.min(100,Number(e.target.value)))}:x)})}/></label></div>)}</div>}</div>
  <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:10}}>{[['INVERSIÓN INICIAL',money(next),'#60a5fa'],['TP NETO',money(next*(p.tp-p.cost)/100),'#4ade80'],['SL + COSTOS',money(-next*(p.sl+p.cost)/100),'#f87171'],].map(([l,v,c])=><div key={l} style={panel}><small>{l}</small><div style={{fontSize:26,fontWeight:950,color:c}}>{v}</div></div>)}</div>
  {saved?.active&&!saved.baseline&&<button className="btn btn-secondary" disabled={saving} onClick={()=>void onSave(saved)}>INICIAR REFERENCIA DESDE EL SALDO ACTUAL</button>}{saved?.baseline&&<RacePanel p={saved} real={real} now={now}/>}<div style={panel}><div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:12}}><h3 style={{marginTop:0}}>CAMINO HACIA LA META</h3>{!saved?.active&&!saved?.baseline&&<button className="btn btn-secondary" disabled={saving} onClick={()=>{setPreviewSeed(s=>(s+1+Math.floor(Math.random()*2147483646))%2147483647);setPreviewAt(Date.now());}}>REGENERAR</button>}</div><div style={{marginBottom:8}}>Fecha estimada: <b>{projectedDate!==null?new Date(projectedDate).toLocaleDateString("en-US",{timeZone:"America/New_York"}):"No alcanzada en simulación"}</b></div><div style={{fontSize:28,fontWeight:950,color:'#4ade80'}}>{projection.reached?(projection.n===0?'¡Meta alcanzada!':`${Math.floor(months/12)} años y ${months%12} meses · ${projection.n.toLocaleString()} trades restantes`):'Sin proyección alcanzable bajo estos supuestos'}</div><div>Avance: {progress.toFixed(2)}% · {saved?.active?'Saldo actual':'Capital inicial'}: {money(currentBalance)}</div><div style={{height:8,background:'#24374c',borderRadius:8,margin:'10px 0'}}><div style={{height:8,background:'#22c55e',borderRadius:8,width:`${progress}%`}}/></div>{chart.length>1&&<svg viewBox="0 0 700 220" style={{width:'100%',maxHeight:280}}>{[0,.25,.5,.75,1].map(t=><g key={t}><line x1="105" x2="690" y1={195-180*t} y2={195-180*t} stroke="#355475"/><text x="100" y={199-180*t} textAnchor="end" fill="#cbd5e1" fontSize="12">{money(ymax*t)}</text></g>)}<polyline fill="none" stroke="#4ade80" strokeWidth="3" points={chart.map((v,i)=>`${105+585*i/(chart.length-1)},${195-180*v/ymax}`).join(' ')}/></svg>}<small>Escenario simulado con rachas de ganancias y pérdidas, horarios NY de lunes a viernes sin feriados, máximo 10,000 operaciones. El win rate es una probabilidad, no una proporción garantizada. No son señales de mercado ni garantías de rendimiento.</small></div></div>;
}

export default function DashboardPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [checkingOut, setCheckingOut] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState<string>('');
  const [userName, setUserName] = useState<string>('');
  const [accessActive, setAccessActive] = useState(false);
  const [accessPlan, setAccessPlan] = useState<string | null>(null);
  const [classesRemaining, setClassesRemaining] = useState<number | null>(null);
  const [accessStartAt, setAccessStartAt] = useState<string | null>(null);
  const [lastClassWarning, setLastClassWarning] = useState(false);
  const [classesPaused, setClassesPaused] = useState(false);
  const [pauseStatusLoading, setPauseStatusLoading] = useState(true);
  const [liveAttendanceConfirmed, setLiveAttendanceConfirmed] = useState(false);
  const [activeLiveSession, setActiveLiveSession] = useState<{ session_id: string; session_started_at: string } | null>(null);
  const [liveSessionLoading, setLiveSessionLoading] = useState(true);
  const [liveAttendanceLoading, setLiveAttendanceLoading] = useState(false);
  const [showAttendanceModal, setShowAttendanceModal] = useState(false);
  const [attendanceError, setAttendanceError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [videos, setVideos] = useState<ClassVideo[]>([]);
  const [selectedVideoId, setSelectedVideoId] = useState<string | null>(null);
  const [selectedLibraryItemId, setSelectedLibraryItemId] = useState<string | null>(null);
  const [activeImageUrl, setActiveImageUrl] = useState<string | null>(null);
  const [activeImageTitle, setActiveImageTitle] = useState<string | null>(null);
  const [chatZoomImageUrl, setChatZoomImageUrl] = useState<string | null>(null);
  const [activeLibraryVideo, setActiveLibraryVideo] = useState<LibraryItem | null>(null);
  const [nowText, setNowText] = useState('');
  const [calendarData,setCalendarData]=useState<{finished:string[];cancelled:string[];course:string}|null>(null);
  useEffect(()=>{if(!userEmail)return;let alive=true;const refresh=async()=>{const {data,error}=await supabase.rpc('student_calendar_status');if(alive&&!error&&data)setCalendarData(data);};void refresh();const timer=window.setInterval(refresh,5000);return()=>{alive=false;window.clearInterval(timer);};},[userEmail]);

  const [nyDateText, setNyDateText] = useState('');
  const [todayClassTopic, setTodayClassTopic] = useState('Tema pendiente de publicación');
  const [profileForm, setProfileForm] = useState({ fullName: '', phone: '', email: '' });
  const [selectedCountryCode, setSelectedCountryCode] = useState(DEFAULT_COUNTRY_CODE);
  const [phoneLocal, setPhoneLocal] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileSuccess, setProfileSuccess] = useState<string | null>(null);
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [videoUnavailable, setVideoUnavailable] = useState(false);
  const [activeTab, setActiveTab] = useState<'videos' | 'chatLive' | 'biblioteca'>('videos');
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const [sendingChat, setSendingChat] = useState(false);
  const [deletingMessageId, setDeletingMessageId] = useState<string | null>(null);
  const [clearingChat, setClearingChat] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [chatSoundEnabled, setChatSoundEnabled] = useState(false);
  const [chatRealtimeStatus, setChatRealtimeStatus] = useState<'conectando' | 'conectado' | 'reconectando' | 'desconectado'>('desconectado');
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const [showEmojiPanel, setShowEmojiPanel] = useState(false);
  const [chatImageFile, setChatImageFile] = useState<File | null>(null);
  const [chatImagePreviewUrl, setChatImagePreviewUrl] = useState<string | null>(null);
  const [isDragOverChat, setIsDragOverChat] = useState(false);
  const [liveAudience, setLiveAudience] = useState<LiveAudiencePresence[]>([]);
  const [liveAudiencePeak, setLiveAudiencePeak] = useState(0);
  const [adminStudentStats, setAdminStudentStats] = useState({ total: 0, paused: 0 });
  const [adminLiveAction, setAdminLiveAction] = useState<'start' | 'end' | null>(null);
  const [adminLiveWorking, setAdminLiveWorking] = useState(false);
  const [adminLiveNotice, setAdminLiveNotice] = useState<string | null>(null);
  const [showAdminMetrics, setShowAdminMetrics] = useState(true);
  const [metricsSimulation,setMetricsSimulation]=useState({enabled:false,students:0,present_live:0,paused:0,connected_now:0});
  const [showTradeJournal, setShowTradeJournal] = useState(false);
  const [showTradeForm, setShowTradeForm] = useState(false);
  const [tradeJournalView, setTradeJournalView] = useState<'resumen' | 'simulador' | 'plan'>('resumen');
  const [simCapital, setSimCapital] = useState('1000');
  const [simMode, setSimMode] = useState<'fixed' | 'protected' | 'compound' | 'limited'>('fixed');
  const [simTp, setSimTp] = useState('12');
  const [simSl, setSimSl] = useState('15');
  const [simPercent, setSimPercent] = useState('50');
  const [simLimit, setSimLimit] = useState('55');
  const effectiveSimLimit = Math.max(Number(simPercent), Number(simLimit));
  const [simStrategy, setSimStrategy] = useState<'ALL' | TradeStrategy>('ALL');
  const [simOptionType, setSimOptionType] = useState<'ALL' | 'NONE' | TradeOptionType>('ALL');
  const [simStartDate, setSimStartDate] = useState('');
  const [simEndDate, setSimEndDate] = useState('');
  const [tradeJournalLoading, setTradeJournalLoading] = useState(false);
  const [tradeJournalError, setTradeJournalError] = useState<string | null>(null);
  const [savingTrade, setSavingTrade] = useState(false);
  const [storedTrades, setLiveTrades] = useState<LiveTrade[]>([]);
  const journalLoadVersion=useRef(0);
  const journalLoadedScope=useRef('');
  const [tradeStrategies, setTradeStrategies] = useState<TradeStrategy[]>(DEFAULT_TRADE_STRATEGIES);
  const [tradeJournalMode, setTradeJournalMode] = useState<'REAL' | 'EDUCATIONAL'>('REAL');
  const [strategyCatalog,setStrategyCatalog]=useState<{id:string;name:string}[]>([]);
  const [planStrategy,setPlanStrategy]=useState('');
  const relevoStrategy=strategyCatalog.find(x=>x.name.trim().normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase()==='interes compuesto relevo');
  const selectedPlanStrategyName=planStrategy?strategyCatalog.find(x=>x.id===planStrategy)?.name:relevoStrategy?.name;
  const planTable=planStrategy?'student_strategy_capital_plans':'student_capital_plans';
  const planQuery=(q:any)=>planStrategy?q.eq('strategy_id',planStrategy):q;
  const [savedPlan,setSavedPlan]=useState<CapitalPlan|null>(null);
  const [tradeClosingBalance,setTradeClosingBalance]=useState('');
  const [syncConfirm,setSyncConfirm]=useState<number|null>(null);
  const planKey='lead-capital-plan-v1:'+userEmail.toLowerCase();
  const [planReady,setPlanReady]=useState(false);
  const [planNotice,setPlanNotice]=useState('');
  const [planBusy,setPlanBusy]=useState(false);
  const planOwner=useRef('');
  const planRaw=useRef<CapitalPlan|null>(null);
  const planLock=useRef(false);
  const tradeAttempt=useRef<{id:string;signature:string}|null>(null);
  useEffect(()=>{
    let alive=true;
    setPlanReady(false);setSavedPlan(null);setTradeClosingBalance('');setPlanNotice('');planOwner.current='';planRaw.current=null;
    if(!userEmail)return;
    (async()=>{try{
      const {data:auth,error:authError}=await supabase.auth.getUser();
      if(authError||!auth.user||auth.user.email?.toLowerCase()!==userEmail.toLowerCase())throw new Error('Sesión no disponible');
      const uid=auth.user.id;
      let {data,error}=await planQuery(supabase.from(planTable).select('plan_data').eq('user_id',uid)).maybeSingle();
      if(error)throw error;
      if(!alive)return;
      if(!data&&!planStrategy){
        const raw=localStorage.getItem(planKey);
        if(raw){const parsed=JSON.parse(raw);const migrated={...planDefaults,...parsed,active:parsed.active===true};
          const inserted=await supabase.from('student_capital_plans').upsert({user_id:uid,plan_data:migrated},{onConflict:'user_id',ignoreDuplicates:true});
          if(inserted.error)throw inserted.error;
          const loaded=await supabase.from('student_capital_plans').select('plan_data').eq('user_id',uid).single();
          if(loaded.error)throw loaded.error;data=loaded.data;
        }
      }
      if(!alive)return;
      planOwner.current=uid;planRaw.current=data?.plan_data||null;setSavedPlan(data?.plan_data||null);setPlanReady(true);
    }catch(e:any){if(alive)setPlanNotice('No se pudo cargar MI PLAN. Recarga la página antes de operar. '+(e.message||''));}})();
    return()=>{alive=false;};
  },[planKey,userEmail,planStrategy]);
  async function persistPlan(p:CapitalPlan):Promise<boolean>{
    if(!planReady||!planOwner.current||planLock.current)return false;
    planLock.current=true;setPlanBusy(true);setPlanNotice('');
    const uid=planOwner.current;
    try{
      const expected=planRaw.current;
      if(expected?.active&&!p.baseline&&expected.baseline)throw new Error("Desactiva el plan antes de reiniciarlo");
      if(p.active&&!p.baseline)p={...p,baseline:makeBaseline(p),consumed:[]};
      const result=expected?await planQuery(supabase.from(planTable).update({plan_data:p,updated_at:new Date().toISOString()}).eq('user_id',uid).eq('plan_data',JSON.stringify(expected))).select('plan_data').maybeSingle():await supabase.from(planTable).insert({user_id:uid,plan_data:p,...(planStrategy?{strategy_id:planStrategy}:{})}).select('plan_data').single();
      if(result.error||!result.data)throw new Error(result.error?.message||'El plan cambió en otro dispositivo. Recarga la página.');
      if(planOwner.current!==uid)return false;
      planRaw.current=result.data.plan_data;setSavedPlan(result.data.plan_data);return true;
    }catch(e:any){setPlanNotice('No se guardó MI PLAN: '+(e.message||''));return false;}finally{planLock.current=false;setPlanBusy(false);}
  }
  const [personalTradeJournal, setPersonalTradeJournal] = useState(false);
  const [journalHistoryCalendar,setJournalHistoryCalendar]=useState(false);
  const [journalCalendarMonth,setJournalCalendarMonth]=useState(()=>journalMonthIndex(Date.now()));
  const [journalCalendarTop,setJournalCalendarTop]=useState(0);
  const [officialHistoryCalendar,setOfficialHistoryCalendar]=useState(false);
  const [officialCalendarMonth,setOfficialCalendarMonth]=useState(()=>journalMonthIndex(Date.now()));
  const [officialCalendarTop,setOfficialCalendarTop]=useState(0);
  const journalCalendarHostRef=useRef<HTMLDivElement|null>(null);
  const journalCalendarAvailable=personalTradeJournal||tradeJournalMode==='REAL';
  const journalCalendarActive=journalCalendarAvailable&&(personalTradeJournal?journalHistoryCalendar:officialHistoryCalendar);
  const currentCalendarMonth=personalTradeJournal?journalCalendarMonth:officialCalendarMonth;
  const setCurrentCalendarMonth=personalTradeJournal?setJournalCalendarMonth:setOfficialCalendarMonth;
  const currentCalendarTop=personalTradeJournal?journalCalendarTop:officialCalendarTop;
  const setCurrentCalendarTop=personalTradeJournal?setJournalCalendarTop:setOfficialCalendarTop;
  const setCurrentHistoryCalendar=personalTradeJournal?setJournalHistoryCalendar:setOfficialHistoryCalendar;

  const [portalConfirm, setPortalConfirm] = useState<null | { type: 'deleteTrade'; tradeId: string } | { type: 'clearChat' }>(null);
  const [portalConfirmWorking, setPortalConfirmWorking] = useState(false);
  const [educationalTradeCount, setEducationalTradeCount] = useState('1000');
  const [educationalWinRate, setEducationalWinRate] = useState('86');
  const [educationalSeed, setEducationalSeed] = useState(41729);

  const [capitalCurveHoverIndex, setCapitalCurveHoverIndex] = useState<number | null>(null);
  const [capitalCurveDragging, setCapitalCurveDragging] = useState(false);
  const [strategyPanelHeight, setStrategyPanelHeight] = useState(310);
  const [simulatorChartHeight, setSimulatorChartHeight] = useState(270);
  const tradeSummarySplitRef = useRef<HTMLDivElement | null>(null);
  const simulatorSplitRef = useRef<HTMLDivElement | null>(null);
  const [tradeForm, setTradeForm] = useState<{ ticker: string; optionType: TradeOptionType; strategy: TradeStrategy; resultPct: string }>({
    ticker: '', optionType: 'CALL', strategy: DEFAULT_TRADE_STRATEGIES[0], resultPct: ''
  });
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const emojiPanelRef = useRef<HTMLDivElement | null>(null);
  const chatFileInputRef = useRef<HTMLInputElement | null>(null);
  const chatMessagesRef = useRef<ChatMessage[]>([]);
  const chatSoundEnabledRef = useRef(false);
  const userEmailRef = useRef('');
  const activeTabRef = useRef<'videos' | 'chatLive' | 'biblioteca'>('videos');
  const notifiedChatMessageIdsRef = useRef<Set<string>>(new Set());
  const chatAudioContextRef = useRef<AudioContext | null>(null);
  const originalDocumentTitleRef = useRef<string>('');
  const liveVideoIframeRef = useRef<HTMLIFrameElement | null>(null);
  const liveWatchingRef = useRef(false);
  const livePresenceUserIdRef = useRef<string>('');

useEffect(()=>{
  let alive=true;
  const loadMetricsSimulation=async()=>{
    const {data}=await supabase.from('admin_metrics_simulation_settings').select('enabled,students,present_live,paused,connected_now').eq('id',1).maybeSingle();
    if(alive && data) setMetricsSimulation({
      enabled:Boolean(data.enabled),students:Number(data.students||0),present_live:Number(data.present_live||0),
      paused:Number(data.paused||0),connected_now:Number(data.connected_now||0)
    });
  };
  loadMetricsSimulation();
  const timer=window.setInterval(loadMetricsSimulation,5000);
  return()=>{alive=false;window.clearInterval(timer);};
},[]);

// Reversible feature flag. If absent, Vimeo remains the original LIVE player.
  // This is a playback URL, never a WHIP ingest URL or a secret stream key.
  const cloudflareLiveUrl = useMemo(() => {
    const configured = String(process.env.NEXT_PUBLIC_CLOUDFLARE_LIVE_PLAYER_URL || '').trim();
    return isCloudflarePlayerUrl(configured) ? configured : '';
  }, []);
  const streamUrl = useMemo(() => 'https://vimeo.com/event/5863546/embed', []);

  const liveProviderSettingsKey = process.env.NEXT_PUBLIC_LIVE_PROVIDER_PREVIEW === 'true' ? 'live_stream_provider_preview' : 'live_stream_provider';
  const [liveProvider, setLiveProvider] = useState<'vimeo' | 'cloudflare'>('vimeo');
  useEffect(() => {
    let active = true;
    async function refreshProvider() {
      const { data, error } = await supabase.from('portal_settings').select('value').eq('key', liveProviderSettingsKey).maybeSingle();
      if (active && !error) setLiveProvider(data?.value === 'cloudflare' ? 'cloudflare' : 'vimeo');
    }
    refreshProvider();
    const interval = window.setInterval(refreshProvider, 5000);
    return () => { active = false; window.clearInterval(interval); };
  }, [liveProviderSettingsKey]);
  const isChatAdmin = useMemo(() => isChatAdminEmail(userEmail), [userEmail]);

  useEffect(() => {
    if (!isChatAdmin) return;
    let cancelled = false;
    const loadAdminStudentStats = async () => {
      const { data, error } = await supabase.rpc('admin_operational_students');
      if (cancelled || error) return;
      const rows = Array.isArray(data) ? data : [];
      setAdminStudentStats({
        total: rows.filter((row: any) => row?.access_active).length,
        paused: rows.filter((row: any) => row?.access_active && row?.is_paused).length,
      });
    };
    loadAdminStudentStats();
    const timer = window.setInterval(loadAdminStudentStats, 30000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [isChatAdmin]);


  async function loadTradeStrategies() {
    const { data, error } = await supabase
      .from('trade_strategies')
      .select('id,name')
      .eq('active', true)
      .order('sort_order', { ascending: true })
      .order('created_at', { ascending: true });
    if (error) return;
    setStrategyCatalog((data||[]).map((r:any)=>({id:String(r.id),name:String(r.name)})));
    const names = (data || []).map((row: any) => String(row.name || '').trim()).filter(Boolean);
    if (names.length) {
      setTradeStrategies(names);
      setTradeForm((prev) => names.includes(prev.strategy) ? prev : { ...prev, strategy: names[0] });
    }
  }

  async function loadTradeJournal(showLoading = false, requestedMode?: 'REAL' | 'EDUCATIONAL', requestedPersonal?: boolean) {
    const version=++journalLoadVersion.current;
    const isCurrent=()=>journalLoadVersion.current===version;
    const usePersonal=requestedPersonal??personalTradeJournal;
    if(showLoading)setTradeJournalLoading(true);
    setTradeJournalError(null);
    setPersonalTradeJournal(usePersonal);
    // A prior request for another view must never overwrite this view or show
    // another scope's rows while the personal history is loading.
    if((usePersonal&&!journalLoadedScope.current.startsWith('personal:'))||(!usePersonal&&journalLoadedScope.current.startsWith('personal:'))){
      setLiveTrades([]);journalLoadedScope.current='';
    }
    if(usePersonal)setTradeJournalMode('REAL');
    try{
      const {data:authData}=await supabase.auth.getUser();
      if(!isCurrent())return;
      const authUser=authData.user;
      const actualIsAdmin=isChatAdminEmail(authUser?.email||userEmail);
      if(usePersonal){
        if(!authUser?.id)throw new Error('Tu sesión no está disponible. Inicia sesión nuevamente.');
        const scope='personal:'+authUser.id;
        if(journalLoadedScope.current!==scope){
          setLiveTrades([]);journalLoadedScope.current='';
        }
        const rows=await loadCompletePersonalJournal(authUser.id,false,isCurrent);
        if(!isCurrent()||rows===null)return;
        setLiveTrades(rows);journalLoadedScope.current=scope;
        return;
      }

      let mode:'REAL'|'EDUCATIONAL'=requestedMode||tradeJournalMode;
      if(actualIsAdmin&&!requestedMode){
        const {data:modeSetting,error:modeError}=await supabase.from('portal_settings').select('value').eq('key','trade_journal_mode').maybeSingle();
        if(!isCurrent())return;
        mode=!modeError&&String(modeSetting?.value||'').toUpperCase()==='EDUCATIONAL'?'EDUCATIONAL':'REAL';
      }
      setTradeJournalMode(mode);
      if(mode==='EDUCATIONAL'){
        setLiveTrades([]);journalLoadedScope.current='educational';return;
      }
      const rows=await loadCompleteOfficialJournal(isCurrent);
      if(!isCurrent()||rows===null)return;
      setLiveTrades(rows);journalLoadedScope.current='official';
    }catch(error:any){
      if(isCurrent())setTradeJournalError((usePersonal?'No se pudo cargar la bitácora personal completa. Vuelve a abrirla. ':'No se pudo cargar la bitácora por modo. ')+(error?.message||''));
    }finally{
      if(isCurrent())setTradeJournalLoading(false);
    }
  }

  async function setTradeMode(mode: 'REAL' | 'EDUCATIONAL') {
    if (!personalTradeJournal && mode === tradeJournalMode) return;
    setPersonalTradeJournal(false);
    setTradeJournalError(null);
    setShowTradeForm(false);

    // Educational scenarios are local and must not depend on an admin RPC.
    setTradeJournalMode(mode);
    if (mode === 'EDUCATIONAL') {
      ++journalLoadVersion.current;
      journalLoadedScope.current='educational';
      setLiveTrades([]);
      setSimStartDate('');
      setSimEndDate('');
      setSimStrategy('ALL');
      setSimOptionType('ALL');
      setTradeJournalLoading(false);
      return;
    }
    await loadTradeJournal(true, 'REAL', false);
  }

  async function openPersonalTradeJournal() {
    setTradeJournalError(null);
    setShowTradeForm(false);
    setPersonalTradeJournal(true);
    setTradeJournalMode('REAL');
    await loadTradeJournal(true, 'REAL', true);
  }

  async function saveTradeJournalEntry() {
    const canSave = personalTradeJournal || (isChatAdmin && tradeJournalMode === 'REAL');
    if (!canSave || savingTrade || (personalTradeJournal && (!planReady || planLock.current))) return;
    if(personalTradeJournal&&(!selectedPlanStrategyName||tradeForm.strategy!==selectedPlanStrategyName)){setTradeJournalError('Selecciona la estrategia del plan activo.');return;}
    const ticker = tradeForm.ticker.trim().toUpperCase();
    const tracking=personalTradeJournal&&savedPlan?.active;
    const closing=Number(tradeClosingBalance.replace(/,/g,''));
    const resultPct=tracking&&savedPlan ? adjustedPlanReturn(savedPlan,tradeClosingBalance) : Number(String(tradeForm.resultPct).replace('%','').replace(',','.'));
    if(personalTradeJournal&&(!tradeClosingBalance.trim()||!Number.isFinite(closing)||closing<0)){setTradeJournalError('Introduce el saldo real después del trade.');return;}
    if(tracking&&resultPct===null){setTradeJournalError('Introduce un saldo final válido y verifica que la inversión recomendada sea mayor que cero.');return;}
    if (!ticker || resultPct===null || !Number.isFinite(resultPct) || (!tracking&&resultPct===0)) {
      setTradeJournalError('Completa el ticker y un resultado válido.');return;
    }
    setSavingTrade(true);
    setTradeJournalError(null);

    let error: any = null;

    if (tracking && savedPlan) {
      planLock.current=true;setPlanBusy(true);
      try {
        const slot=selectedSlot??projectedRows[0]?.at??null;
        const signature=JSON.stringify([ticker,tradeForm.optionType,tradeForm.strategy,closing,savedPlan,slot]);
        if(tradeAttempt.current?.signature!==signature)tradeAttempt.current={id:crypto.randomUUID(),signature};
        const result=await supabase.rpc(planStrategy?'save_student_strategy_plan_trade':'save_student_plan_trade_projected',{...(planStrategy?{p_strategy_id:planStrategy}:{}),p_trade_id:tradeAttempt.current.id,p_ticker:ticker,p_option_type:tradeForm.optionType,p_strategy:tradeForm.strategy,p_expected_plan:savedPlan,p_closing_balance:closing,p_projected_slot:slot});
        if(result.error)throw result.error;
        const loaded=await planQuery(supabase.from(planTable).select('plan_data').eq('user_id',planOwner.current)).single();
        if(loaded.error)throw loaded.error;
        planRaw.current=loaded.data.plan_data;setSavedPlan(loaded.data.plan_data);tradeAttempt.current=null;
      }catch(e:any){error=e;}
      finally{planLock.current=false;setPlanBusy(false);}
    } else if (personalTradeJournal) {
      const { data: authData } = await supabase.auth.getUser();
      if (!authData.user) {
        setTradeJournalError('Tu sesión no está disponible. Inicia sesión nuevamente.');
        setSavingTrade(false);
        return;
      }
      const result = await supabase.from('student_trade_journal').insert({
        user_id: authData.user.id,
        user_email: authData.user.email || userEmail || null,
        ticker,
        option_type: tradeForm.optionType,
        strategy: tradeForm.strategy,
        result_pct: resultPct,
        balance_after_trade: closing,
        ...(planStrategy?{plan_strategy_id:planStrategy}:{}),
      });
      error = result.error;
    } else {
      const result = await supabase.from('live_trade_journal').insert({
        ticker,
        option_type: tradeForm.optionType,
        strategy: tradeForm.strategy,
        result_pct: resultPct,
        live_session_id: activeLiveSession?.session_id || null,
        created_by_email: userEmail || null,
        trade_source: 'REAL',
      });
      error = result.error;
    }

    if (error) {
      setTradeJournalError(error.message || 'No se pudo guardar el trade.');
      setSavingTrade(false);
      return;
    }


    setSelectedSlot(null);setRaceNow(Date.now());
    setTradeClosingBalance('');
    setTradeForm((prev) => ({ ticker: '', optionType: 'CALL', strategy: prev.strategy, resultPct: '' }));
    setShowTradeForm(false);
    await loadTradeJournal(false, 'REAL', personalTradeJournal);
    setSavingTrade(false);
  }

  function deleteTradeJournalEntry(id: string) {
    const canDelete = personalTradeJournal || (isChatAdmin && tradeJournalMode === 'REAL');
    if (!canDelete || !id) return;
    setPortalConfirm({ type: 'deleteTrade', tradeId: id });
  }

  async function confirmDeleteTradeJournalEntry(id: string) {
    if (!id || portalConfirmWorking) return;
    setPortalConfirmWorking(true);
    setTradeJournalError(null);

    const { data: authData } = await supabase.auth.getUser();
    const authUser = authData.user;
    if (!authUser?.id) {
      setTradeJournalError('Tu sesión no está disponible. Inicia sesión nuevamente.');
      setPortalConfirmWorking(false);
      return;
    }

    const result = personalTradeJournal
      ? await supabase
          .from('student_trade_journal')
          .delete()
          .eq('id', id)
          .eq('user_id', authUser.id)
          .select('id')
      : await supabase
          .from('live_trade_journal')
          .delete()
          .eq('id', id)
          .select('id');

    if (result.error) {
      setTradeJournalError(result.error.message || 'No se pudo eliminar el trade.');
      setPortalConfirmWorking(false);
      return;
    }

    if (!Array.isArray(result.data) || result.data.length !== 1) {
      setTradeJournalError('El trade no fue eliminado en la base de datos. No se hicieron cambios.');
      setPortalConfirmWorking(false);
      return;
    }

    setLiveTrades((rows) => rows.filter((row) => row.id !== id));
    setPortalConfirm(null);
    setPortalConfirmWorking(false);
  }

  const liveTrades = useMemo<LiveTrade[]>(() => {
    if (personalTradeJournal || tradeJournalMode === 'REAL') return storedTrades.filter(t => t.trade_source !== 'EDUCATIONAL' && (!personalTradeJournal || (t.plan_strategy_id||'')===planStrategy));
    const clamp = (v: string, lo: number, hi: number) => Math.max(lo, Math.min(hi, Number(v.replace(',', '.')) || 0));
    const n = Math.round(clamp(educationalTradeCount, 10, 1000));
    const wins = Math.round(n * clamp(educationalWinRate, 0, 100) / 100);
    const g0 = clamp(simTp, 1, 100), l0 = clamp(simSl, 1, 100);
    let seed = educationalSeed;
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
    const outcomes = Array.from({length:n}, (_, i) => i < wins);
    for (let i=n-1;i>0;i--) { const j=Math.floor(random()*(i+1)); [outcomes[i],outcomes[j]]=[outcomes[j],outcomes[i]]; }
    const now = new Date();
    const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 15) - Math.floor((n-1)/3)*86400000;
    return outcomes.map((win,i): LiveTrade => ({id:`sim-${i}`,ticker:'SIM',option_type:random()<0.5?'CALL':'PUT',strategy:tradeStrategies[i%tradeStrategies.length] || 'Simulación',result_pct:win?g0:-l0,created_at:new Date(start+Math.floor(i/3)*86400000+(i%3)*3600000).toISOString(),trade_source:'EDUCATIONAL'})).reverse();
  }, [storedTrades, personalTradeJournal, planStrategy, tradeJournalMode, educationalTradeCount, educationalWinRate, educationalSeed, simTp, simSl, tradeStrategies]);

  useEffect(()=>{if(personalTradeJournal&&selectedPlanStrategyName)setTradeForm(v=>v.strategy===selectedPlanStrategyName?v:{...v,strategy:selectedPlanStrategyName});},[personalTradeJournal,selectedPlanStrategyName]);
  const [raceNow,setRaceNow]=useState(()=>Date.now());
  const [raceReal,setRaceReal]=useState<LiveTrade[]>([]);
  const [selectedSlot,setSelectedSlot]=useState<number|null>(null);
  useEffect(()=>{if(!showTradeForm)setSelectedSlot(null);},[showTradeForm]);
  useEffect(()=>{if(!showTradeJournal)return;const timer=window.setInterval(()=>setRaceNow(Date.now()),15000);setRaceNow(Date.now());return()=>window.clearInterval(timer);},[showTradeJournal]);
  useEffect(()=>{let alive=true;if(!planOwner.current||!planReady||!showTradeJournal)return;const uid=planOwner.current;const current=()=>alive&&planOwner.current===uid;void (async()=>{try{const rows=await loadCompletePersonalJournal(uid,true,current);if(current()&&rows!==null)setRaceReal(rows);}catch{/* Retain the last complete comparison if a refresh fails. */}})();return()=>{alive=false;};},[planReady,userEmail,showTradeJournal,savedPlan,storedTrades]);
  const projectedRows=useMemo(()=>savedPlan?.active&&savedPlan.baseline?projectionRows(savedPlan,raceNow,savedPlan.balance,savedPlan.peak,savedPlan.baseline.seed,savedPlan.consumed):[],[savedPlan,raceNow]);
  const tradeStats = useMemo(() => {
    const total = liveTrades.length;
    const winners = liveTrades.filter((t) => Number(t.result_pct) > 0);
    const losers = liveTrades.filter((t) => Number(t.result_pct) < 0);
    const sum = liveTrades.reduce((acc, t) => acc + Number(t.result_pct || 0), 0);
    const avg = total ? sum / total : 0;
    const byStrategy = tradeStrategies.map((strategy) => {
      const rows = liveTrades.filter((t) => t.strategy === strategy);
      const wins = rows.filter((t) => Number(t.result_pct) > 0);
      const losses = rows.filter((t) => Number(t.result_pct) < 0);
      const result = rows.reduce((acc, t) => acc + Number(t.result_pct || 0), 0);
      const avgWin = wins.length ? wins.reduce((a, t) => a + Number(t.result_pct), 0) / wins.length : 0;
      const avgLoss = losses.length ? losses.reduce((a, t) => a + Number(t.result_pct), 0) / losses.length : 0;
      return { strategy, total: rows.length, wins: wins.length, losses: losses.length, winRate: rows.length ? (wins.length / rows.length) * 100 : 0, result, avgWin, avgLoss };
    });
    return { total, winners: winners.length, losers: losers.length, winRate: total ? (winners.length / total) * 100 : 0, sum, avg, byStrategy };
  }, [liveTrades, tradeStrategies]);

  const capitalSimulation = useMemo(() => {
    const initial = Math.max(0, Number(String(simCapital).replace(',', '.')) || 0);
    const pct = Math.min(100, Math.max(0, Number(String(simPercent).replace(',', '.')) || 0)) / 100;
    const nyDateKey = (iso: string) => {
      const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(iso));
      const get = (t: string) => parts.find((x) => x.type === t)?.value || '';
      return `${get('year')}-${get('month')}-${get('day')}`;
    };
    const trades = [...liveTrades].filter((t) => {
      const d = nyDateKey(t.created_at);
      return (!simStartDate || d >= simStartDate) && (!simEndDate || d <= simEndDate) && (simStrategy === 'ALL' || t.strategy === simStrategy) && (simOptionType === 'ALL' || t.option_type === simOptionType);
    }).sort((a,b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()) .map(t => ({ ...t, result_pct: Number(t.result_pct) > 0 ? Number(simTp) : Number(t.result_pct) < 0 ? -Number(simSl) : 0 }));
    let balance = initial, peak = initial, protectedInvestment = initial * pct, maxDrawdown = 0, investedSum = 0;
    const rows = trades.map((t, index) => {
      let investment = 0;
      let note = '';
      if (simMode === 'fixed') investment = Math.min(initial * pct, balance);
      if (simMode === 'compound') investment = balance * pct;
      if (simMode === 'limited') {
        investment = Math.min(peak * pct, balance * effectiveSimLimit / 100);
        note = investment < peak * pct ? 'Límite activo' : 'Monto protegido';
      }
      if (simMode === 'protected') {
        if (balance < protectedInvestment) {
          protectedInvestment = balance * pct;
          note = 'Reajuste por reserva agotada';
        }
        investment = protectedInvestment;
      }
      const before = balance;
      const pnl = investment * (Number(t.result_pct || 0) / 100);
      balance = Math.max(0, balance + pnl);
      investedSum += investment;
      if (balance > peak) {
        peak = balance;
        if (simMode === 'protected') protectedInvestment = peak * pct;
        if (!note && simMode === 'protected') note = 'Nuevo máximo';
      } else if (simMode === 'protected' && !note) note = 'Monto protegido';
      const dd = peak > 0 ? ((peak - balance) / peak) * 100 : 0;
      maxDrawdown = Math.max(maxDrawdown, dd);
      return { ...t, index: index + 1, before, investment, pnl, balance, drawdown: dd, note };
    });
    const finalBalance = rows.length ? rows[rows.length - 1].balance : initial;
    return { initial, trades, rows, finalBalance, profit: finalBalance - initial, returnPct: initial > 0 ? ((finalBalance - initial) / initial) * 100 : 0, maxDrawdown, avgInvestment: rows.length ? investedSum / rows.length : 0 };
  }, [liveTrades, simCapital, simMode, simPercent, simStrategy, simOptionType, simStartDate, simEndDate, simTp, simSl, effectiveSimLimit]);

  const comparison = useMemo(() => {
    const initial=capitalSimulation.initial;
    const pct=Math.max(0,Math.min(100,Number(simPercent.replace(',','.'))||0))/100;
    const fixed=initial*pct;
    return ['fixed','compound','protected','limited'].map(mode=>{
      let balance=initial, peak=initial, dd=0, protectedAmount=initial*pct;
      const values=[initial], drawdowns=[0];
      for(const t of capitalSimulation.trades){
        if(mode==='protected' && balance<protectedAmount) protectedAmount=balance*pct;
        const amount=Math.min(balance,mode==='fixed'?fixed:mode==='compound'?balance*pct:mode==='limited'?Math.min(peak*pct,balance*effectiveSimLimit/100):protectedAmount);
        balance=Math.max(0,balance+amount*Number(t.result_pct||0)/100);
        if(balance>peak){peak=balance;protectedAmount=peak*pct;}
        const d=peak?100*(peak-balance)/peak:0; dd=Math.max(dd,d); values.push(balance);drawdowns.push(d);
      }
      return {mode,balance,dd,values,drawdowns};
    });
  },[capitalSimulation,simPercent,effectiveSimLimit]);

  const capitalGainLoss = useMemo(() => {
    const totalGains = capitalSimulation.rows.reduce((sum, row) => sum + (row.pnl > 0 ? row.pnl : 0), 0);
    const totalLosses = capitalSimulation.rows.reduce((sum, row) => sum + (row.pnl < 0 ? Math.abs(row.pnl) : 0), 0);
    const net = totalGains - totalLosses;
    const gross = totalGains + totalLosses;
    const ratio = gross > 0 ? (totalGains / gross) * 100 : 0;
    return { totalGains, totalLosses, net, ratio };
  }, [capitalSimulation.rows]);

  function openProjectedJournalTrade(r:ProjectedTrade){
    if(!personalTradeJournal)return;
    setSelectedSlot(r.at);
    setTradeForm(v=>({...v,ticker:'',optionType:r.type,resultPct:''}));
    setTradeClosingBalance('');
    setShowTradeForm(true);
  }

  function beginJournalCalendarResize(e:any){
    e.preventDefault();
    const handle=e.currentTarget as HTMLDivElement;
    const host=journalCalendarHostRef.current;
    const panel=handle.parentElement;
    if(!host||!panel)return;
    handle.setPointerCapture(e.pointerId);
    const startY=e.clientY;
    const startTop=Math.max(0,panel.getBoundingClientRect().top-host.getBoundingClientRect().top);
    const onMove=(event:PointerEvent)=>{
      const maxTop=Math.max(0,host.clientHeight-360);
      setCurrentCalendarTop(Math.max(0,Math.min(maxTop,startTop+event.clientY-startY)));
    };
    const onEnd=()=>{
      handle.removeEventListener('pointermove',onMove);
      handle.removeEventListener('pointerup',onEnd);
      handle.removeEventListener('pointercancel',onEnd);
      handle.removeEventListener('lostpointercapture',onEnd);
    };
    handle.addEventListener('pointermove',onMove);
    handle.addEventListener('pointerup',onEnd);
    handle.addEventListener('pointercancel',onEnd);
    handle.addEventListener('lostpointercapture',onEnd);
  }

  function journalCalendarResizeKey(e:any){
    if(!['ArrowUp','ArrowDown','Home','End'].includes(e.key))return;
    e.preventDefault();
    const maxTop=Math.max(0,(journalCalendarHostRef.current?.clientHeight||0)-360);
    setCurrentCalendarTop(current=>e.key==='Home'?0:e.key==='End'?maxTop:Math.max(0,Math.min(maxTop,current+(e.key==='ArrowUp'?-36:36))));
  }

  function beginStrategyPanelResize(e: any) {
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const startY = e.clientY;
    const startHeight = strategyPanelHeight;
    const onMove = (event: PointerEvent) => {
      const hostHeight = tradeSummarySplitRef.current?.clientHeight || 620;
      const maxHeight = Math.max(180, hostHeight - 150);
      setStrategyPanelHeight(Math.max(0, Math.min(maxHeight, startHeight + (event.clientY - startY))));
    };
    const onEnd = () => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onEnd);
      handle.removeEventListener('pointercancel', onEnd);
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onEnd);
    handle.addEventListener('pointercancel', onEnd);
  }

  function beginSimulatorResize(e: any) {
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const startY = e.clientY;
    const startHeight = simulatorChartHeight;
    const onMove = (event: PointerEvent) => {
      const hostHeight = simulatorSplitRef.current?.clientHeight || 720;
      const maxHeight = Math.max(210, hostHeight - 360);
      setSimulatorChartHeight(Math.max(-Math.max(0,hostHeight-90), Math.min(maxHeight, startHeight + (event.clientY - startY))));
    };
    const onEnd = () => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onEnd);
      handle.removeEventListener('pointercancel', onEnd);
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onEnd);
    handle.addEventListener('pointercancel', onEnd);
  }

  async function loadPauseStatus(userId: string, showLoading = false) {
    if (showLoading) setPauseStatusLoading(true);

    const { data, error } = await supabase
      .from('class_pause_state')
      .select('is_paused')
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      // En la carga inicial fallamos de forma segura.
      // En refrescos silenciosos conservamos el último estado conocido
      // para evitar que el LIVE parpadee por una consulta lenta o temporal.
      if (showLoading) {
        setClassesPaused(true);
        setPauseStatusLoading(false);
      }
      return;
    }

    setClassesPaused(Boolean(data?.is_paused));
    if (showLoading) setPauseStatusLoading(false);
  }

  async function loadActiveLiveSession(showLoading = false) {
    if (showLoading) setLiveSessionLoading(true);

    const { data, error } = await supabase.rpc('get_active_live_class');
    if (error) {
      if (showLoading) setLiveSessionLoading(false);
      return;
    }

    const row = Array.isArray(data) ? data[0] : data;
    const nextSession = row?.session_id
      ? { session_id: String(row.session_id), session_started_at: String(row.session_started_at || '') }
      : null;

    setActiveLiveSession((current) => {
      if (current?.session_id === nextSession?.session_id) return current;
      return nextSession;
    });

    if (showLoading) setLiveSessionLoading(false);
  }

  async function runAdminLiveAction() {
    if (!isChatAdmin || !adminLiveAction || adminLiveWorking) return;
    setAdminLiveWorking(true);
    setAdminLiveNotice(null);

    const rpcName = adminLiveAction === 'start' ? 'admin_start_live_class' : 'admin_end_live_class';
    const { error } = await supabase.rpc(rpcName);

    if (error) {
      setAdminLiveNotice(error.message || 'No se pudo actualizar la sesión LIVE.');
      setAdminLiveWorking(false);
      return;
    }

    const completedAction = adminLiveAction;
    setAdminLiveAction(null);
    await loadActiveLiveSession();
    setAdminLiveNotice(completedAction === 'start' ? 'Clase LIVE iniciada correctamente.' : 'Clase LIVE finalizada correctamente.');
    setAdminLiveWorking(false);
  }

  function liveSessionElapsed() {
    if (!activeLiveSession?.session_started_at) return '';
    const started = new Date(activeLiveSession.session_started_at).getTime();
    if (!Number.isFinite(started)) return '';
    const elapsed = Math.max(0, Date.now() - started);
    const totalSeconds = Math.floor(elapsed / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  async function loadLiveAttendance(liveSessionId: string) {
    if (!liveSessionId || isChatAdmin) {
      setLiveAttendanceConfirmed(Boolean(isChatAdmin));
      setLiveAttendanceLoading(false);
      return;
    }

    setLiveAttendanceLoading(true);

    try {
      const { data: authData } = await supabase.auth.getUser();
      const user = authData.user;

      if (!user) {
        setLiveAttendanceConfirmed(false);
        return;
      }

      const { data, error } = await supabase
        .from('live_class_attendance')
        .select('confirmed_at')
        .eq('user_id', user.id)
        .eq('live_class_id', liveSessionId)
        .maybeSingle();

      setLiveAttendanceConfirmed(!error && Boolean(data?.confirmed_at));
    } finally {
      setLiveAttendanceLoading(false);
    }
  }

  async function confirmLiveAttendance() {
    if (
      !selectedVideo?.is_live ||
      !activeLiveSession?.session_id ||
      classesPaused ||
      pauseStatusLoading ||
      liveAttendanceLoading
    ) return;

    setLiveAttendanceLoading(true);
    setAttendanceError(null);

    const { error } = await supabase.rpc('confirm_live_class_attendance', {
      p_live_class_id: activeLiveSession.session_id,
      p_user_name: userName || null,
    });

    if (error) {
      setLiveAttendanceLoading(false);

      if (String(error.message || '').includes('CLASSES_PAUSED')) {
        setClassesPaused(true);
        setShowAttendanceModal(false);
        return;
      }

      if (
        String(error.message || '').includes('NO_ACTIVE_LIVE_CLASS') ||
        String(error.message || '').includes('LIVE_CLASS_NOT_ACTIVE')
      ) {
        setActiveLiveSession(null);
        setShowAttendanceModal(false);
        setAttendanceError(null);
        return;
      }

      setAttendanceError('No pudimos confirmar tu asistencia. Intenta nuevamente.');
      return;
    }

    setLiveAttendanceConfirmed(true);
    setShowAttendanceModal(false);
    setLiveAttendanceLoading(false);
  }

  const selectedVideo = useMemo(() => {
    const original = videos.find((video) => video.id === selectedVideoId) || null;
    if (!original?.is_live) return original;
    // Vimeo is the safe default; Cloudflare requires an explicitly configured valid playback URL.
    return liveProvider === 'cloudflare' && cloudflareLiveUrl
      ? { ...original, video_url: cloudflareLiveUrl }
      : original;
  }, [videos, selectedVideoId, liveProvider, cloudflareLiveUrl, streamUrl]);


  const selectedLibraryItem = useMemo(
    () => LIBRARY_ITEMS.find((item) => item.id === selectedLibraryItemId) || null,
    [selectedLibraryItemId]
  );

function openLibraryItem(item: LibraryItem) {
if (selectedLibraryItemId === item.id && item.kind !== 'download') {    setSelectedLibraryItemId(null);
    setActiveLibraryVideo(null);
    setActiveImageUrl(null);
    setActiveImageTitle(null);
    return;
  }

  setSelectedLibraryItemId(item.id);

  if (item.kind === 'download') {
    setActiveLibraryVideo(null);
    setActiveImageUrl(null);
    setActiveImageTitle(null);

    if (item.url.startsWith('http')) {
      window.open(item.url, '_blank', 'noopener,noreferrer');
      return;
    }

if (typeof window !== 'undefined') {
  const link = document.createElement('a');
  link.href = encodeURI(item.url);
  link.download = item.url.split('/').pop() || item.title;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

    return;
  }

  if (item.kind === 'video') {
    setActiveImageUrl(null);
    setActiveImageTitle(null);
    setActiveLibraryVideo(item);
    return;
  }

  setActiveLibraryVideo(null);
  setActiveImageUrl(item.url);
  setActiveImageTitle(item.title);
}

  const visibleLibraryVideos = useMemo(() => {
    if (!isEditingProfile) return videos;
    const liveOnly = videos.filter((video) => video.is_live);
    return liveOnly.length ? liveOnly : videos.slice(0, 1);
  }, [isEditingProfile, videos]);

  const nextScheduledClass = useMemo(() => {
    const now = Date.now();
    return (
      videos
        .filter((video) => video.is_live && video.published_at)
        .filter((video) => {
          const ts = new Date(video.published_at as string).getTime();
          return !Number.isNaN(ts) && ts > now;
        })
        .sort((a, b) => {
          const aTs = new Date(a.published_at as string).getTime();
          const bTs = new Date(b.published_at as string).getTime();
          return aTs - bTs;
        })[0] || null
    );
  }, [videos]);

  async function loadLibraryVideos(accessStartValue: string | null, planValue?: string | null) {
    const query = supabase
      .from('class_videos')
      .select('id,title,description,video_url,published_at,class_date,is_live,is_published')
      .eq('is_published', true)
      .order('published_at', { ascending: false });

    const shouldFilterByPurchaseDate =
      String(planValue || '').toUpperCase() === 'WEEKLY';

    if (accessStartValue && shouldFilterByPurchaseDate) {
      query.or(`is_live.eq.true,and(is_live.eq.false,published_at.gte.${accessStartValue})`);
    }

const { data, error } = await query;
if (error) throw error;

const normalized = normalizeLibraryVideos((data || []) as Partial<ClassVideo>[], streamUrl);
// Override only the LIVE playback destination; Vimeo replay rows are untouched.
return normalized;
  }

  async function syncAccessForEmail(email: string) {
    const access = await getLiveAccessByEmail(email);
    setAccessActive(access.active);
    setAccessPlan(access.plan ?? null);
    setClassesRemaining(access.classesRemaining ?? null);
    setAccessStartAt(access.accessStartAt ?? null);
    setLastClassWarning(Boolean(access.lastClassWarning));

    if (access.active) {
      const normalizedVideos = await loadLibraryVideos(access.accessStartAt ?? null, access.plan ?? null).catch(() => {
        const liveOnly = buildLiveVideo(streamUrl);
        return liveOnly ? [liveOnly] : [];
      });

      setVideos(normalizedVideos);

      const preferred = normalizedVideos.find((video) => video.is_live) || normalizedVideos[0] || null;
      setSelectedVideoId(preferred?.id || null);
    } else {
      setVideos([]);
      setSelectedVideoId(null);
    }

    return access.active;
  }

  useEffect(() => {
    setNowText(formatNYTime());
    setNyDateText(formatNYDate());
    const interval = window.setInterval(() => {
      setNowText(formatNYTime());
      setNyDateText(formatNYDate());
    }, 1000);

    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    loadTradeJournal(true);
    loadTradeStrategies();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    loadTodayClassTopic();
    const interval = window.setInterval(loadTodayClassTopic, 30000);
    return () => window.clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let mounted = true;

    async function run() {
      try {
        const { data } = await supabase.auth.getUser();
        const user = data.user;

        if (!user) {
          router.replace('/login?next=/dashboard');
          return;
        }

        const isValidSession = await validateSingleSession(user.id);

        if (!isValidSession) {
          await supabase.auth.signOut();
          clearLocalSessionToken();
          router.replace('/login?reason=other_device');
          return;
        }

        const email = user.email || '';
        const access = await getLiveAccessByEmail(email);
        await loadPauseStatus(user.id, true);

        if (!mounted) return;

        const nextDisplayName = getDisplayName(user);

        setUserEmail(email);
        setUserName(nextDisplayName);
        const initialPhone = String(user.user_metadata?.phone || '');
        const initialSplitPhone = splitPhone(initialPhone);

        setProfileForm({
          fullName: String(user.user_metadata?.full_name || user.user_metadata?.name || ''),
          phone: initialPhone,
          email,
        });
        setSelectedCountryCode(initialSplitPhone.code);
        setPhoneLocal(initialSplitPhone.number);
        setAccessActive(access.active);
        setAccessPlan(access.plan ?? null);
        setClassesRemaining(access.classesRemaining ?? null);
        setAccessStartAt(access.accessStartAt ?? null);
        setLastClassWarning(Boolean(access.lastClassWarning));

        if (access.active) {
          const normalizedVideos = await loadLibraryVideos(access.accessStartAt ?? null, access.plan ?? null).catch(() => {
            const liveOnly = buildLiveVideo(streamUrl);
            return liveOnly ? [liveOnly] : [];
          });
          if (!mounted) return;

          setVideos(normalizedVideos);

          const preferred = normalizedVideos.find((video) => video.is_live) || normalizedVideos[0] || null;
          setSelectedVideoId(preferred?.id || null);
        }

        setLoading(false);
      } catch (e: any) {
        if (!mounted) return;
        setError(e?.message || 'No se pudo cargar el portal.');
        setLoading(false);
      }
    }

    run();

    return () => {
      mounted = false;
    };
  }, [router, streamUrl, cloudflareLiveUrl]);

  useEffect(() => {
    setVideoUnavailable(false);
  }, [selectedVideoId]);

  useEffect(() => {
    setShowAttendanceModal(false);
    setAttendanceError(null);

    if (!selectedVideo?.is_live) {
      setLiveAttendanceConfirmed(false);
      return;
    }

    if (isChatAdmin) {
      setLiveAttendanceConfirmed(true);
      return;
    }

    if (!activeLiveSession?.session_id) {
      setLiveAttendanceConfirmed(false);
      return;
    }

    setLiveAttendanceConfirmed(false);
    loadLiveAttendance(activeLiveSession.session_id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedVideoId, isChatAdmin, activeLiveSession?.session_id]);

  useEffect(() => {
    if (!userEmail) return;

    let cancelled = false;

    async function refreshPauseStatus() {
      const { data } = await supabase.auth.getUser();
      const user = data.user;
      if (!user || cancelled) return;
      await loadPauseStatus(user.id);
    }

    const interval = window.setInterval(refreshPauseStatus, 10000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [userEmail]);

  useEffect(() => {
    if (!userEmail || !accessActive) return;

    let cancelled = false;

    async function refreshLiveSession() {
      if (cancelled) return;
      await loadActiveLiveSession();
    }

    loadActiveLiveSession(true);
    const interval = window.setInterval(refreshLiveSession, 5000);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userEmail, accessActive]);

  useEffect(() => {
    if (activeTab !== 'biblioteca') return;
    if (!selectedLibraryItemId && LIBRARY_ITEMS.length) {
      setSelectedLibraryItemId(LIBRARY_ITEMS[0].id);
    }
  }, [activeTab, selectedLibraryItemId]);

  useEffect(() => {
    const interval = window.setInterval(async () => {
      const { data } = await supabase.auth.getUser();
      const user = data.user;

      if (!user) return;

      const isValidSession = await validateSingleSession(user.id);

      if (!isValidSession) {
        await supabase.auth.signOut();
        clearLocalSessionToken();
        router.replace('/login?reason=other_device');
      }
    }, 10000);

    return () => window.clearInterval(interval);
  }, [router]);



  useEffect(() => {
    chatSoundEnabledRef.current = chatSoundEnabled;
  }, [chatSoundEnabled]);

  useEffect(() => {
    userEmailRef.current = String(userEmail || '').trim().toLowerCase();
  }, [userEmail]);

  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  function clearSelectedChatImage() {
    setChatImageFile(null);
    if (chatFileInputRef.current) {
      chatFileInputRef.current.value = '';
    }
  }

  function attachChatImage(file: File) {
    try {
      const safeFile = sanitizeChatImage(file);
      setChatError(null);
      setChatImageFile(safeFile);
    } catch (e: any) {
      setChatError(e?.message || 'No se pudo adjuntar la imagen.');
    }
  }

  function handleChatFileSelection(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    attachChatImage(file);
  }

  function handleChatPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const imageItem = Array.from(e.clipboardData.items).find((item) => item.type.startsWith('image/'));
    if (!imageItem) return;

    const file = imageItem.getAsFile();
    if (!file) return;

    e.preventDefault();
    attachChatImage(file);
  }

  function handleChatDragOver(e: DragEvent<HTMLFormElement>) {
    const hasImageFile = Array.from(e.dataTransfer.items || []).some((item) => item.type.startsWith('image/'));
    if (!hasImageFile) return;

    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setIsDragOverChat(true);
  }

  function handleChatDragLeave(e: DragEvent<HTMLFormElement>) {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setIsDragOverChat(false);
    }
  }

  function handleChatDrop(e: DragEvent<HTMLFormElement>) {
    const imageFile = Array.from(e.dataTransfer.files || []).find((file) => file.type.startsWith('image/'));
    if (!imageFile) return;

    e.preventDefault();
    setIsDragOverChat(false);
    attachChatImage(imageFile);
  }

  async function toggleChatSound() {
    if (chatSoundEnabledRef.current || chatSoundEnabled) {
      chatSoundEnabledRef.current = false;
      setChatSoundEnabled(false);
      return;
    }

    try {
      if (typeof window !== 'undefined') {
        const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
        if (AudioContextClass && !chatAudioContextRef.current) {
          chatAudioContextRef.current = new AudioContextClass();
        }

        if (chatAudioContextRef.current?.state === 'suspended') {
          await chatAudioContextRef.current.resume();
        }

        if (browserCanNotify() && Notification.permission === 'default') {
          Notification.requestPermission().catch(() => undefined);
        }
      }

      chatSoundEnabledRef.current = true;
      setChatSoundEnabled(true);
      window.setTimeout(() => {
        playChatNotificationSound(true);
      }, 120);
    } catch {
      chatSoundEnabledRef.current = true;
      setChatSoundEnabled(true);
    }
  }

  function playChatNotificationSound(force = false) {
    if ((!force && !chatSoundEnabledRef.current) || typeof window === 'undefined') return;

    try {
      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
      const audioContext = chatAudioContextRef.current || (AudioContextClass ? new AudioContextClass() : null);
      if (!audioContext) return;

      chatAudioContextRef.current = audioContext;

      if (audioContext.state === 'suspended') {
        audioContext.resume().catch(() => undefined);
      }

      // Sonido #1: ping brillante de dos notas, diseñado para sobresalir
      // claramente sobre el audio de la clase sin ser largo ni molesto.
      const now = audioContext.currentTime + 0.01;
      const masterGain = audioContext.createGain();
      const compressor = audioContext.createDynamicsCompressor();

      compressor.threshold.setValueAtTime(-18, now);
      compressor.knee.setValueAtTime(12, now);
      compressor.ratio.setValueAtTime(5, now);
      compressor.attack.setValueAtTime(0.003, now);
      compressor.release.setValueAtTime(0.18, now);

      masterGain.gain.setValueAtTime(0.0001, now);
      masterGain.gain.exponentialRampToValueAtTime(0.95, now + 0.008);
      masterGain.gain.setValueAtTime(0.95, now + 0.30);
      masterGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.48);
      masterGain.connect(compressor);
      compressor.connect(audioContext.destination);

      const notes = [
        { offset: 0.00, duration: 0.16, frequencies: [880, 1760], level: 0.86 },
        { offset: 0.13, duration: 0.25, frequencies: [1175, 2350], level: 0.92 },
      ];

      notes.forEach(({ offset, duration, frequencies, level }) => {
        frequencies.forEach((frequency, harmonicIndex) => {
          const oscillator = audioContext.createOscillator();
          const gain = audioContext.createGain();
          const startAt = now + offset;
          const endAt = startAt + duration;

          oscillator.type = 'sine';
          oscillator.frequency.setValueAtTime(frequency, startAt);

          gain.gain.setValueAtTime(0.0001, startAt);
          gain.gain.exponentialRampToValueAtTime(level / (harmonicIndex + 1), startAt + 0.006);
          gain.gain.exponentialRampToValueAtTime(0.0001, endAt);

          oscillator.connect(gain);
          gain.connect(masterGain);
          oscillator.start(startAt);
          oscillator.stop(endAt + 0.01);
        });
      });
    } catch {
      // Some browsers block audio until the user clicks "Activar sonido".
    }
  }

  function showBrowserChatNotification(message: ChatMessage) {
    if (!browserCanNotify() || Notification.permission !== 'granted') return;

    const sender = message.user_name || 'Estudiante';
    const body = message.body ? message.body.slice(0, 120) : 'Envió una imagen en el chat.';

    try {
      const notification = new Notification(`Nuevo mensaje de ${sender}`, {
        body,
        icon: '/favicon.ico',
        tag: `live-chat-${message.id}`,
      });

      notification.onclick = () => {
        window.focus();
        setActiveTab('chatLive');
        notification.close();
      };
    } catch {
      // Ignore notification errors.
    }
  }

  function notifyIncomingChatMessage(message: ChatMessage) {
    const messageId = String(message.id || '');
    if (!messageId) return;

    const senderEmail = String(message.user_email || '').trim().toLowerCase();
    const currentEmail = userEmailRef.current;
    const isOwnMessage = Boolean(currentEmail && senderEmail && senderEmail === currentEmail);

    if (isOwnMessage || notifiedChatMessageIdsRef.current.has(messageId)) return;

    notifiedChatMessageIdsRef.current.add(messageId);

    playChatNotificationSound();
    showBrowserChatNotification(message);

    const pageIsHidden = typeof document !== 'undefined' && document.visibilityState !== 'visible';

    if (activeTabRef.current !== 'chatLive' || pageIsHidden) {
      setUnreadChatCount((count) => count + 1);
    }
  }

  async function loadChatMessages(options?: { silent?: boolean; notify?: boolean }) {
    const silent = Boolean(options?.silent);
    const shouldNotify = options?.notify !== false;

    if (!silent) {
      setChatLoading(true);
    }

    setChatError(null);

    const { data, error } = await supabase
      .from('live_chat_messages')
      .select('id,user_email,user_name,body,image_url,created_at')
      .order('created_at', { ascending: true })
      .limit(100);

    if (error) {
      if (!silent) {
        setChatMessages([]);
      }

      setChatError('No se pudo cargar el chat en vivo. Reintentando automáticamente...');
      setChatLoading(false);
      setChatRealtimeStatus('reconectando');
      return;
    }

    const nextMessages = (data || []) as ChatMessage[];
    const previousMessages = chatMessagesRef.current;
    const previousIds = new Set(previousMessages.map((item) => item.id));

    chatMessagesRef.current = nextMessages;
    setChatMessages(nextMessages);
    setChatLoading(false);
    setChatRealtimeStatus('conectado');

    // Primera carga: solo establece la base actual del chat. No debe sonar por mensajes viejos.
    if (!previousMessages.length) {
      nextMessages.forEach((message) => {
        if (message.id) notifiedChatMessageIdsRef.current.add(message.id);
      });
      return;
    }

    if (!shouldNotify) return;

    const newMessages = nextMessages.filter((message) => {
      const messageId = String(message.id || '');
      return Boolean(messageId && !previousIds.has(messageId));
    });

    newMessages.forEach((message) => {
      notifyIncomingChatMessage(message);
    });

    if (notifiedChatMessageIdsRef.current.size > 300) {
      const latestIds = nextMessages.slice(-120).map((message) => message.id).filter(Boolean);
      notifiedChatMessageIdsRef.current = new Set(latestIds);
    }
  }

  async function sendChatMessage(e: FormEvent) {
    e.preventDefault();

    const body = chatInput.trim();
    if ((!body && !chatImageFile) || sendingChat) return;

    setSendingChat(true);
    setChatError(null);

    try {
      let imageUrl: string | null = null;

      if (chatImageFile) {
        imageUrl = await uploadChatImage(chatImageFile);
      }

      const payload = {
        user_email: userEmail || null,
        user_name: userName || 'Estudiante',
        body,
        image_url: imageUrl,
      };

      const { error } = await supabase.from('live_chat_messages').insert(payload);

      if (error) {
        throw error;
      }

      setChatInput('');
      clearSelectedChatImage();
    } catch (e: any) {
      setChatError(e?.message || 'No se pudo enviar el mensaje.');
    } finally {
      setSendingChat(false);
    }
  }

  async function deleteChatMessage(messageId: string, ownerEmail?: string | null) {
    const owner = String(ownerEmail || '').trim().toLowerCase();
    const current = String(userEmail || '').trim().toLowerCase();
    const canDelete = Boolean(messageId) && (isChatAdmin || (owner && current && owner === current));

    if (!canDelete || deletingMessageId || clearingChat) return;

    setDeletingMessageId(messageId);
    setChatError(null);

    const { error } = await supabase
      .from('live_chat_messages')
      .delete()
      .eq('id', messageId);

    if (error) {
      setChatError('No se pudo eliminar el mensaje.');
      setDeletingMessageId(null);
      return;
    }

    setChatMessages((prev) => prev.filter((item) => item.id !== messageId));
    setDeletingMessageId(null);
  }

  function clearAllChatMessages() {
    if (!isChatAdmin || clearingChat || deletingMessageId || !chatMessages.length) return;
    setPortalConfirm({ type: 'clearChat' });
  }

  async function confirmClearAllChatMessages() {
    if (!isChatAdmin || clearingChat || deletingMessageId || !chatMessages.length || portalConfirmWorking) return;

    setPortalConfirmWorking(true);
    setClearingChat(true);
    setChatError(null);

    const { error } = await supabase
      .from('live_chat_messages')
      .delete()
      .not('id', 'is', null);

    if (error) {
      setChatError(`No se pudo borrar todo el chat. ${error.message || ''}`.trim());
      setClearingChat(false);
      setPortalConfirmWorking(false);
      return;
    }

    setChatMessages([]);
    setClearingChat(false);
    setPortalConfirm(null);
    setPortalConfirmWorking(false);
  }


  async function publishLivePresence(isWatching = liveWatchingRef.current) {
    if (!accessActive || !userEmail) return;

    try {
      const { data } = await supabase.auth.getUser();
      const user = data.user;
      if (!user) return;

      livePresenceUserIdRef.current = user.id;
      liveWatchingRef.current = Boolean(isWatching && selectedVideo?.is_live);

      await supabase.from('live_audience_presence').upsert(
        {
          user_id: user.id,
          user_email: user.email || userEmail || null,
          user_name: userName || getDisplayName(user),
          is_watching: liveWatchingRef.current,
          last_seen: new Date().toISOString(),
        },
        { onConflict: 'user_id' }
      );
    } catch {
      // Presence is auxiliary and must never interrupt the portal.
    }
  }

  async function loadLiveAudience() {
    if (!isChatAdmin) return;


    const cutoff = new Date(Date.now() - 45_000).toISOString();
    const { data, error } = await supabase
      .from('live_audience_presence')
      .select('user_id,user_email,user_name,is_watching,last_seen')
      .gte('last_seen', cutoff)
      .order('last_seen', { ascending: false });

    if (error) {
      return;
    }

    const rows = (data || []) as LiveAudiencePresence[];
    setLiveAudience(rows);
    const watchingNow = rows.filter((row) => row.is_watching).length;
    setLiveAudiencePeak((peak) => Math.max(peak, watchingNow));
  }

  function subscribeToVimeoPlaybackEvents() {
    const iframe = liveVideoIframeRef.current;
    if (!iframe?.contentWindow || !selectedVideo?.is_live || isCloudflarePlayerUrl(selectedVideo.video_url)) return;

    ['play', 'pause', 'ended'].forEach((eventName) => {
      iframe.contentWindow?.postMessage(
        { method: 'addEventListener', value: eventName },
        '*'
      );
    });
  }

  async function loadTodayClassTopic() {
    const { data, error } = await supabase
      .from('portal_settings')
      .select('value')
      .eq('key', TODAY_CLASS_TOPIC_KEY)
      .maybeSingle();

    if (!error) {
      const topic = String(data?.value || '').trim();
      setTodayClassTopic(topic || 'Tema pendiente de publicación');
    }
  }

  useEffect(() => {
    if (!accessActive || !userEmail) return;

    publishLivePresence(false);
    const heartbeat = window.setInterval(() => {
      publishLivePresence(liveWatchingRef.current);
    }, 15000);

    function handleVisibility() {
      if (document.visibilityState === 'hidden') {
        liveWatchingRef.current = false;
        publishLivePresence(false);
      } else {
        publishLivePresence(liveWatchingRef.current);
      }
    }

    function handleBeforeUnload() {
      liveWatchingRef.current = false;
      publishLivePresence(false);
    }

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      window.clearInterval(heartbeat);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('beforeunload', handleBeforeUnload);
      liveWatchingRef.current = false;
      publishLivePresence(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessActive, userEmail, userName, selectedVideoId]);

  useEffect(() => {
    liveWatchingRef.current = false;
    publishLivePresence(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveProvider]);

  useEffect(() => {
    function handleVimeoMessage(event: MessageEvent) {
      if (!selectedVideo?.is_live || isCloudflarePlayerUrl(selectedVideo.video_url)) return;
      if (event.source !== liveVideoIframeRef.current?.contentWindow) return;
      if (typeof event.data !== 'object' || !event.data) return;

      const eventName = String((event.data as any).event || '');
      if (eventName === 'play') {
        liveWatchingRef.current = true;
        publishLivePresence(true);
      } else if (eventName === 'pause' || eventName === 'ended') {
        liveWatchingRef.current = false;
        publishLivePresence(false);
      }
    }

    window.addEventListener('message', handleVimeoMessage);
    return () => window.removeEventListener('message', handleVimeoMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedVideoId, accessActive, userEmail, liveProvider, cloudflareLiveUrl]);

  useEffect(() => {
    if (!isChatAdmin || !accessActive) return;

    loadLiveAudience();
    const interval = window.setInterval(loadLiveAudience, 10000);
    return () => window.clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isChatAdmin, accessActive]);

  useEffect(() => {
    if (!accessActive) return;

    loadChatMessages({ notify: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessActive]);

  useEffect(() => {
    if (!accessActive) {
      setChatRealtimeStatus('desconectado');
      return;
    }

    setChatRealtimeStatus('conectando');

    const channel = supabase
      .channel(`leadacademy-live-chat-${Date.now()}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'live_chat_messages' },
        (payload) => {
          if (payload.eventType === 'INSERT' && payload.new) {
            notifyIncomingChatMessage(payload.new as ChatMessage);
          }
          loadChatMessages({ silent: true });
        }
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          setChatRealtimeStatus('conectado');
          loadChatMessages({ silent: true });
          return;
        }

        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          setChatRealtimeStatus('reconectando');
        }
      });

    const pollingInterval = window.setInterval(() => {
      loadChatMessages({ silent: true });
    }, 5000);

    function handleVisibilityChange() {
      if (document.visibilityState === 'visible') {
        loadChatMessages({ silent: true });
      }
    }

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.clearInterval(pollingInterval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      supabase.removeChannel(channel);
      setChatRealtimeStatus('desconectado');
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessActive, userEmail]);

  useEffect(() => {
    if (activeTab === 'chatLive') {
      setUnreadChatCount(0);
    }
  }, [activeTab]);

  useEffect(() => {
    if (typeof document === 'undefined') return;

    if (!originalDocumentTitleRef.current) {
      originalDocumentTitleRef.current = document.title || 'Lead Academy';
    }

    const originalTitle = originalDocumentTitleRef.current;

    if (unreadChatCount > 0) {
      document.title = `(${unreadChatCount}) Nuevo mensaje - ${originalTitle}`;
    } else {
      document.title = originalTitle;
    }

    return () => {
      document.title = originalTitle;
    };
  }, [unreadChatCount]);

  useEffect(() => {
    if (activeTab !== 'chatLive') return;

    const container = chatScrollRef.current;
    if (!container) return;

    container.scrollTop = container.scrollHeight;
  }, [activeTab, chatMessages]);

  useEffect(() => {
    if (!showEmojiPanel) return;

    function handlePointerDown(event: MouseEvent) {
      if (!emojiPanelRef.current) return;
      if (emojiPanelRef.current.contains(event.target as Node)) return;
      setShowEmojiPanel(false);
    }

    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [showEmojiPanel]);



  useEffect(() => {
    if (!chatImageFile) {
      setChatImagePreviewUrl((current) => {
        if (current) URL.revokeObjectURL(current);
        return null;
      });
      return;
    }

    const objectUrl = URL.createObjectURL(chatImageFile);
    setChatImagePreviewUrl((current) => {
      if (current) URL.revokeObjectURL(current);
      return objectUrl;
    });

    return () => {
      URL.revokeObjectURL(objectUrl);
    };
  }, [chatImageFile]);

  function appendEmoji(emoji: string) {    setChatInput((prev) => {
      const nextValue = `${prev}${emoji}`;
      return nextValue.slice(0, 500);
    });
  }

  async function updateProfile(e: FormEvent) {
    e.preventDefault();
    setSavingProfile(true);
    setProfileError(null);
    setProfileSuccess(null);

    const fullName = profileForm.fullName.trim();
    const digitsOnlyPhone = phoneLocal.replace(/\D/g, '');
    const phone = `${selectedCountryCode}${digitsOnlyPhone}`;
    const nextEmail = profileForm.email.trim().toLowerCase();

    if (!fullName) {
      setSavingProfile(false);
      return setProfileError('Debes ingresar tu nombre completo.');
    }

    if (!digitsOnlyPhone) {
      setSavingProfile(false);
      return setProfileError('Debes ingresar tu número telefónico.');
    }

    if (digitsOnlyPhone.length < 7 || digitsOnlyPhone.length > 15) {
      setSavingProfile(false);
      return setProfileError('Ingresa un número telefónico válido para el país seleccionado.');
    }

    if (!nextEmail) {
      setSavingProfile(false);
      return setProfileError('Debes ingresar tu correo electrónico.');
    }

    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const accessToken = sessionData.session?.access_token;

      if (!accessToken) {
        throw new Error('Tu sesión expiró. Inicia sesión nuevamente.');
      }

      const emailChanged = nextEmail !== userEmail.trim().toLowerCase();
      const { data, error } = await supabase.auth.updateUser({
        email: emailChanged ? nextEmail : undefined,
        data: {
          full_name: fullName,
          phone,
        },
      });

      if (error) throw error;

      if (emailChanged) {
        const syncRes = await fetch('/api/account/sync-email', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({ newEmail: nextEmail }),
        });

        const syncJson = await syncRes.json().catch(() => ({}));
        if (!syncRes.ok) {
          throw new Error(syncJson?.error || 'No se pudo sincronizar el acceso con el nuevo correo.');
        }
      }

      const refreshedUser = data.user;
      const updatedName = getDisplayName(refreshedUser);
      const currentEmail = refreshedUser?.email || userEmail;

      setUserName(updatedName);
      setUserEmail(currentEmail);
      const refreshedPhone = String(refreshedUser?.user_metadata?.phone || phone);
      const refreshedSplitPhone = splitPhone(refreshedPhone);

      setProfileForm({
        fullName: String(refreshedUser?.user_metadata?.full_name || fullName),
        phone: refreshedPhone,
        email: currentEmail,
      });
      setSelectedCountryCode(refreshedSplitPhone.code);
      setPhoneLocal(refreshedSplitPhone.number);

      if (!emailChanged) {
        await syncAccessForEmail(nextEmail);
        setProfileSuccess('Tus datos personales fueron actualizados correctamente.');
      } else {
        setProfileSuccess(
          'Solicitud enviada. Revisa tu nuevo correo para confirmar el cambio. Hasta que lo confirmes, seguirás usando tu correo actual.'
        );
      }
    } catch (e: any) {
      const message = String(e?.message || '').toLowerCase();

      if (message.includes('email rate limit exceeded')) {
        setProfileError(
          'Has intentado cambiar el correo varias veces en poco tiempo. Espera unos minutos e inténtalo nuevamente.'
        );
      } else if (message.includes('invalid email')) {
        setProfileError('El correo electrónico no es válido.');
      } else if (message.includes('already registered')) {
        setProfileError('Este correo ya está registrado en el sistema.');
      } else {
        setProfileError('No se pudieron actualizar tus datos personales. Inténtalo nuevamente.');
      }
    } finally {
      setSavingProfile(false);
    }
  }

  async function startCheckout(priceEnvKey: string, purchaseType: 'one_time' | 'subscription') {
    const checkoutKey = `${priceEnvKey}:${purchaseType}`;

    try {
      setCheckingOut(checkoutKey);
      setError(null);

      const res = await fetch('/api/stripe/live-checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ priceKey: priceEnvKey, userEmail, purchaseType }),
      });

      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || 'No se pudo iniciar el checkout.');
      if (!json?.url) throw new Error('No se recibió la URL del pago.');

      window.location.href = json.url;
    } catch (e: any) {
      setError(e?.message || 'No se pudo iniciar el checkout.');
      setCheckingOut(null);
    }
  }

  async function signOut() {
    clearLocalSessionToken();
    await supabase.auth.signOut();
    router.push('/');
  }

  if (loading) {
    return (
      <main className="container dashboard" style={{ maxWidth: '96vw', width: '96vw' }}>
        <div className="panel">Cargando portal...</div>
      </main>
    );
  }

  const liveAccessBlocked =
    Boolean(selectedVideo?.is_live) &&
    !isChatAdmin &&
    (pauseStatusLoading || classesPaused);

  const liveSessionUnavailable =
    Boolean(selectedVideo?.is_live) &&
    !isChatAdmin &&
    !liveAccessBlocked &&
    !liveSessionLoading &&
    !activeLiveSession;

  const liveAttendanceRequired =
    Boolean(selectedVideo?.is_live) &&
    !isChatAdmin &&
    !liveAccessBlocked &&
    Boolean(activeLiveSession) &&
    !liveAttendanceLoading &&
    !liveAttendanceConfirmed;

  const hasPlayableVideo =
    !!selectedVideo?.video_url &&
    !videoUnavailable &&
    !liveAccessBlocked &&
    !liveSessionUnavailable &&
    !liveAttendanceLoading &&
    !liveAttendanceRequired &&
    (!selectedVideo?.is_live || isChatAdmin || liveAttendanceConfirmed);
  const cloudflareWaiting = Boolean(selectedVideo?.is_live) &&
    isCloudflarePlayerUrl(selectedVideo.video_url) &&
    !activeLiveSession && !liveSessionLoading && !liveAccessBlocked;
  const scheduledLive = calendarData ? calendarDisplay(calendarData.finished,calendarData.cancelled,calendarData.course) : {date:'Verificando calendario',time:'',pending:false,early:false,course:''};
  const waitingScreen = (
    <div style={{
      position: 'relative', width: '100%', height: '100%', overflow: 'hidden',
      display: 'grid', placeItems: 'center', textAlign: 'center',
      backgroundImage: 'linear-gradient(rgba(2,8,21,.48), rgba(2,8,21,.70)), url("/Thumbnail.avif")',
      backgroundPosition: 'center', backgroundSize: 'contain', backgroundRepeat: 'no-repeat',
      backgroundColor: '#020814', color: '#fff'
    }}>
      <div style={{ padding: '20px 28px', maxWidth: '90%', textShadow: '0 2px 12px rgba(0,0,0,.9)' }}>
        <div style={{ fontSize: 'clamp(12px, 1.1vw, 17px)', fontWeight: 700, letterSpacing: '0.14em', marginBottom: 15 }}>
          {scheduledLive.pending ? 'CLASE DE HOY PENDIENTE DE INICIAR' : 'PRÓXIMA CLASE EN VIVO'}
        </div>
        <h2 style={{ fontSize: 'clamp(26px, 3.6vw, 56px)', fontWeight: 600, margin: '0 0 12px', lineHeight: 1.15, textTransform: 'none' }}>
          {scheduledLive.date.charAt(0).toUpperCase() + scheduledLive.date.slice(1)}
        </h2>
        <div style={{ fontSize: 'clamp(17px, 1.7vw, 26px)', fontWeight: 600 }}>
          {scheduledLive.time}
          {scheduledLive.early && <div style={{fontSize:14}}>Mercado con cierre anticipado · 1:00 PM NY</div>}
          {scheduledLive.course && <div style={{marginTop:18,fontSize:16,color:'#fbbf24'}}>PRÓXIMO CURSO INTENSIVO<br/>{scheduledLive.course}<br/><small>Horario por confirmar con el instructor</small></div>}
        </div>
        <p style={{ fontSize: 'clamp(12px, 1vw, 16px)', opacity: .86, marginTop: 20 }}>
          La transmisión comenzará próximamente
        </p>
      </div>
      <div style={{ position: 'absolute', left: 18, bottom: 16, fontSize: 12, opacity: .9, textAlign: 'left' }}>
        Programada · Lunes a viernes, 9:00 AM (Nueva York)
      </div>
    </div>
  );
  const showIframe = hasPlayableVideo && isEmbedUrl(selectedVideo.video_url);
  const totalClassesForCurrentPlan = totalClassesForPlan(accessPlan);
  const classesUsed =
    totalClassesForCurrentPlan !== null && classesRemaining !== null
      ? Math.max(totalClassesForCurrentPlan - classesRemaining, 0)
      : null;
  const isLiveClassActive = Boolean(activeLiveSession) && !classesPaused;

  return (
    <main
      className="container dashboard"
      style={{
        maxWidth: 'none',
        width: '100%',
        marginLeft: 0,
        marginRight: 0,
        paddingInline: '1vw',
        boxSizing: 'border-box',
        minHeight: '100vh',
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      <div
        aria-hidden="true"
        style={{
          position: 'absolute',
          inset: 0,
          backgroundImage: 'url("/trading-bg.jpg")',
          backgroundSize: 'cover',
          backgroundPosition: 'center',
          backgroundRepeat: 'no-repeat',
          filter: 'saturate(1.05) contrast(1.03)',
          transform: 'scale(1.02)',
          zIndex: 0,
        }}
      />
      <div
        aria-hidden="true"
        style={{
          position: 'absolute',
          inset: 0,
          background: 'linear-gradient(180deg, rgba(2,6,23,0.18) 0%, rgba(2,6,23,0.32) 100%)',
          zIndex: 0,
        }}
      />
      <div
        className="dashboard-grid"
        style={{
          gridTemplateColumns: accessActive ? 'minmax(0, 3.65fr) minmax(400px, 1fr)' : undefined,
          alignItems: 'stretch',
          gap: '14px',
          position: 'relative',
          zIndex: 1,
        }}
      >
        <section
          className="panel"
          style={{
            height: '88vh',
            minHeight: '90vh',
            display: 'flex',
            flexDirection: 'column',
            padding: 14,
            background: 'linear-gradient(180deg, rgba(11,29,58,0.28) 0%, rgba(5,18,40,0.28) 100%)',
            boxShadow: '0 18px 48px rgba(0,0,0,0.18)',
            backdropFilter: 'blur(10px)',
            border: '1px solid rgba(148,163,184,0.18)',
          }}
        >
          {accessActive ? (
            <>
              <div
                className={showTradeJournal ? "video-shell mobile-journal-open" : "video-shell"}
                style={{
                  width: '100%',
                  height: '100%',
                  alignSelf: 'stretch',
                  borderRadius: 24,
                  overflow: 'hidden',
                  display: 'block',
                  position: 'relative',
                  background: '#000',
                  boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.03), 0 0 0 1px rgba(96,165,250,0.06), 0 20px 40px rgba(0,0,0,0.28)',
                }}
              >
                <>
                {showTradeJournal ? (
                  <div className="mobile-journal" style={{ position:'absolute', inset:0, zIndex:20, width: '100%', height: '100%', overflow: 'hidden', background: 'linear-gradient(180deg,#061326 0%,#031020 100%)', color: '#fff', padding: 18, display:'flex', flexDirection:'column' }}>
                    <div style={{ marginBottom: 14 }}>
                      <div><div style={{ color: '#a855f7', fontSize: 12, fontWeight: 900, letterSpacing: 1.2 }}>BITÁCORA DE TRADES</div><div style={{ fontSize: 24, fontWeight: 950 }}>{personalTradeJournal?'Mi historial y estadísticas personales':tradeJournalMode==='EDUCATIONAL'?'Escenario estadístico educacional':'Estadísticas acumuladas de estrategias en vivo'}</div></div>
                    </div>
                    {tradeJournalError ? <div className="notice" style={{ marginBottom: 12 }}>{tradeJournalError}</div> : null}
                    <div className="mj-toolbar" style={{display:'flex',alignItems:'stretch',justifyContent:'space-between',gap:12,marginBottom:14}}>
                      <div style={{display:'grid',gridTemplateColumns:(tradeJournalView==='plan'||personalTradeJournal)?'1fr 1fr auto':'1fr 1fr',borderRadius:14,overflow:'hidden',border:'1px solid rgba(114,161,216,.25)',background:'rgba(4,13,28,.76)',minWidth:390}}>
                        {[{key:'resumen' as const,label:'RESUMEN E HISTORIAL'},{key:'simulador' as const,label:'SIMULADOR DE CAPITAL'}].map((tab,index)=>{const active=tradeJournalView===tab.key;return <button key={tab.key} type="button" onClick={()=>{setTradeJournalView(tab.key);if(tab.key!=='resumen')setShowTradeForm(false);}} style={{minHeight:48,padding:'0 18px',border:0,borderRight:(index===0||tradeJournalView==='plan'||personalTradeJournal)?'1px solid rgba(114,161,216,.18)':0,background:active?'linear-gradient(180deg,#246fe8,#185ac6)':'transparent',color:active?'#fff':'rgba(255,255,255,.84)',fontSize:12.5,fontWeight:900,cursor:'pointer'}}>{tab.label}</button>})}
                        {(tradeJournalView==='plan'||personalTradeJournal)&&<select aria-label="Estrategia del plan" style={{minHeight:48,minWidth:0,maxWidth:320,padding:'0 18px',border:0,borderRadius:0,background:'transparent',color:'rgba(255,255,255,.84)',fontSize:12.5,fontWeight:900,textTransform:'uppercase',cursor:'pointer',colorScheme:'dark'}} value={planStrategy} disabled={!planReady||planBusy||savingTrade||showTradeForm||syncConfirm!==null} onChange={e=>{const id=e.target.value;setPlanReady(false);setSavedPlan(null);setPlanStrategy(id);setTradeClosingBalance('');setSelectedSlot(null);setTradeForm(v=>({...v,strategy:(id?strategyCatalog.find(x=>x.id===id)?.name:relevoStrategy?.name)||v.strategy}));}}>{relevoStrategy?<option value="">{relevoStrategy.name}</option>:<option value="" disabled>Estrategia no disponible</option>}{strategyCatalog.filter(x=>x.id!==relevoStrategy?.id).map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select>}
                      </div>
                      <div style={{display:'flex',gap:8,alignItems:'stretch',flexWrap:'wrap',justifyContent:'flex-end'}}>
                        <div style={{display:'flex',alignItems:'center',gap:8,padding:'0 10px',minHeight:48,borderRadius:12,border:'1px solid rgba(96,165,250,.22)',background:'rgba(4,13,28,.76)'}}><span style={{fontSize:11,fontWeight:950,color:tradeJournalMode==='REAL'?'#60a5fa':'rgba(255,255,255,.52)'}}>REAL</span><button type="button" aria-label="Cambiar modo de bitácora" onClick={()=>{if(tradeJournalView==='plan')setTradeJournalView('resumen');void setTradeMode(tradeJournalMode==='REAL'?'EDUCATIONAL':'REAL');}} style={{width:46,height:27,border:0,borderRadius:999,padding:3,cursor:'pointer',background:tradeJournalMode==='EDUCATIONAL'?'#22c55e':'#2563eb',boxShadow:'inset 0 0 0 1px rgba(255,255,255,.15)',transition:'all .18s ease'}}><span style={{display:'block',width:21,height:21,borderRadius:'50%',background:'#fff',boxShadow:'0 2px 5px rgba(0,0,0,.35)',transform:tradeJournalMode==='EDUCATIONAL'?'translateX(19px)':'translateX(0)',transition:'transform .18s ease'}}/></button><span style={{fontSize:11,fontWeight:950,color:tradeJournalMode==='EDUCATIONAL'?'#4ade80':'rgba(255,255,255,.52)'}}>EDUCATIONAL</span></div>
                        <button type="button" className="btn btn-secondary" onClick={()=>{if(tradeJournalView==='plan')setTradeJournalView('resumen');void setTradeMode('REAL');}} style={{minHeight:48,padding:'10px 16px',fontSize:13,fontWeight:950,border:tradeJournalView!=='plan'&&!personalTradeJournal&&tradeJournalMode==='REAL'?'1px solid rgba(74,222,128,.72)':'1px solid rgba(77,145,255,.48)',background:tradeJournalView!=='plan'&&!personalTradeJournal&&tradeJournalMode==='REAL'?'linear-gradient(180deg,rgba(22,163,74,.34),rgba(21,128,61,.28))':'linear-gradient(180deg,rgba(31,94,188,.30),rgba(17,52,108,.26))',color:tradeJournalView!=='plan'&&!personalTradeJournal&&tradeJournalMode==='REAL'?'#86efac':'#fff'}}>REAL OFICIAL</button>
                        <button type="button" className="btn btn-secondary" onClick={()=>{if(tradeJournalView==='plan')setTradeJournalView('resumen');void openPersonalTradeJournal();}} style={{minHeight:48,padding:'10px 16px',fontSize:13,fontWeight:950,border:(tradeJournalView!=='plan'&&personalTradeJournal)?'1px solid rgba(74,222,128,.72)':'1px solid rgba(77,145,255,.48)',background:(tradeJournalView!=='plan'&&personalTradeJournal)?'linear-gradient(180deg,rgba(22,163,74,.34),rgba(21,128,61,.28))':'linear-gradient(180deg,rgba(31,94,188,.30),rgba(17,52,108,.26))',color:(tradeJournalView!=='plan'&&personalTradeJournal)?'#86efac':'#fff'}}>MI BITÁCORA</button>
                        <button type="button" className="btn btn-secondary" onClick={()=>{setShowTradeForm(false);setTradeJournalView('plan');}} style={{minHeight:48,padding:'10px 16px',fontSize:13,fontWeight:950,border:tradeJournalView==='plan'?'1px solid rgba(74,222,128,.72)':'1px solid rgba(77,145,255,.48)',background:tradeJournalView==='plan'?'linear-gradient(180deg,rgba(22,163,74,.34),rgba(21,128,61,.28))':'linear-gradient(180deg,rgba(31,94,188,.30),rgba(17,52,108,.26))',color:tradeJournalView==='plan'?'#86efac':'#fff'}}>MI PLAN</button>
                        {tradeJournalView==='resumen' && (personalTradeJournal || (isChatAdmin && tradeJournalMode==='REAL')) ? <button type="button" className="btn btn-secondary" style={{minHeight:48,padding:'10px 16px',fontSize:14,fontWeight:950,border:'1px solid rgba(77,145,255,.48)',background:'linear-gradient(180deg,rgba(31,94,188,.30),rgba(17,52,108,.26))'}} onClick={() => {setSelectedSlot(null);setShowTradeForm((v) => !v);}}>+ Registrar trade</button> : null}
                        <button type="button" className="btn btn-secondary" style={{minHeight:48,padding:'10px 16px',fontSize:14,fontWeight:950,border:'1px solid rgba(77,145,255,.48)',background:'linear-gradient(180deg,rgba(31,94,188,.30),rgba(17,52,108,.26))'}} onClick={() => setShowTradeJournal(false)}>← Volver al video</button>
                      </div>
                    </div>
                    {tradeJournalView!=='plan' && !personalTradeJournal && tradeJournalMode === 'EDUCATIONAL' ? <div style={{padding:12,marginBottom:12,border:'1px solid #166534',borderRadius:12,background:'#092b30'}}><div style={{display:'flex',alignItems:'center',justifyContent:'space-between',flexWrap:'wrap',gap:8,marginBottom:8}}><div style={{fontWeight:900}}>ESCENARIO EDUCATIVO · cálculo local instantáneo</div><button type="button" className="btn btn-secondary" onClick={()=>setEducationalSeed(prev=>(prev+1+Math.floor(Math.random()*4294967295))>>>0)} style={{padding:'8px 14px',fontSize:13,fontWeight:900,border:'1px solid #4ade80',color:'#86efac',background:'rgba(22,163,74,.18)'}}>↻ REGENERAR ESCENARIO</button></div><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(130px,1fr))',gap:12}}>{[
                      ['TRADES (máx. 1000)',educationalTradeCount,setEducationalTradeCount,10,1000,10],['WIN RATE %',educationalWinRate,setEducationalWinRate,0,100,1]
                    ].map(([label,value,setter,min,max,step]:any)=><label key={label} style={{fontSize:11,fontWeight:800}}>{label}<strong style={{display:'block',fontSize:19}}>{value}</strong><input aria-label={label} type="range" min={min} max={max} step={step} value={value} onChange={e=>setter(e.target.value)} style={{width:'100%',accentColor:'#4ade80'}}/></label>)}</div><small>Regenera para obtener otra secuencia con el mismo número de trades y win rate; fechas y estrategias ficticias. No se guarda ni se modifica la base de datos. TP y SL se ajustan en el simulador de capital.</small></div> : null}
                    {(tradeJournalView==='plan'||personalTradeJournal)&&<div role="status" style={{height:28,flexShrink:0,padding:4,color:'#fbbf24'}}>{planNotice||(planBusy?'Guardando MI PLAN…':!planReady?'Cargando MI PLAN…':'')}</div>}{tradeJournalView === 'plan' ? <fieldset disabled={!planReady} style={{border:0,padding:0,margin:0,minHeight:0,display:'flex',flex:1}}><MyCapitalPlan key={userEmail+':'+planStrategy} account={userEmail} saved={savedPlan} onSave={persistPlan} real={raceReal.filter(t=>(t.plan_strategy_id||'')===planStrategy)} now={raceNow}/></fieldset> : tradeJournalView === 'resumen' ? <div ref={journalCalendarHostRef} style={{flex:1,minHeight:0,display:'flex',flexDirection:'column',...(journalCalendarActive?{position:'relative' as const}:{})}}>{personalTradeJournal&&savedPlan?.active&&<div style={{padding:'7px 10px',marginBottom:8,border:'1px solid #355475',borderRadius:12,background:'#081b30'}}><div style={{display:'flex',alignItems:'center',gap:10,flexWrap:'wrap'}}><b style={{color:'#4ade80',fontSize:13,maxWidth:75}}>MI PLAN ACTIVO</b><div style={{display:'grid',flex:'1 1 550px',gridTemplateColumns:'repeat(4,minmax(0,1fr))',gap:8}}>{[['PRÓXIMA COMPRA',planSize(savedPlan,savedPlan.balance,savedPlan.peak).toLocaleString('en-US',{style:'currency',currency:'USD'}),'#60a5fa'],['SALDO ACTUAL',savedPlan.balance.toLocaleString('en-US',{style:'currency',currency:'USD'}),'#fff'],['MÁXIMO HISTÓRICO',savedPlan.peak.toLocaleString('en-US',{style:'currency',currency:'USD'}),'#fff'],['DRAWDOWN',(100*(1-savedPlan.balance/Math.max(1,savedPlan.peak))).toFixed(2)+'%','#fbbf24']].map(([label,value,color])=><div key={label} style={{background:'#10243a',border:'1px solid #294765',borderRadius:9,padding:'6px 10px',display:'grid',gap:3}}><span style={{fontSize:12,fontWeight:800,opacity:.8}}>{label}</span><strong style={{fontSize:24,color,whiteSpace:'nowrap'}}>{value}</strong></div>)}</div><div style={{display:'flex',alignItems:'end',gap:8,flex:'0 1 310px'}}><label style={{display:'grid',gap:3,flex:1,minWidth:0,fontSize:13}}>Sincronizar saldo real ($)<input type="number" min="0" step=".01" value={tradeClosingBalance} onChange={e=>setTradeClosingBalance(e.target.value)} style={{background:'#07172a',color:'#fff',border:'1px solid #355475',borderRadius:7,padding:7,fontSize:16,fontWeight:400,width:'100%',boxSizing:'border-box'}}/></label><button className="btn btn-secondary" disabled={!tradeClosingBalance.trim()||!Number.isFinite(Number(tradeClosingBalance))||Number(tradeClosingBalance)<0} onClick={()=>setSyncConfirm(Number(tradeClosingBalance))}>Sincronizar</button></div></div>{syncConfirm!==null&&<div style={{position:'fixed',inset:0,zIndex:10000,background:'rgba(0,0,0,.72)',display:'flex',alignItems:'center',justifyContent:'center',padding:20}}><div role="dialog" aria-modal="true" aria-label="Confirmar sincronización" style={{width:420,maxWidth:'100%',background:'#0b192b',border:'1px solid #355475',borderRadius:14,padding:24,color:'#fff',boxShadow:'0 16px 60px #0008'}}><h3 style={{margin:'0 0 12px'}}>Confirmar sincronización</h3><p>¿Actualizar saldo de referencia sin registrar un trade?</p><p>Saldo actual: <b>{formatPortalMoney(savedPlan.balance)}</b></p><p>Nuevo saldo: <b style={{color:'#60a5fa'}}>{formatPortalMoney(syncConfirm)}</b></p><div style={{display:'flex',justifyContent:'flex-end',gap:10,marginTop:20}}><button className="btn btn-secondary" onClick={()=>setSyncConfirm(null)}>Cancelar</button><button className="btn" style={{background:'#2563eb',color:'#fff',borderRadius:8,padding:'10px 16px'}} disabled={planBusy} onClick={async()=>{if(await persistPlan({...savedPlan,balance:syncConfirm,peak:Math.max(savedPlan.peak,syncConfirm)})){setTradeClosingBalance('');setSyncConfirm(null);}}}>Confirmar</button></div></div></div>}</div>}
                    <div className="mj-metrics" style={{ display: 'grid', gridTemplateColumns: showTradeForm && (personalTradeJournal || isChatAdmin) ? 'repeat(5,minmax(0,1fr)) 350px' : 'repeat(6,minmax(0,1fr))', gap: showTradeForm && (personalTradeJournal || isChatAdmin) ? 12 : 9, marginBottom: 14 }}>
                      {[
                        ['TOTAL TRADES', formatPortalNumber(tradeStats.total), '#c084fc'], ['TRADES EXITOSOS', formatPortalNumber(tradeStats.winners), '#4ade80'], ['NO EXITOSOS', formatPortalNumber(tradeStats.losers), '#f87171'],
                        ['WIN RATE GLOBAL', `${formatPortalNumber(tradeStats.winRate, 1)}%`, '#60a5fa'], ['RESULTADO ACUMULADO', tradePct(tradeStats.sum), '#fbbf24'], ['PROMEDIO / TRADE', tradePct(tradeStats.avg), '#60a5fa']
                      ].map(([label,value,color]) => <div key={String(label)} style={{ border:'1px solid rgba(96,165,250,.15)', borderRadius:12, padding:'12px 13px', background:'rgba(6,24,47,.78)' }}><div style={{ color:String(color), fontSize:10, fontWeight:900 }}>{label}</div><div style={{ fontSize:25, fontWeight:950, marginTop:7 }}>{value}</div></div>)}
                    </div>
                    <div className="mj-summary-layout" style={{ display:'grid', gridTemplateColumns: showTradeForm && (personalTradeJournal || isChatAdmin) ? 'minmax(0,1fr) 350px' : '1fr', gap:12, flex:1, minHeight:0 }}>
                      <div ref={tradeSummarySplitRef} className="mobile-trade-summary" style={{ minWidth:0, minHeight:0, display:'flex', flexDirection:'column' }}>{personalTradeJournal&&<PersonalBalanceHistory key={JSON.stringify([userEmail,planStrategy])} account={userEmail} scope={planStrategy} strategyName={selectedPlanStrategyName||'Estrategia seleccionada'} trades={liveTrades} loading={tradeJournalLoading} locked={!planReady||!selectedPlanStrategyName||savingTrade||showTradeForm||!!tradeJournalError||planBusy}/>}
                        <div className="mobile-wide-table mj-strategy" style={{ border:'1px solid rgba(96,165,250,.15)', borderRadius:14, overflow:'hidden', background:'rgba(3,16,32,.72)', height:strategyPanelHeight, minHeight:0, display:'flex', flexDirection:'column', flex:'0 0 auto' }}>
                          <div style={{ padding:'12px 14px', fontWeight:950, fontSize:15, flex:'0 0 auto' }}>RENDIMIENTO POR ESTRATEGIA</div>
                          <div className="mj-strategy-head" style={{ display:'grid', gridTemplateColumns:'1.7fr .55fr .65fr .75fr .8fr 1fr 1fr 1fr', gap:8, padding:'10px 14px', fontSize:14, opacity:.78, fontWeight:850, background:'rgba(7,23,42,.96)', flex:'0 0 auto' }}><span>Estrategia</span><span>Trades</span><span>Exitosos</span><span>No exitosos</span><span>Win Rate</span><span>Resultado</span><span>Prom. exitoso</span><span>Prom. no exitoso</span></div>
                          <div style={{flex:1,minHeight:0,overflowY:'auto',overscrollBehavior:'contain',scrollbarGutter:'stable'}}>
                            {tradeStats.byStrategy.map((row) => <div className="mj-strategy-row" key={row.strategy} style={{ display:'grid', gridTemplateColumns:'1.7fr .55fr .65fr .75fr .8fr 1fr 1fr 1fr', gap:8, alignItems:'center', padding:'12px 14px', borderTop:'1px solid rgba(148,163,184,.10)', fontSize:16 }}><strong>{row.strategy}</strong><b>{formatPortalNumber(row.total)}</b><b style={{color:'#4ade80'}}>{formatPortalNumber(row.wins)}</b><b style={{color:'#f87171'}}>{formatPortalNumber(row.losses)}</b><b>{formatPortalNumber(row.winRate, 1)}%</b><b style={{color:row.result>=0?'#4ade80':'#f87171'}}>{tradePct(row.result)}</b><b style={{color:'#4ade80'}}>{tradePct(row.avgWin)}</b><b style={{color:'#f87171'}}>{tradePct(row.avgLoss)}</b></div>)}
                          </div>
                        </div>
                        <div onPointerDown={beginStrategyPanelResize} title="Arrastra para cambiar el tamaño de las tablas" style={{height:12,flex:'0 0 12px',cursor:'ns-resize',touchAction:'none',display:'grid',placeItems:'center',userSelect:'none'}}><div style={{width:76,height:4,borderRadius:999,background:'rgba(96,165,250,.48)'}}/></div>
                        {!journalCalendarActive&&<div className="mobile-wide-table mj-history mj-trades" style={{ border:'1px solid rgba(96,165,250,.15)', borderRadius:14, overflow:'hidden', background:'rgba(3,16,32,.72)', flex:1, minHeight:130, display:'flex', flexDirection:'column' }}>
                          <div style={{ padding:'12px 14px', fontWeight:950, fontSize:15, display:'flex', justifyContent:'space-between', gap:10 }}><span>TRADES RECIENTES</span>{journalCalendarAvailable?<div style={{display:'flex',alignItems:'center',justifyContent:'flex-end',flexWrap:'wrap',gap:9}}><span style={{fontSize:13,opacity:.7,fontWeight:750}}>{liveTrades.length} trades · desplaza para ver más</span><JournalHistorySwitch calendar={false} onChange={calendar=>{if(calendar){setCurrentCalendarTop(0);setCurrentHistoryCalendar(true);}}}/></div>:<span style={{fontSize:13,opacity:.7,fontWeight:750}}>{liveTrades.length} trades · desplaza para ver más</span>}</div>
                          <div style={{ display:'grid', gridTemplateColumns:'.32fr 1.45fr .55fr .6fr 1.2fr .65fr .75fr 32px', gap:8, padding:'10px 14px', fontSize:14, opacity:.78, fontWeight:850, background:'rgba(7,23,42,.96)' }}><span>#</span><span>Fecha / Hora</span><span>Ticker</span><span>Tipo</span><span>Estrategia</span><span>Resultado</span><span>Estado</span><span></span></div>
                          <div style={{flex:1,minHeight:0,overflowY:'auto',scrollbarGutter:'stable'}}>
                          {personalTradeJournal&&projectedRows.length>0&&<div style={{background:'#10243a'}}><div style={{padding:'8px 14px',fontSize:12,fontWeight:850,color:'#93c5fd'}}>TRADES PROYECTADOS · {projectedRows.length} · no forman parte de las estadísticas{projectedRows.length>1000?' · Primeros 1,000 trades futuros visibles.':''}</div>{projectedRows.slice(0,1000).map((r,i)=>({r,number:liveTrades.length+i+1})).reverse().map(({r,number})=>{const selected=showTradeForm&&selectedSlot===r.at;return <button key={r.at} type="button" aria-pressed={selected} onClick={()=>openProjectedJournalTrade(r)} style={{display:'grid',gridTemplateColumns:'.32fr 1.45fr .55fr .6fr 1.2fr .65fr .75fr 32px',gap:8,alignItems:'center',width:'100%',boxSizing:'border-box',textAlign:'left',padding:'11px 14px',fontFamily:'inherit',fontSize:16,lineHeight:'inherit',background:selected?'#214d79':'transparent',color:'#e2e8f0',border:0,borderTop:'1px solid rgba(148,163,184,.10)',boxShadow:selected?'inset 0 0 0 2px #60a5fa':'none',cursor:'pointer'}}><span>{formatPortalNumber(number)}</span><span>{new Date(r.at).toLocaleString('en-US',{timeZone:'America/New_York',month:'2-digit',day:'2-digit',year:'numeric',hour:'numeric',minute:'2-digit',hour12:true})} NY</span><b>SIM</b><b style={{color:r.type==='CALL'?'#4ade80':'#f87171'}}>{r.type}</b><span>{formatPortalMoney(r.investment)} → {formatPortalMoney(r.balance)}</span><b style={{color:r.result>0?'#4ade80':'#f87171'}}>{tradePct(r.result)}</b><span style={{color:'#93c5fd'}}>{selected?'EDITANDO':'PROYECTADO'}</span><span>{selected?'✓':'↗'}</span></button>})}</div>}{tradeJournalLoading ? <div style={{padding:18,opacity:.7}}>Cargando bitácora...</div> : liveTrades.length ? liveTrades.map((trade, tradeIndex) => <div key={trade.id} style={{ display:'grid', gridTemplateColumns:'.32fr 1.45fr .55fr .6fr 1.2fr .65fr .75fr 32px', gap:8, alignItems:'center', padding:'11px 14px', borderTop:'1px solid rgba(148,163,184,.10)', fontSize:16 }}><span>{formatPortalNumber(liveTrades.length - tradeIndex)}</span><span>{new Date(trade.created_at).toLocaleString('en-US',{timeZone:'America/New_York',month:'2-digit',day:'2-digit',year:'numeric',hour:'numeric',minute:'2-digit',hour12:true})} NY</span><b>{trade.ticker}</b><b style={{color:trade.option_type==='CALL'?'#4ade80':'#f87171'}}>{trade.option_type}</b><span>{trade.strategy}</span><b style={{color:Number(trade.result_pct)>0?'#4ade80':'#f87171'}}>{tradePct(Number(trade.result_pct))}</b><span>{Number(trade.result_pct)>0?'🟢 Exitoso':Number(trade.result_pct)<0?'🔴 No exitoso':'Neutral'}</span>{(personalTradeJournal || (isChatAdmin && tradeJournalMode==='REAL'))?<button onClick={()=>deleteTradeJournalEntry(trade.id)} title="Eliminar" style={{background:'transparent',border:0,color:'#94a3b8',cursor:'pointer'}}>×</button>:<span/>}</div>) : <div style={{padding:18,opacity:.7}}>Aún no hay trades registrados.</div>}
                          </div>
                        </div>}
                      </div>
                      {showTradeForm && (personalTradeJournal || isChatAdmin) ? <div style={{display:'grid',gap:personalTradeJournal&&savedPlan?.active?8:12,alignSelf:'start'}}>
                      <div style={{ border:'1px solid rgba(96,165,250,.18)', borderRadius:14, padding:personalTradeJournal&&savedPlan?.active?10:14, background:'linear-gradient(180deg,rgba(20,39,64,.98),rgba(8,25,45,.98))' }}>
                        <div style={{fontWeight:950,fontSize:16}}>REGISTRAR NUEVO TRADE</div><div style={{fontSize:11,opacity:.72,marginBottom:personalTradeJournal&&savedPlan?.active?7:13}}>{personalTradeJournal&&savedPlan?.active?'Introduce el saldo real; el rendimiento se calcula según la inversión recomendada.':personalTradeJournal?'Registra el resultado porcentual y saldo real.':'Registra únicamente el resultado porcentual.'}</div>
                        <label style={{fontSize:11,fontWeight:850}}>Ticker *</label><input value={tradeForm.ticker} onChange={(e)=>setTradeForm({...tradeForm,ticker:e.target.value.toUpperCase()})} placeholder="Ej: SPY, QQQ, NVDA" style={{width:'100%',margin:personalTradeJournal&&savedPlan?.active?'4px 0 6px':'6px 0 12px',padding:personalTradeJournal&&savedPlan?.active?'8px':'11px',borderRadius:9,border:'1px solid rgba(148,163,184,.22)',background:'#07172a',color:'#fff'}} />
                        <label style={{fontSize:11,fontWeight:850}}>Tipo *</label><div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:8,margin:personalTradeJournal&&savedPlan?.active?'4px 0 6px':'6px 0 12px'}}>{(['CALL','PUT'] as TradeOptionType[]).map(type=><button key={type} onClick={()=>setTradeForm({...tradeForm,optionType:type})} style={{padding:personalTradeJournal&&savedPlan?.active?8:11,borderRadius:9,border:`1px solid ${type==='CALL'?'rgba(74,222,128,.55)':'rgba(248,113,113,.55)'}`,background:tradeForm.optionType===type?(type==='CALL'?'rgba(34,197,94,.16)':'rgba(239,68,68,.16)'):'transparent',color:type==='CALL'?'#4ade80':'#f87171',fontWeight:950,cursor:'pointer'}}>{type}</button>)}</div>
                        <label style={{fontSize:11,fontWeight:850}}>Estrategia *</label><select disabled={personalTradeJournal} value={tradeForm.strategy} onChange={(e)=>setTradeForm({...tradeForm,strategy:e.target.value as TradeStrategy})} style={{width:'100%',margin:personalTradeJournal&&savedPlan?.active?'4px 0 6px':'6px 0 12px',padding:personalTradeJournal&&savedPlan?.active?'8px':'11px',borderRadius:9,border:'1px solid rgba(148,163,184,.22)',background:'#07172a',color:'#fff'}}>{tradeStrategies.map(x=><option key={x}>{x}</option>)}</select>
                        <label style={{fontSize:11,fontWeight:850}}>Resultado % *</label><div style={{position:'relative'}}><input readOnly={!!(personalTradeJournal&&savedPlan?.active)} value={personalTradeJournal&&savedPlan?.active?(adjustedPlanReturn(savedPlan,tradeClosingBalance)?.toFixed(2)??''):tradeForm.resultPct} onChange={(e)=>setTradeForm({...tradeForm,resultPct:e.target.value})} placeholder="Ej: +12.5 o -18.7" inputMode="decimal" style={{width:'100%',margin:'6px 0 5px',padding:personalTradeJournal&&savedPlan?.active?'8px 34px 8px 8px':'11px 34px 11px 11px',borderRadius:9,border:'1px solid rgba(148,163,184,.22)',background:'#07172a',color:'#fff',fontSize:16,fontWeight:400,boxSizing:'border-box'}}/><span style={{position:'absolute',right:12,top:personalTradeJournal&&savedPlan?.active?14:17,opacity:.7}}>%</span></div><div style={{fontSize:10,color:'#94a3b8',marginBottom:personalTradeJournal&&savedPlan?.active?6:15}}>{personalTradeJournal&&savedPlan?.active?`Calculado automáticamente · Inversión asumida: ${formatPortalMoney(planSize(savedPlan,savedPlan.balance,savedPlan.peak))}`: 'Usa + para ganancias y - para pérdidas.'}</div>
                        {personalTradeJournal&&<div style={{display:'grid',gap:4,marginBottom:7}}><label style={{fontSize:11,fontWeight:850}}>Saldo real después del trade ($) *<input type="text" inputMode="decimal" placeholder="Ej: 4,768.00" value={tradeClosingBalance} onChange={e=>{const raw=e.target.value.replace(/,/g,'');if(/^\d*(\.\d{0,2})?$/.test(raw)){const parts=raw.split('.');setTradeClosingBalance(parts[0].replace(/\B(?=(\d{3})+(?!\d))/g,',')+(parts.length>1?'.'+parts[1]:''));}}} style={{width:'100%',margin:'6px 0 0',padding:personalTradeJournal&&savedPlan?.active?'8px':'11px',borderRadius:9,border:'1px solid rgba(148,163,184,.22)',background:'#07172a',color:'#fff',fontSize:16,fontWeight:400,boxSizing:'border-box'}}/></label></div>}<div style={{display:'grid',gridTemplateColumns:'1fr 1.2fr',gap:8}}><button className="btn" onClick={()=>{setSelectedSlot(null);setShowTradeForm(false);}}>Cancelar</button><button className="btn btn-primary" disabled={savingTrade||(personalTradeJournal&&(!planReady||planBusy))} onClick={saveTradeJournalEntry}>{savingTrade?'Guardando...':'Guardar trade'}</button></div>
                        <div style={{fontSize:10,opacity:.6,marginTop:personalTradeJournal&&savedPlan?.active?6:10}}>Fecha y hora se guardan automáticamente.</div>
                      </div>
                      <div style={{border:'1px solid rgba(96,165,250,.18)',borderRadius:14,padding:14,background:'rgba(3,16,32,.86)'}}>
                        <div style={{fontWeight:950,fontSize:15,marginBottom:10}}>TOTALES</div>
                        <div style={{display:'grid',gridTemplateColumns:'1fr 1.15fr',gap:10,alignItems:'center'}}>
                          <div style={{display:'grid',gap:8}}>
                            <div><div style={{fontSize:10,fontWeight:900,opacity:.68}}>TOTAL GAINS</div><div style={{fontSize:19,fontWeight:950,color:'#4ade80'}}>{formatPortalMoney(capitalGainLoss.totalGains,true)}</div></div>
                            <div><div style={{fontSize:10,fontWeight:900,opacity:.68}}>TOTAL LOSSES</div><div style={{fontSize:19,fontWeight:950,color:'#f87171'}}>-{formatPortalMoney(capitalGainLoss.totalLosses)}</div></div>
                            <div><div style={{fontSize:10,fontWeight:900,opacity:.68}}>NET GAIN / LOSS</div><div style={{fontSize:19,fontWeight:950,color:capitalGainLoss.net>=0?'#4ade80':'#f87171'}}>{formatPortalMoney(capitalGainLoss.net,true)}</div></div>
                          </div>
                          <div style={{position:'relative',height:105,display:'grid',placeItems:'end center'}}>
                            <svg viewBox="0 0 170 95" style={{position:'absolute',inset:0,width:'100%',height:'100%',overflow:'visible'}} aria-hidden="true">
                              <path d="M15 85 A70 70 0 0 1 155 85" pathLength="100" fill="none" stroke="#dc2626" strokeWidth="18" strokeLinecap="butt"/>
                              <path d="M15 85 A70 70 0 0 1 155 85" pathLength="100" fill="none" stroke="#22c55e" strokeWidth="18" strokeLinecap="butt" strokeDasharray={`${Math.max(0,Math.min(100,capitalGainLoss.ratio))} ${101-Math.max(0,Math.min(100,capitalGainLoss.ratio))}`}/>
                            </svg>
                            <div style={{position:'relative',zIndex:1,textAlign:'center',paddingBottom:2}}><div style={{fontSize:10,fontWeight:900,opacity:.72}}>GAIN/LOSS RATIO</div><div style={{fontSize:26,fontWeight:950,lineHeight:1.05}}>{formatPortalNumber(capitalGainLoss.ratio,1)}%</div></div>
                          </div>
                        </div>
                        <div style={{fontSize:9.5,opacity:.55,marginTop:8}}>Calculado con los parámetros activos del Simulador de Capital.</div>
                      </div>
                      </div> : null}
                    </div>
                    {journalCalendarActive&&<MonthlyTradeCalendar key={JSON.stringify([userEmail,personalTradeJournal?'personal':'official',personalTradeJournal?planStrategy:''])} monthIndex={currentCalendarMonth} onMonthChange={setCurrentCalendarMonth} now={raceNow} trades={liveTrades} projected={personalTradeJournal?projectedRows:[]} showProjections={personalTradeJournal} canDelete={personalTradeJournal||(isChatAdmin&&tradeJournalMode==='REAL')} strategyName={personalTradeJournal?(selectedPlanStrategyName||'Estrategia seleccionada'):''} selectedSlot={personalTradeJournal?selectedSlot:null} showTradeForm={showTradeForm} loading={tradeJournalLoading} top={currentCalendarTop} right={showTradeForm&&(personalTradeJournal||isChatAdmin)?362:0} onResize={beginJournalCalendarResize} onResizeKey={journalCalendarResizeKey} onMaximize={()=>setCurrentCalendarTop(0)} onList={()=>setCurrentHistoryCalendar(false)} onProjected={personalTradeJournal?openProjectedJournalTrade:undefined} onDelete={deleteTradeJournalEntry}/>}
                    </div> : (
                      <div ref={simulatorSplitRef} className="mobile-simulator" style={{flex:1,minHeight:0,display:'grid',gridTemplateRows:`auto auto auto ${Math.max(0,simulatorChartHeight)}px 12px minmax(230px,1fr)`,gap:0,alignContent:'start',overflowY:'auto',paddingBottom:0}}>
                        <div style={{border:'1px solid rgba(96,165,250,.18)',borderRadius:14,padding:14,background:'rgba(3,16,32,.72)',marginBottom:12}}>
                          <div style={{fontWeight:950,fontSize:20,marginBottom:14}}>CONFIGURAR SIMULACIÓN</div>
                          <div style={{display:'grid',gridTemplateColumns:'repeat(4,minmax(0,1fr))',gap:10}}>
                            <label style={{fontSize:16,fontWeight:950}}>Capital inicial · {formatPortalMoney(Number(simCapital))}<input type="range" min="100" max="50000" step="100" value={simCapital} onChange={e=>setSimCapital(e.target.value)} style={{width:'100%',accentColor:'#60a5fa'}}/></label>
                            <label style={{fontSize:16,fontWeight:950}}>Inversión inicial por trade · {simPercent}% · {formatPortalMoney(Number(simCapital)*Number(simPercent)/100)}<input type="range" min="1" max="100" value={simPercent} onChange={e=>setSimPercent(e.target.value)} style={{width:'100%',accentColor:'#60a5fa'}}/></label>
                            <label style={{fontSize:18,fontWeight:950}}>Desde<input type="date" value={simStartDate} onChange={e=>setSimStartDate(e.target.value)} style={{width:'100%',marginTop:8,padding:'15px 13px',fontSize:18,fontWeight:850,borderRadius:9,border:'1px solid rgba(148,163,184,.22)',background:'#07172a',color:'#fff'}}/></label>
                            <label style={{fontSize:18,fontWeight:950}}>Hasta<input type="date" value={simEndDate} onChange={e=>setSimEndDate(e.target.value)} style={{width:'100%',marginTop:8,padding:'15px 13px',fontSize:18,fontWeight:850,borderRadius:9,border:'1px solid rgba(148,163,184,.22)',background:'#07172a',color:'#fff'}}/></label>
                          </div>
                          <div style={{display:'grid',gridTemplateColumns:'repeat(4,minmax(0,1fr))',gap:10,marginTop:8,alignItems:'center'}}>
                            <label style={{fontSize:15,fontWeight:850,color:'#4ade80'}}>Take Profit +{simTp}% · {formatPortalMoney(Number(simCapital)*Number(simPercent)*Number(simTp)/10000,true)}<input type="range" min="1" max="100" value={simTp} onChange={e=>setSimTp(e.target.value)} style={{width:'100%',accentColor:'#4ade80'}}/></label>
                            <label style={{fontSize:15,fontWeight:850,color:'#f87171'}}>Stop Loss −{simSl}% · {formatPortalMoney(-Number(simCapital)*Number(simPercent)*Number(simSl)/10000)}<input type="range" min="1" max="100" value={simSl} onChange={e=>setSimSl(e.target.value)} style={{width:'100%',accentColor:'#f87171'}}/></label>
                            <div style={{fontSize:14}}>Riesgo inicial: <b style={{color:'#f87171'}}>{formatPortalNumber(Number(simPercent)*Number(simSl)/100,2)}%</b><br/>Ganancia inicial: <b style={{color:'#4ade80'}}>{formatPortalNumber(Number(simPercent)*Number(simTp)/100,2)}%</b></div>
                            <div style={{fontSize:14}}>Beneficio/riesgo: <b>{formatPortalNumber(Number(simTp)/Number(simSl),2)}:1</b><br/>Win rate de equilibrio: <b>{formatPortalNumber(100*Number(simSl)/(Number(simTp)+Number(simSl)),2)}%</b></div>
                          </div>
                          <small style={{opacity:.7}}>{tradeJournalMode==='EDUCATIONAL'&&!personalTradeJournal?'TP/SL aplicados a trades simulados.':'Simulación hipotética: TP/SL aplicados a ganadores y perdedores históricos; el historial original no cambia.'} Sin comisiones; la pérdida real puede superar el stop.</small>
                          <div style={{display:'grid',gridTemplateColumns:'repeat(4,minmax(0,1fr))',gap:8,marginTop:12}}>
                            {[['fixed','Monto fijo','Misma cantidad en cada trade'],['protected','% protegido','Sube con nuevos máximos; mantiene entrada durante retrocesos'],['compound','Compuesto puro','Recalcula el % sobre el balance después de cada trade'],['limited','Protegido con límite','Protege el monto sin superar la exposición máxima']].map(([mode,title,desc])=><button type="button" role="switch" aria-checked={simMode===mode} key={mode} onClick={()=>setSimMode(mode as any)} style={{textAlign:'left',padding:'13px 14px',borderRadius:10,border:`1px solid ${simMode===mode?'#60a5fa':'rgba(148,163,184,.20)'}`,background:simMode===mode?'rgba(59,130,246,.14)':'rgba(7,23,42,.7)',color:'#fff',cursor:'pointer'}}><span style={{display:"inline-flex",width:30,height:16,borderRadius:12,background:simMode===mode?"#2563eb":"#475569",justifyContent:simMode===mode?"flex-end":"flex-start",padding:2,verticalAlign:"middle",marginRight:8}}><span style={{width:12,height:12,borderRadius:"50%",background:"white"}}/></span><b style={{fontSize:17}}>{title}</b><div style={{fontSize:14,opacity:.76,marginTop:5,lineHeight:1.3}}>{desc}</div></button>)}
                          </div>
                          {simMode==='limited' && <label style={{display:'block',marginTop:12,fontSize:16,fontWeight:950,color:'#c084fc'}}>Límite máximo de exposición · {effectiveSimLimit}%<input type="range" min={Number(simPercent)} max="100" step="1" value={effectiveSimLimit} onChange={e=>setSimLimit(e.target.value)} style={{width:'100%',accentColor:'#c084fc'}}/><small style={{display:'block',fontSize:14,fontWeight:500}}>La inversión nunca supera este porcentaje del saldo actual.</small></label>}
                          <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:10,marginTop:10}}>
                            <select value={simStrategy} onChange={e=>setSimStrategy(e.target.value as any)} style={{padding:'12px 11px',fontSize:16,fontWeight:750,borderRadius:9,border:'1px solid rgba(148,163,184,.22)',background:'#07172a',color:'#fff'}}><option value="ALL">Todas las estrategias</option>{tradeStrategies.map(x=><option key={x}>{x}</option>)}</select>
                            <div style={{display:'flex',gap:8}}>{(['CALL','PUT'] as const).map(type=>{const active=simOptionType==='ALL'||simOptionType===type;const color=type==='CALL'?'#4ade80':'#f87171';return <button key={type} type="button" role="switch" aria-checked={active} onClick={()=>setSimOptionType(prev=>prev==='ALL'?(type==='CALL'?'PUT':'CALL'):prev===type?'NONE':prev==='NONE'?type:'ALL')} style={{fontSize:16,flex:1,display:'flex',alignItems:'center',justifyContent:'center',gap:8,borderRadius:9,border:`1px solid ${active?color:'#334155'}`,background:'#07172a',color,opacity:active?1:.5,cursor:'pointer'}}><svg width="14" height="24" viewBox="0 0 14 24"><path d="M7 1V23" stroke={color}/><rect x="3" y="6" width="8" height="12" fill={color}/></svg>{type}<span style={{borderRadius:12,width:28,height:16,background:active?color:'#475569',display:'flex',justifyContent:active?'flex-end':'flex-start',padding:2}}><span style={{width:12,height:12,borderRadius:'50%',background:'white'}}/></span></button>})}</div>
                          </div>
                        </div>
                        <div style={{display:'grid',gridTemplateColumns:'repeat(6,minmax(0,1fr))',gap:9,marginBottom:12}}>{[
                          ['CAPITAL INICIAL',formatPortalMoney(capitalSimulation.initial)],['CAPITAL FINAL',formatPortalMoney(capitalSimulation.finalBalance)],['GANANCIA / PÉRDIDA',formatPortalMoney(capitalSimulation.profit,true)],['RETORNO',tradePct(capitalSimulation.returnPct)],['TRADES',formatPortalNumber(capitalSimulation.rows.length)],['MÁX. DRAWDOWN',`${formatPortalNumber(capitalSimulation.maxDrawdown,1)}%`]
                        ].map(([l,v])=><div key={String(l)} style={{border:'1px solid rgba(96,165,250,.15)',borderRadius:12,padding:'12px 13px',background:'rgba(6,24,47,.78)'}}><div style={{fontSize:13,fontWeight:900,opacity:.72}}>{l}</div><div style={{fontSize:30,fontWeight:950,marginTop:7,lineHeight:1.05}}>{v}</div></div>)}</div>
                        <div style={{padding:14,marginBottom:12,border:'1px solid #29466a',borderRadius:14,background:'#081a30'}}>
                          <div style={{fontWeight:950,fontSize:18,marginBottom:10}}>COMPARACIÓN DE CAPITAL Y RIESGO</div>
                          
                          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(150px,1fr))',gap:12}}>{comparison.map((r,i)=>{const color=['#94a3b8','#60a5fa','#4ade80','#c084fc'][i];return <div key={r.mode}><div style={{color,fontWeight:800,fontSize:18}}>{['Fijo','Compuesto','Protegido','Protegido con límite'][i]}</div><strong style={{fontSize:25}}>{formatPortalMoney(r.balance)}</strong><div style={{height:8,background:'#26364b',borderRadius:8,margin:'6px 0'}}><div style={{height:8,borderRadius:8,background:color,width:`${100*r.balance/Math.max(1,...comparison.map(x=>x.balance))}%`}}/></div><small style={{fontSize:14}}>Drawdown máximo: {formatPortalNumber(r.dd,1)}%</small></div>})}</div>
                          <small style={{fontSize:13,display:'block',marginTop:8}}>Comparación sobre los mismos trades filtrados, sin comisiones. Límite máximo de exposición: {effectiveSimLimit}%.</small>
                        </div>
                        <div style={{display:'grid',gridTemplateColumns:'minmax(0,1.35fr) minmax(330px,.65fr)',gap:12,alignItems:'stretch',minHeight:0,overflow:'hidden'}}>
                          <div style={{border:'1px solid rgba(96,165,250,.15)',borderRadius:14,padding:14,background:'rgba(3,16,32,.72)',minHeight:0,height:'100%',overflow:'hidden'}}>
                            <div style={{display:'grid',gridTemplateColumns:'minmax(0,1.4fr) repeat(2,minmax(0,1fr))',gap:14,alignItems:'center',marginBottom:12}}>
                              <div><div style={{fontWeight:950,fontSize:15}}>CURVA DE CAPITAL</div><div style={{fontSize:10,opacity:.6,marginTop:3}}>Evolución del balance después de cada trade</div></div>
                              
                              <div><div style={{fontSize:9.5,fontWeight:900,opacity:.62}}>MEJOR BALANCE</div><div style={{fontSize:17,fontWeight:950,marginTop:3}}>{formatPortalMoney(Math.max(capitalSimulation.initial,...capitalSimulation.rows.map(r=>r.balance)))}</div></div>
                              <div><div style={{fontSize:9.5,fontWeight:900,opacity:.62}}>INVERSIÓN PROMEDIO</div><div style={{fontSize:17,fontWeight:950,marginTop:3}}>{formatPortalMoney(capitalSimulation.avgInvestment)}</div></div>
                              
                              
                            </div>
                            {capitalSimulation.rows.length ? (()=>{const vals=[capitalSimulation.initial,...capitalSimulation.rows.map(r=>r.balance)];const min=Math.min(...vals),max=Math.max(...vals);const span=Math.max(1,max-min);const pts=vals.map((v,i)=>`${(i/(Math.max(1,vals.length-1)))*100},${92-((v-min)/span)*76}`).join(' ');const hoverIndex=capitalCurveHoverIndex===null?null:Math.max(0,Math.min(vals.length-1,capitalCurveHoverIndex));const hoverValue=hoverIndex===null?null:vals[hoverIndex];const hoverRow=hoverIndex && hoverIndex>0?capitalSimulation.rows[hoverIndex-1]:null;const hoverX=hoverIndex===null?0:(hoverIndex/Math.max(1,vals.length-1))*100;const hoverY=hoverValue===null?0:92-((hoverValue-min)/span)*76;return <div style={{height:150,position:'relative',cursor:capitalCurveDragging?'grabbing':'crosshair',userSelect:'none',touchAction:'none'}} onPointerLeave={()=>{if(!capitalCurveDragging)setCapitalCurveHoverIndex(null);}} onPointerDown={(e)=>{e.currentTarget.setPointerCapture(e.pointerId);setCapitalCurveDragging(true);const rect=e.currentTarget.getBoundingClientRect();const ratio=Math.max(0,Math.min(1,(e.clientX-rect.left)/Math.max(1,rect.width)));setCapitalCurveHoverIndex(Math.round(ratio*(vals.length-1)));}} onPointerMove={(e)=>{if(e.pointerType!=='mouse'&&!capitalCurveDragging)return;const rect=e.currentTarget.getBoundingClientRect();const ratio=Math.max(0,Math.min(1,(e.clientX-rect.left)/Math.max(1,rect.width)));setCapitalCurveHoverIndex(Math.round(ratio*(vals.length-1)));}} onPointerUp={(e)=>{if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId);setCapitalCurveDragging(false);}} onPointerCancel={()=>setCapitalCurveDragging(false)}><svg viewBox="0 0 100 100" preserveAspectRatio="none" style={{width:'100%',height:'100%',overflow:'visible',pointerEvents:'none'}}><line x1="0" y1="92" x2="100" y2="92" stroke="rgba(148,163,184,.18)" strokeWidth=".5"/><line x1="0" y1="54" x2="100" y2="54" stroke="rgba(148,163,184,.10)" strokeWidth=".5"/><line x1="0" y1="16" x2="100" y2="16" stroke="rgba(148,163,184,.10)" strokeWidth=".5"/><polyline points={pts} fill="none" stroke={capitalSimulation.profit>=0?'#22c55e':'#ef4444'} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round"/>{hoverIndex!==null?<line x1={hoverX} y1="10" x2={hoverX} y2="92" stroke="rgba(255,255,255,.28)" strokeWidth=".35" vectorEffect="non-scaling-stroke"/>:null}</svg>{hoverIndex!==null?<div style={{position:'absolute',left:`${hoverX}%`,top:`${hoverY}%`,width:9,height:9,borderRadius:'50%',background:capitalSimulation.profit>=0?'#22c55e':'#ef4444',boxShadow:`0 0 0 3px ${capitalSimulation.profit>=0?'rgba(34,197,94,.18)':'rgba(239,68,68,.18)'}`,transform:'translate(-50%,-50%)',pointerEvents:'none',zIndex:2}}/>:null}{hoverIndex!==null&&hoverValue!==null?<div style={{position:'absolute',top:6,left:`${hoverX>70?Math.max(2,hoverX-3):Math.min(98,hoverX+3)}%`,transform:hoverX>70?'translateX(-100%)':'translateX(0)',pointerEvents:'none',minWidth:190,padding:'11px 13px',borderRadius:10,border:'1px solid rgba(96,165,250,.35)',background:'rgba(3,13,28,.96)',boxShadow:'0 10px 30px rgba(0,0,0,.35)',fontSize:13,lineHeight:1.45,zIndex:3}}><div style={{fontWeight:950,color:'#fff',fontSize:14}}>{hoverIndex===0?'Capital inicial':`Trade #${formatPortalNumber(hoverIndex)}`}</div><div style={{marginTop:5}}>Balance: <strong style={{fontSize:14}}>{formatPortalMoney(hoverValue)}</strong></div>{hoverRow?<><div>P/L: <strong style={{color:hoverRow.pnl>=0?'#4ade80':'#f87171',fontSize:14}}>{formatPortalMoney(hoverRow.pnl,true)}</strong></div><div>Resultado: <strong style={{color:Number(hoverRow.result_pct)>=0?'#4ade80':'#f87171',fontSize:14}}>{tradePct(Number(hoverRow.result_pct))}</strong></div></>:null}</div>:null}<div style={{position:'absolute',left:0,bottom:-2,fontSize:9,opacity:.55}}>Inicio {formatPortalMoney(capitalSimulation.initial)}</div><div style={{position:'absolute',right:0,bottom:-2,fontSize:9,opacity:.55}}>{formatPortalNumber(capitalSimulation.rows.length)} trades</div></div>})() : <div style={{height:150,display:'grid',placeItems:'center',opacity:.65}}>No hay trades para graficar.</div>}
                          </div>
                          <div style={{border:'1px solid rgba(96,165,250,.15)',borderRadius:14,padding:16,background:'rgba(3,16,32,.72)',display:'grid',gridTemplateColumns:'1fr 1.15fr',gap:14,alignItems:'center',minHeight:0,height:'100%',overflow:'hidden'}}>
                            <div>
                              <div style={{fontWeight:950,fontSize:15,marginBottom:12}}>TOTALES</div>
                              <div style={{display:'grid',gap:10}}>
                                <div><div style={{fontSize:10.5,fontWeight:900,opacity:.68}}>TOTAL GAINS</div><div style={{fontSize:21,fontWeight:950,color:'#4ade80'}}>{formatPortalMoney(capitalGainLoss.totalGains,true)}</div></div>
                                <div><div style={{fontSize:10.5,fontWeight:900,opacity:.68}}>TOTAL LOSSES</div><div style={{fontSize:21,fontWeight:950,color:'#f87171'}}>-{formatPortalMoney(capitalGainLoss.totalLosses)}</div></div>
                                <div><div style={{fontSize:10.5,fontWeight:900,opacity:.68}}>NET GAIN / LOSS</div><div style={{fontSize:21,fontWeight:950,color:capitalGainLoss.net>=0?'#4ade80':'#f87171'}}>{formatPortalMoney(capitalGainLoss.net,true)}</div></div>
                              </div>
                            </div>
                            <div style={{position:'relative',height:145,display:'grid',placeItems:'end center'}}>
                              <svg viewBox="0 0 170 100" style={{position:'absolute',inset:0,width:'100%',height:'100%',overflow:'visible'}} aria-hidden="true">
                                <path d="M15 88 A70 70 0 0 1 155 88" pathLength="100" fill="none" stroke="#dc2626" strokeWidth="19" strokeLinecap="butt"/>
                                <path d="M15 88 A70 70 0 0 1 155 88" pathLength="100" fill="none" stroke="#22c55e" strokeWidth="19" strokeLinecap="butt" strokeDasharray={`${Math.max(0,Math.min(100,capitalGainLoss.ratio))} ${101-Math.max(0,Math.min(100,capitalGainLoss.ratio))}`}/>
                              </svg>
                              <div style={{position:'relative',zIndex:1,textAlign:'center',paddingBottom:7}}><div style={{fontSize:11,fontWeight:900,opacity:.72}}>GAIN/LOSS RATIO</div><div style={{fontSize:31,fontWeight:950,lineHeight:1.05}}>{formatPortalNumber(capitalGainLoss.ratio,1)}%</div></div>
                            </div>
                          </div>
                        </div>
                        <div onPointerDown={beginSimulatorResize} title="Arrastra para cambiar el tamaño del simulador y la tabla" style={{height:12,position:'relative',zIndex:5,transform:`translateY(${Math.min(0,simulatorChartHeight)}px)`,cursor:'ns-resize',touchAction:'none',display:'grid',placeItems:'center',userSelect:'none'}}><div style={{width:76,height:4,borderRadius:999,background:'rgba(96,165,250,.48)'}}/></div>
                        <div className="mobile-wide-table mj-history mj-sim-history" style={{border:'1px solid rgba(96,165,250,.15)',borderRadius:14,overflow:'hidden',background:'rgba(3,16,32,.72)',minHeight:130,position:'relative',zIndex:4,transform:`translateY(${Math.min(0,simulatorChartHeight)}px)`,height:simulatorChartHeight<0?`calc(100% + ${-simulatorChartHeight}px)`:'100%',backgroundColor:'#07172a',display:'flex',flexDirection:'column'}}>
                          <div style={{padding:'14px 16px',fontWeight:950,fontSize:17,display:'flex',justifyContent:'space-between',gap:10}}><span>BALANCE TRADE POR TRADE</span><span style={{fontSize:12,opacity:.65,fontWeight:700}}>{formatPortalNumber(capitalSimulation.rows.length)} operaciones · desplaza para ver más</span></div>
                          <div style={{display:'grid',gridTemplateColumns:'.35fr 1.15fr .55fr .55fr 1.15fr .65fr .8fr .75fr .85fr .75fr',gap:9,padding:'13px 14px',fontSize:15,opacity:.88,fontWeight:950,background:'rgba(7,23,42,.96)'}}><span>#</span><span>Fecha</span><span>Ticker</span><span>Tipo</span><span>Estrategia</span><span>Resultado</span><span>Inversión</span><span>P/L $</span><span>Balance</span><span>Estado</span></div>
                          <div style={{flex:1,minHeight:0,overflowY:'auto',overflowX:'hidden',overscrollBehavior:'contain',scrollbarGutter:'stable',paddingBottom:8}}>
                            {capitalSimulation.rows.length?capitalSimulation.rows.map(r=><div key={r.id} style={{display:'grid',gridTemplateColumns:'.35fr 1.15fr .55fr .55fr 1.15fr .65fr .8fr .75fr .85fr .75fr',gap:9,alignItems:'center',padding:'13px 14px',borderTop:'1px solid rgba(148,163,184,.10)',fontSize:16,background:r.pnl>=0?'rgba(34,197,94,.018)':'rgba(239,68,68,.025)'}}><span>{formatPortalNumber(r.index)}</span><span>{new Date(r.created_at).toLocaleDateString('en-US',{timeZone:'America/New_York',month:'2-digit',day:'2-digit',year:'numeric'})}</span><b>{r.ticker}</b><b>{r.option_type}</b><span>{r.strategy}</span><b style={{color:Number(r.result_pct)>=0?'#4ade80':'#f87171'}}>{tradePct(Number(r.result_pct))}</b><span>{formatPortalMoney(r.investment)}</span><b style={{color:r.pnl>=0?'#4ade80':'#f87171'}}>{formatPortalMoney(r.pnl,true)}</b><b>{formatPortalMoney(r.balance)}</b><span style={{fontSize:14,fontWeight:950,color:r.pnl>=0?'#4ade80':'#fbbf24'}}>{(simMode==='protected'||simMode==='limited')?r.note:(r.pnl>=0?'Ganancia':'Retroceso')}</span></div>):<div style={{padding:18,opacity:.7}}>No hay trades para los filtros y fechas seleccionados.</div>}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                ) : null}
                {activeTab === 'biblioteca'  && activeLibraryVideo ? (
                  <div
                    style={{
                      position: 'relative',
                      width: '100%',
                      height: '100%',
                      border: 0,
                      display: 'block',
                    }}
                  >
                    <iframe
                      src={`${activeLibraryVideo.url}${activeLibraryVideo.url.includes('?') ? '&' : '?'}quality=1080&autoplay=1&muted=0&playsinline=1&title=0&byline=0&portrait=0&dnt=1`}
                      title={activeLibraryVideo.title || 'Video de biblioteca'}
                      allow="autoplay; fullscreen; picture-in-picture; encrypted-media; web-share"
                      allowFullScreen
                      style={{
                        width: '100%',
                        height: '100%',
                        border: 0,
                        display: 'block',
                      }}
                    />
                  </div>
                ) : activeTab === 'biblioteca' && activeImageUrl ? (
                  <div
                    style={{
                      width: '100%',
                      height: '100%',
                      display: 'grid',
                      placeItems: 'center',
                      background: '#000',
                      padding: 18,
                    }}
                  >
                    <img
                      src={activeImageUrl}
                      alt={activeImageTitle || 'Imagen de biblioteca'}
                      style={{
                        maxWidth: '100%',
                        maxHeight: '100%',
                        width: 'auto',
                        height: 'auto',
                        objectFit: 'contain',
                        display: 'block',
                        borderRadius: 18,
                      }}
                    />
                  </div>
                ) : liveAccessBlocked ? (
                  <div style={{ display: 'grid', placeItems: 'center', height: '100%', padding: 24, textAlign: 'center' }}>
                    <div style={{ maxWidth: 720 }}>
                      <div className="eyebrow" style={{ marginBottom: 12 }}>Clases pausadas</div>
                      <h2 style={{ marginTop: 0, marginBottom: 12, fontSize: 42 }}>LIVE bloqueado mientras tus clases estén pausadas</h2>
                      <p className="helper" style={{ fontSize: 18, lineHeight: 1.6, margin: '0 auto 18px' }}>
                        Para entrar a una clase en vivo debes reactivar primero tus clases desde “Mis clases”.
                      </p>
                      <button
                        className="btn btn-primary"
                        onClick={() => router.push('/mis-clases')}
                      >
                        Ir a Mis clases
                      </button>
                    </div>
                  </div>
                ) : liveSessionLoading && selectedVideo?.is_live && !isChatAdmin ? (
                  <div style={{ display: 'grid', placeItems: 'center', height: '100%', padding: 24, textAlign: 'center' }}>
                    <div style={{ maxWidth: 720 }}>
                      <div className="eyebrow" style={{ marginBottom: 12 }}>Clase en vivo</div>
                      <h2 style={{ marginTop: 0, marginBottom: 12, fontSize: 42 }}>Verificando clase en vivo...</h2>
                    </div>
                  </div>
                ) : liveSessionUnavailable ? (
                  waitingScreen
                ) : liveAttendanceLoading && selectedVideo?.is_live && !isChatAdmin && activeLiveSession ? (
                  <div style={{ display: 'grid', placeItems: 'center', height: '100%', padding: 24, textAlign: 'center' }}>
                    <div style={{ maxWidth: 720 }}>
                      <div className="eyebrow" style={{ marginBottom: 12 }}>Clase en vivo</div>
                      <h2 style={{ marginTop: 0, marginBottom: 12, fontSize: 42 }}>Verificando asistencia...</h2>
                      <p className="helper" style={{ fontSize: 18, lineHeight: 1.6, margin: '0 auto' }}>
                        Estamos validando tu acceso a esta sesión.
                      </p>
                    </div>
                  </div>
                ) : liveAttendanceRequired ? (
                  <div style={{ display: 'grid', placeItems: 'center', height: '100%', padding: 24, textAlign: 'center' }}>
                    <div style={{ maxWidth: 720 }}>
                      <div className="eyebrow" style={{ marginBottom: 12 }}>Clase en vivo</div>
                      <h2 style={{ marginTop: 0, marginBottom: 12, fontSize: 42 }}>Confirma tu asistencia para entrar</h2>
                      <p className="helper" style={{ fontSize: 18, lineHeight: 1.6, margin: '0 auto 18px' }}>
                        La transmisión se habilitará después de confirmar tu asistencia a la clase de hoy.
                      </p>
                      <button className="btn btn-primary" onClick={() => { setAttendanceError(null); setShowAttendanceModal(true); }}>
                        Confirmar asistencia y entrar
                      </button>
                    </div>
                  </div>
                ) : cloudflareWaiting ? (
                  waitingScreen
                ) : showIframe ? (
                  <div style={{
  position: 'relative',
  top: '50%',
  left: '50%',
  width: '100%',
  height: '100%',
  border: 0,
  display: 'block',
  transform: 'translate(-50%, -50%)',
}}>
                    <iframe
                      key={selectedVideo!.video_url}
                      ref={liveVideoIframeRef}
                      onLoad={() => {
                        if (selectedVideo?.is_live && isCloudflarePlayerUrl(selectedVideo.video_url)) {
                          // Presence indicates the embedded player loaded, not verified media playback.
                          liveWatchingRef.current = true;
                          publishLivePresence(true);
                        } else subscribeToVimeoPlaybackEvents();
                      }}
                      src={isCloudflarePlayerUrl(selectedVideo!.video_url) ? withCloudflareLivePoster(selectedVideo!.video_url) : `${selectedVideo!.video_url}${selectedVideo!.video_url.includes('?') ? '&' : '?'}quality=1080&autoplay=1&muted=0&playsinline=1&title=0&byline=0&portrait=0&dnt=1`}
                      title={selectedVideo?.title || 'Clase'}
                      allow="autoplay; fullscreen; picture-in-picture; encrypted-media; web-share"
                      allowFullScreen
                      onError={() => setVideoUnavailable(true)}
                      style={{
  width: '100%',
  height: '100%',
  border: 0,
  display: 'block',
  objectFit: 'cover'
}}
                    />

                  </div>
                ) : hasPlayableVideo ? (
                  <div style={{ display: 'grid', placeItems: 'center', height: '100%', padding: 24, textAlign: 'center' }}>
                    <div>
                      <div className="eyebrow" style={{ marginBottom: 10 }}>
                        {selectedVideo?.is_live ? 'Clase en vivo' : 'Clase grabada'}
                      </div>
                      <h2 style={{ marginTop: 0, marginBottom: 10 }}>{selectedVideo ? labelForVideo(selectedVideo) : ''}</h2>
                      <p className="helper" style={{ maxWidth: 620, margin: '0 auto 16px' }}>
                        {selectedVideo?.description || 'Este video fue cargado, pero la URL no parece ser un enlace embebible compatible.'}
                      </p>
                      <a
                        href={selectedVideo?.video_url}
                        target="_blank"
                        rel="noreferrer"
                        className="btn btn-primary"
                      >
                        Abrir video
                      </a>
                    </div>
                  </div>
                ) : (
                  <div style={{ position: 'relative', display: 'grid', placeItems: 'center', height: '100%', padding: 24, textAlign: 'center' }}>
                    <div>
                      <div className="eyebrow" style={{ marginBottom: 10 }}>
                        {videoUnavailable ? 'Transmisión temporalmente no disponible' : 'Próxima clase programada'}
                      </div>
                      <h2 style={{ marginTop: 0, fontSize: 54, lineHeight: 1.05, marginBottom: 16 }}>
                        {videoUnavailable
                          ? 'Transmisión en VIVO'
                          : nextScheduledClass
                            ? 'La próxima clase se reproducirá en este portal'
                            : 'Transmisión en VIVO'}
                      </h2>
                      <p className="helper" style={{ maxWidth: 760, fontSize: 20, lineHeight: 1.6, margin: '0 auto 14px' }}>
                        {videoUnavailable
                          ? 'Estamos preparando la próxima transmisión para tu acceso.'
                          : nextScheduledClass
                            ? formatNextClassDateNY(nextScheduledClass.published_at)
                            : 'Estamos preparando la próxima transmisión para tu acceso'}
                      </p>
                      {videoUnavailable ? (
                        <p className="helper" style={{ maxWidth: 620, margin: '0 auto', fontSize: 16, opacity: 0.82 }}>
                          El video actual no está disponible en este momento. Puedes volver a intentarlo más tarde.
                        </p>
                      ) : nextScheduledClass?.title ? (
                        <p className="helper" style={{ maxWidth: 620, margin: '0 auto', fontSize: 16, opacity: 0.82 }}>
                          {nextScheduledClass.title}
                        </p>
                      ) : (
                        <p className="helper" style={{ maxWidth: 620, margin: '0 auto', fontSize: 16, opacity: 0.82 }}>
                          Puede seleccionar un video de su biblioteca para reproducir.
                        </p>
                      )}
                    </div>
                  </div>
                )}
                </>
              </div>
            </>
          ) : (
            <>
              <div className="notice">Tu usuario ya está listo. Activa una suscripción para entrar a la clase en vivo.</div>
              <div className="cards" style={{ marginBottom: 0 }}>
                {plans.map((plan) => {
                  return (
                    <div className="card" key={plan.key}>
                      <h3>{plan.title}</h3>
                      <p className="small" style={{ marginBottom: 12 }}>
                        {plan.description}
                      </p>

                      <div style={{ display: 'grid', gap: 10 }}>
                        <button
                          className="btn btn-primary"
                          style={{ width: '100%' }}
                          onClick={() =>
                            router.push(
                              `/checkout-confirm?subscriptionPriceKey=${encodeURIComponent(plan.subscriptionPriceKey)}&oneTimePriceKey=${encodeURIComponent(plan.oneTimePriceKey)}&title=${encodeURIComponent(plan.title)}${plan.key === 'intensiveApril2026' ? `&classesOverride=5&hidePurchaseType=1&levelOverride=${encodeURIComponent('INTENSIVE_TWO_DAY')}` : ''}`
                            )
                          }
                          disabled={checkingOut !== null}
                        >
                          {plan.buttonLabel}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {error && <p className="error">{error}</p>}
        </section>

        <aside
          className="panel"
          style={{
            height: '90vh',
            minHeight: '90vh',
            display: 'flex',
            flexDirection: 'column',
            overflowY: 'auto',
            padding: 18,
            background: 'linear-gradient(180deg, rgba(6,20,45,0.84) 0%, rgba(3,12,29,0.88) 100%)',
            boxShadow: '0 18px 48px rgba(0,0,0,0.18)',
            backdropFilter: 'blur(10px)',
            border: '1px solid rgba(96,165,250,0.10)',
          }}
        >
          {accessActive ? (
            <>
              {/* RESUMEN SUPERIOR */}
              {isChatAdmin ? (
                <div style={{marginBottom: showAdminMetrics ? 18 : 10}}>
                  <button type="button" onClick={()=>setShowAdminMetrics(v=>!v)} style={{width:'100%',minHeight:32,border:'1px solid rgba(114,161,216,.20)',borderRadius:10,background:'rgba(4,15,31,.58)',color:'rgba(255,255,255,.78)',fontSize:11.5,fontWeight:850,cursor:'pointer',marginBottom:showAdminMetrics?8:0}}>{showAdminMetrics ? '▴ Ocultar métricas administrativas' : '▾ Mostrar métricas administrativas'}</button>
                  {showAdminMetrics ? <div className="mobile-admin-metrics"
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(4, minmax(0,1fr))',
                    gap: 10,
                    padding: 10,
                    marginBottom: 18,
                    borderRadius: 18,
                    background: 'linear-gradient(135deg, rgba(8,24,48,.94), rgba(5,15,32,.92))',
                    border: '1px solid rgba(114,161,216,.22)',
                    boxShadow: '0 14px 34px rgba(0,0,0,.18)',
                  }}
                >
                  {[
                    { label: 'Estudiantes', value: metricsSimulation.enabled ? metricsSimulation.students : adminStudentStats.total, icon: 'classes' as PortalIconName, color: '#b46cff', bg: 'rgba(125,65,190,.16)', border: 'rgba(180,108,255,.38)' },
                    { label: 'Presentes LIVE', value: metricsSimulation.enabled ? metricsSimulation.present_live : liveAudience.filter((row) => row.is_watching).length, icon: 'live' as PortalIconName, color: '#20e493', bg: 'rgba(0,132,84,.16)', border: 'rgba(32,228,147,.38)' },
                    { label: 'Pausados', value: metricsSimulation.enabled ? metricsSimulation.paused : adminStudentStats.paused, icon: 'pause' as PortalIconName, color: '#ffae21', bg: 'rgba(165,99,0,.16)', border: 'rgba(255,174,33,.38)' },
                    { label: 'Conectados ahora', value: metricsSimulation.enabled ? metricsSimulation.connected_now : liveAudience.length, icon: 'wifi' as PortalIconName, color: '#58a7ff', bg: 'rgba(27,104,205,.16)', border: 'rgba(88,167,255,.38)' },
                  ].map((item) => (
                    <div key={item.label} style={{ minWidth: 0, minHeight: 98, padding: '10px 7px 9px', borderRadius: 14, display: 'grid', gridTemplateRows: '56px auto', alignItems: 'center', justifyItems: 'center', background: 'rgba(4,15,31,.62)', border: '1px solid rgba(114,161,216,.16)', overflow: 'hidden' }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, width: '100%', minWidth: 0 }}>
                        <span style={{ width: 48, height: 48, flex: '0 0 auto', borderRadius: 13, display: 'grid', placeItems: 'center', color: item.color, background: item.bg, border: `1px solid ${item.border}`, boxShadow: `0 0 22px ${item.bg}` }}>
                          <PortalIcon name={item.icon} size={27} />
                        </span>
                        <div style={{ fontSize: 27, lineHeight: 1, fontWeight: 950, color: '#fff', minWidth: 20, textAlign: 'center' }}>{item.value}</div>
                      </div>
                      <div style={{ width: '100%', paddingTop: 4, fontSize: 10.5, lineHeight: 1.12, fontWeight: 850, color: 'rgba(255,255,255,.82)', textAlign: 'center', whiteSpace: 'normal', overflowWrap: 'normal', wordBreak: 'normal' }}>{item.label}</div>
                    </div>
                  ))}
                  </div> : null}
                </div>
              ) : (
                <div
                  style={{
                    display: 'grid', gridTemplateColumns: '1fr auto', alignItems: 'center', gap: 14, padding: '19px 19px', marginBottom: 14, borderRadius: 18,
                    background: 'linear-gradient(135deg, rgba(8,24,48,.94), rgba(5,15,32,.92))', border: '1px solid rgba(114,161,216,.22)', boxShadow: '0 14px 34px rgba(0,0,0,.18)',
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12.5, fontWeight: 850, color: 'rgba(255,255,255,.72)', marginBottom: 7 }}>
                      <span style={{ width: 15, height: 15, borderRadius: '50%', border: '1px solid rgba(255,255,255,.35)', display: 'inline-grid', placeItems: 'center', fontSize: 9 }}>i</span>Tus clases
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ width: 9, height: 9, borderRadius: '50%', background: classesPaused ? '#f59e0b' : '#18df8b', boxShadow: classesPaused ? '0 0 12px rgba(245,158,11,.45)' : '0 0 12px rgba(24,223,139,.45)' }} />
                      <span style={{ fontSize: 31, lineHeight: 1, fontWeight: 950, color: classesPaused ? '#fbbf24' : '#27e79a' }}>{classesPaused ? 'PAUSADO' : 'ACTIVO'}</span>
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'stretch', gap: 16 }}>
                    <div style={{ width: 1, background: 'rgba(255,255,255,.12)' }} />
                    <div style={{ minWidth: 104, textAlign: 'center' }}><div style={{ fontSize: 39, lineHeight: 1, fontWeight: 950 }}>{classesRemaining ?? '—'}</div><div style={{ fontSize: 12, fontWeight: 750, marginTop: 6, color: 'rgba(255,255,255,.75)' }}>clases restantes</div></div>
                  </div>
                  <button type="button" className="btn btn-secondary" onClick={() => router.push('/mis-clases')} style={{ gridColumn: '1 / -1', justifySelf: 'center', minWidth: 230, padding: '10px 16px', borderRadius: 999, fontSize: 13, fontWeight: 850, background: 'rgba(255,255,255,.055)' }}>Ver detalles en Mis clases &nbsp; →</button>
                </div>
              )}

              {/* TABS */}
              <div className="mobile-dashboard-tabs"
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(3, minmax(0,1fr))',
                  gap: 0,
                  marginBottom: 14,
                  borderRadius: 14,
                  overflow: 'hidden',
                  border: '1px solid rgba(114,161,216,.25)',
                  background: 'rgba(4,13,28,.76)',
                }}
              >
                {[
                  { key: 'videos' as const, label: 'VIDEOS', icon: 'videos' as const },
                  { key: 'chatLive' as const, label: unreadChatCount > 0 ? `CHAT LIVE (${unreadChatCount})` : 'CHAT LIVE', icon: 'chat' as const },
                  { key: 'biblioteca' as const, label: 'BIBLIOTECA', icon: 'book' as const },
                ].map((tab) => {
                  const isActive = activeTab === tab.key;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => setActiveTab(tab.key)}
                      style={{
                        minHeight: 56,
                        padding: '0 10px',
                        border: 0,
                        borderRight: tab.key !== 'biblioteca' ? '1px solid rgba(114,161,216,.18)' : 0,
                        background: isActive ? 'linear-gradient(180deg,#246fe8,#185ac6)' : 'transparent',
                        color: isActive ? '#fff' : 'rgba(255,255,255,.84)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 9,
                        fontSize: 12.5,
                        fontWeight: 900,
                        cursor: 'pointer',
                      }}
                    >
                      <PortalIcon name={tab.icon} size={25} />
                      <span style={{ whiteSpace: 'nowrap' }}>{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              {activeTab === 'videos' ? (
                <>
                  {/* PRÓXIMA CLASE */}
                  <div className="mobile-class-clock"
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '56px 1fr auto',
                      gap: 12,
                      alignItems: 'center',
                      padding: '17px 17px',
                      marginBottom: 14,
                      borderRadius: 16,
                      background: 'linear-gradient(135deg, rgba(14,43,78,.86), rgba(7,24,49,.86))',
                      border: '1px solid rgba(80,135,211,.30)',
                    }}
                  >
                    <div style={{ width: 48, height: 48, borderRadius: 13, display: 'grid', placeItems: 'center', color: '#4f91ff', background: 'rgba(28,78,172,.20)', border: '1px solid rgba(55,116,226,.38)' }}>
                      <PortalIcon name="calendar" size={29} />
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 11, letterSpacing: 1, fontWeight: 900, color: '#78aaff', marginBottom: 6 }}>CLASE DE HOY</div>
                      <div style={{ fontSize: 17, fontWeight: 900, lineHeight: 1.28 }}>
                        {todayClassTopic}
                      </div>
                      <div style={{ fontSize: 12.5, color: 'rgba(255,255,255,.68)', marginTop: 6 }}>Clase diaria · 9:00 AM hora de New York</div>
                    </div>
                    <div style={{ textAlign: 'right', paddingLeft: 10, borderLeft: '1px solid rgba(255,255,255,.10)' }}>
                      <div style={{ fontSize: 10, letterSpacing: .8, fontWeight: 800, color: 'rgba(255,255,255,.58)' }}>HORA NY</div>
                      <div style={{ fontSize: 20, fontWeight: 900, color: '#65a1ff', marginTop: 5 }}>{nowText || '—'}</div>
                      <div style={{ fontSize: 10.5, color: 'rgba(255,255,255,.62)', marginTop: 4, textTransform: 'none', whiteSpace: 'nowrap' }}>{nyDateText || '—'}</div>
                    </div>
                  </div>

                  {/* LIVE DESTACADO */}
                  {visibleLibraryVideos.find((video) => video.is_live) ? (() => {
                    const liveVideo = visibleLibraryVideos.find((video) => video.is_live)!;
                    const selected = selectedVideoId === liveVideo.id;
                    return (
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          if (!isChatAdmin && (pauseStatusLoading || classesPaused)) return;
                          setActiveLibraryVideo(null);
                          setSelectedVideoId(liveVideo.id);
                        }}
                        onKeyDown={(event) => {
                          if (event.key !== 'Enter' && event.key !== ' ') return;
                          event.preventDefault();
                          if (!isChatAdmin && (pauseStatusLoading || classesPaused)) return;
                          setActiveLibraryVideo(null);
                          setSelectedVideoId(liveVideo.id);
                        }}
                        style={{
                          padding: '17px 17px',
                          marginBottom: 14,
                          borderRadius: 16,
                          background: isLiveClassActive
                            ? (selected ? 'linear-gradient(135deg,rgba(0,113,72,.24),rgba(5,23,39,.92))' : 'linear-gradient(135deg,rgba(0,81,53,.18),rgba(5,23,39,.90))')
                            : 'linear-gradient(135deg,rgba(70,78,92,.18),rgba(18,24,34,.90))',
                          border: isLiveClassActive ? '1px solid rgba(17,218,139,.68)' : '1px solid rgba(148,163,184,.25)',
                          boxShadow: isLiveClassActive ? '0 12px 30px rgba(0,94,60,.13)' : '0 12px 30px rgba(0,0,0,.10)',
                          cursor: classesPaused && !isChatAdmin ? 'default' : 'pointer',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 11 }}>
                          <div style={{ fontSize: 11, fontWeight: 850, color: 'rgba(255,255,255,.72)' }}>CLASE EN VIVO</div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 900, color: isLiveClassActive ? '#22e596' : 'rgba(203,213,225,.72)' }}>
                            <span style={{ width: 6, height: 6, borderRadius: '50%', background: isLiveClassActive ? '#22e596' : '#94a3b8' }} /> {isLiveClassActive ? 'EN VIVO' : 'INACTIVA'}
                          </div>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: '60px 1fr', gap: 11, alignItems: 'center' }}>
                          <div style={{ color: isLiveClassActive ? '#17e28f' : '#94a3b8', display: 'grid', placeItems: 'center' }}>
                            <PortalIcon name="live" size={42} />
                          </div>
                          <div>
                            <div style={{ fontSize: 17, fontWeight: 900 }}>{labelForVideo(liveVideo)}</div>
                            <div style={{ fontSize: 12.5, color: 'rgba(255,255,255,.66)', marginTop: 3 }}>
                              {classesPaused && !isChatAdmin ? 'Tus clases están pausadas' : isLiveClassActive ? 'Clase activa en este momento' : 'No hay una clase activa en este momento'}
                            </div>
                          </div>

                        </div>
                      </div>
                    );
                  })() : null}

                  {/* REPETICIONES RECIENTES */}
                  <div
                    style={{
                      borderRadius: 16,
                      border: '1px solid rgba(114,161,216,.20)',
                      background: 'linear-gradient(180deg,rgba(7,20,40,.82),rgba(5,15,31,.80))',
                      overflow: 'hidden',
                      marginBottom: 12,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '16px 17px', borderBottom: '1px solid rgba(114,161,216,.14)' }}>
                      <div style={{ fontSize: 12.5, fontWeight: 900, letterSpacing: .9, color: 'rgba(255,255,255,.72)' }}>REPETICIONES RECIENTES</div>
                      <div style={{ fontSize: 12, fontWeight: 800, color: '#6ca7ff' }}>Recientes →</div>
                    </div>

                    <div
                      style={{
                        maxHeight: 248,
                        overflowY: 'auto',
                        overscrollBehavior: 'contain',
                        scrollbarWidth: 'thin',
                        scrollbarColor: 'rgba(80,145,235,.55) rgba(4,14,29,.30)',
                      }}
                    >
                    {visibleLibraryVideos.filter((video) => !video.is_live).length ? (
                      visibleLibraryVideos.filter((video) => !video.is_live).map((video) => {
                        const selected = selectedVideoId === video.id;
                        return (
                          <button
                            key={video.id}
                            type="button"
                            onClick={() => {
                              setActiveLibraryVideo(null);
                              setSelectedVideoId(video.id);
                            }}
                            style={{
                              width: '100%',
                              minHeight: 62,
                              padding: '10px 15px',
                              border: 0,
                              borderBottom: '1px solid rgba(114,161,216,.12)',
                              background: selected ? 'rgba(34,94,190,.18)' : 'transparent',
                              color: '#fff',
                              display: 'grid',
                              gridTemplateColumns: '44px 1fr auto',
                              gap: 8,
                              alignItems: 'center',
                              textAlign: 'left',
                              cursor: 'pointer',
                            }}
                          >
                            <span style={{ width: 38, height: 38, borderRadius: '50%', display: 'grid', placeItems: 'center', color: '#629bff', background: 'rgba(47,91,161,.18)', border: '1px solid rgba(89,139,216,.24)' }}>
                              <PortalIcon name="play" size={24} />
                            </span>
                            <span style={{ minWidth: 0, fontSize: 14, lineHeight: 1.3, fontWeight: 800, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {labelForVideo(video)}
                            </span>
                            <span style={{ color: 'rgba(255,255,255,.52)', fontSize: 14 }}>›</span>
                          </button>
                        );
                      })
                    ) : (
                      <div style={{ padding: 13, fontSize: 12, color: 'rgba(255,255,255,.60)' }}>Aún no hay repeticiones publicadas.</div>
                    )}
                    </div>
                  </div>

                  {/* ACCESOS RÁPIDOS */}
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 9, marginBottom: 10 }}>
                    <button
                      type="button"
                      onClick={() => router.push('/mis-clases')}
                      style={{
                        minHeight: 82,
                        padding: '13px 14px',
                        borderRadius: 13,
                        border: '1px solid rgba(114,161,216,.23)',
                        background: 'linear-gradient(180deg,rgba(14,33,61,.82),rgba(7,20,39,.82))',
                        color: '#fff',
                        display: 'grid',
                        gridTemplateColumns: '46px 1fr',
                        gap: 10,
                        alignItems: 'center',
                        textAlign: 'left',
                        cursor: 'pointer',
                      }}
                    >
                      <span style={{ width: 42, height: 42, borderRadius: 11, display: 'grid', placeItems: 'center', color: '#4f91ff', background: 'rgba(36,81,167,.19)' }}><PortalIcon name="classes" size={27} /></span>
                      <span><strong style={{ display: 'block', fontSize: 15 }}>Mis clases</strong><small style={{ display: 'block', color: 'rgba(255,255,255,.64)', fontSize: 11.5, lineHeight: 1.4, marginTop: 3 }}>Ver saldo, estado y próximas clases →</small></span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setIsEditingProfile((prev) => !prev);
                        setProfileError(null);
                        setProfileSuccess(null);
                      }}
                      style={{
                        minHeight: 82,
                        padding: '13px 14px',
                        borderRadius: 13,
                        border: '1px solid rgba(114,161,216,.23)',
                        background: 'linear-gradient(180deg,rgba(14,33,61,.82),rgba(7,20,39,.82))',
                        color: '#fff',
                        display: 'grid',
                        gridTemplateColumns: '46px 1fr',
                        gap: 10,
                        alignItems: 'center',
                        textAlign: 'left',
                        cursor: 'pointer',
                      }}
                    >
                      <span style={{ width: 42, height: 42, borderRadius: 11, display: 'grid', placeItems: 'center', color: '#4f91ff', background: 'rgba(36,81,167,.19)' }}><PortalIcon name="profile" size={27} /></span>
                      <span><strong style={{ display: 'block', fontSize: 15 }}>Mi perfil</strong><small style={{ display: 'block', color: 'rgba(255,255,255,.64)', fontSize: 11.5, lineHeight: 1.4, marginTop: 3 }}>Editar información personal →</small></span>
                    </button>
                  </div>

                  {isChatAdmin ? (
                    <div style={{
                      marginBottom: 10,
                      padding: '12px 13px',
                      borderRadius: 14,
                      border: activeLiveSession ? '1px solid rgba(239,68,68,.38)' : '1px solid rgba(34,197,94,.30)',
                      background: activeLiveSession
                        ? 'linear-gradient(180deg,rgba(75,20,28,.40),rgba(10,23,42,.90))'
                        : 'linear-gradient(180deg,rgba(10,48,43,.38),rgba(8,23,40,.90))',
                      boxShadow: '0 10px 28px rgba(0,0,0,.16)',
                    }}>
                      <div style={{ display: 'grid', gridTemplateColumns: '46px 1fr auto', gap: 11, alignItems: 'center' }}>
                        <span style={{
                          width: 42, height: 42, borderRadius: 12, display: 'grid', placeItems: 'center',
                          color: activeLiveSession ? '#ff6b72' : '#2ee69b',
                          background: activeLiveSession ? 'rgba(239,68,68,.12)' : 'rgba(16,185,129,.12)',
                          border: activeLiveSession ? '1px solid rgba(239,68,68,.28)' : '1px solid rgba(16,185,129,.28)',
                        }}><PortalIcon name="live" size={27} /></span>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 9.5, fontWeight: 950, letterSpacing: '.7px', color: activeLiveSession ? '#ff8b91' : '#72efbd' }}>
                            {activeLiveSession ? '● CLASE EN CURSO' : 'CONTROL DE CLASE LIVE'}
                          </div>
                          <strong style={{ display: 'block', marginTop: 2, fontSize: 15.5, color: '#fff' }}>
                            {activeLiveSession ? `En vivo · ${liveSessionElapsed()}` : 'Lista para iniciar'}
                          </strong>
                          <small style={{ display: 'block', marginTop: 2, fontSize: 10.5, lineHeight: 1.35, color: 'rgba(255,255,255,.62)' }}>
                            {activeLiveSession ? 'Finaliza cuando termine la clase para cerrar asistencia.' : 'Inicia la sesión para habilitar el registro de asistencia.'}
                          </small>
                        </div>
                        <button
                          type="button"
                          disabled={adminLiveWorking}
                          onClick={() => { setAdminLiveNotice(null); setAdminLiveAction(activeLiveSession ? 'end' : 'start'); }}
                          style={{
                            minWidth: 132, minHeight: 44, padding: '9px 13px', borderRadius: 11,
                            border: activeLiveSession ? '1px solid rgba(248,113,113,.55)' : '1px solid rgba(52,211,153,.48)',
                            background: activeLiveSession ? 'linear-gradient(180deg,#b72b35,#8f1f29)' : 'linear-gradient(180deg,#0ebf79,#07945e)',
                            color: '#fff', fontSize: 12.5, fontWeight: 950, cursor: adminLiveWorking ? 'wait' : 'pointer',
                            boxShadow: activeLiveSession ? '0 7px 18px rgba(185,28,28,.22)' : '0 7px 18px rgba(5,150,105,.20)',
                            opacity: adminLiveWorking ? .65 : 1,
                          }}
                        >
                          {adminLiveWorking ? 'Procesando...' : activeLiveSession ? '■ Finalizar clase' : '▶ Iniciar clase'}
                        </button>
                      </div>
                      {adminLiveNotice ? <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid rgba(255,255,255,.08)', fontSize: 10.5, color: adminLiveNotice.includes('correctamente') ? '#75efbd' : '#ff9ca1' }}>{adminLiveNotice}</div> : null}
                    </div>
                  ) : null}

                  {isEditingProfile ? (
                    <div
                      style={{
                        padding: '13px',
                        borderRadius: 14,
                        background: 'rgba(255,255,255,.035)',
                        border: '1px solid rgba(114,161,216,.18)',
                        marginBottom: 10,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 10 }}>
                        <div className="eyebrow" style={{ marginBottom: 0, color: '#6ca7ff' }}>MI PERFIL</div>
                        <button type="button" className="btn btn-secondary" style={{ padding: '5px 8px', fontSize: 10 }} onClick={() => setIsEditingProfile(false)}>Cerrar</button>
                      </div>

                      <form onSubmit={updateProfile}>
                        <label className="label" style={{ marginBottom: 8, fontSize: 11 }}>
                          Nombre completo
                          <input className="input" value={profileForm.fullName} onChange={(e) => setProfileForm((prev) => ({ ...prev, fullName: e.target.value }))} autoComplete="name" required />
                        </label>

                        <label className="label" style={{ marginBottom: 8, fontSize: 11 }}>
                          Número telefónico
                          <div style={{ display: 'grid', gridTemplateColumns: '145px 1fr', gap: 7 }}>
                            <select className="input" value={selectedCountryCode} onChange={(e) => setSelectedCountryCode(e.target.value)} aria-label="Código de país">
                              {COUNTRY_OPTIONS.map((option) => <option key={`${option.code}-${option.label}`} value={option.code}>{option.label}</option>)}
                            </select>
                            <input className="input" type="tel" value={phoneLocal} onChange={(e) => setPhoneLocal(e.target.value.replace(/[^\d]/g, ''))} autoComplete="tel-national" inputMode="numeric" placeholder={findCountryByCode(selectedCountryCode).placeholder} />
                          </div>
                        </label>

                        <label className="label" style={{ marginBottom: 8, fontSize: 11 }}>
                          Correo electrónico
                          <input className="input" type="email" value={profileForm.email} onChange={(e) => setProfileForm((prev) => ({ ...prev, email: e.target.value }))} autoComplete="email" required />
                        </label>

                        <div style={{ display: 'flex', gap: 7, marginTop: 10 }}>
                          <button className="btn btn-primary" type="submit" disabled={savingProfile} style={{ width: '100%', fontSize: 11 }}>{savingProfile ? 'Guardando...' : 'Guardar datos'}</button>
                          <button className="btn btn-ghost" type="button" disabled={savingProfile} style={{ width: '100%', fontSize: 11 }} onClick={() => { setIsEditingProfile(false); setProfileError(null); setProfileSuccess(null); }}>Cancelar</button>
                        </div>

                        {profileError && <p className="error" style={{ marginTop: 8, marginBottom: 0, fontSize: 10.5 }}>{profileError}</p>}
                        {profileSuccess && <p className="success" style={{ marginTop: 8, marginBottom: 0, fontSize: 10.5 }}>{profileSuccess}</p>}
                      </form>
                    </div>
                  ) : null}

                  {lastClassWarning ? (
                    <div style={{ padding: '10px 12px', borderRadius: 13, background: 'rgba(245,158,11,.12)', border: '1px solid rgba(245,158,11,.32)', marginBottom: 10, fontSize: 11, lineHeight: 1.4 }}>
                      <strong style={{ color: '#fbbf24' }}>Última clase disponible.</strong> Para seguir accediendo al portal deberás renovar tu suscripción.
                    </div>
                  ) : null}

                  {/* SOPORTE / ADMIN */}
                  <div
                    style={{
                      marginTop: 'auto',
                      display: 'grid',
                      gridTemplateColumns: '1fr',
                      gap: 8,
                      padding: '9px 11px 10px',
                      borderRadius: 13,
                      background: 'linear-gradient(180deg,rgba(10,27,50,.72),rgba(6,18,35,.72))',
                      border: '1px solid rgba(114,161,216,.16)',
                      fontSize: 10.5,
                      color: 'rgba(255,255,255,.76)',
                    }}
                  >
                    <div style={{ display:'grid', gridTemplateColumns:isChatAdmin?'1fr 1fr':'1fr', gap:8, minWidth:0 }}>
                      <button type="button" className="btn btn-secondary" style={{ width:'100%', minWidth:0, minHeight:44, padding:'10px 10px', fontSize:12.5, fontWeight:950, letterSpacing:'.05px', whiteSpace:'nowrap', border:'1px solid rgba(77,145,255,.48)', background:'linear-gradient(180deg,rgba(31,94,188,.30),rgba(17,52,108,.26))', boxShadow:'0 8px 20px rgba(0,0,0,.14)' }} onClick={() => { setShowTradeJournal(true); setTradeJournalView('resumen'); setShowTradeForm(false); loadTradeJournal(); }}>
                        Bitácora de Trades
                      </button>
                      {isChatAdmin ? <button type="button" className="btn btn-secondary" style={{ width:'100%', minWidth:0, minHeight:44, padding:'10px 10px', fontSize:12.5, fontWeight:950, letterSpacing:'.05px', whiteSpace:'nowrap', border:'1px solid rgba(77,145,255,.48)', background:'linear-gradient(180deg,rgba(31,94,188,.30),rgba(17,52,108,.26))', boxShadow:'0 8px 20px rgba(0,0,0,.14)' }} onClick={() => router.push('/gestion-operativa')}>
                        Gestión Operativa
                      </button> : null}
                    </div>
                    <div style={{ display:'flex', alignItems:'center', justifyContent:'center', gap:9, minWidth:0, flexWrap:'wrap', padding:'3px 2px 0', color:'rgba(255,255,255,.84)' }}>
                      <span style={{ color:'#4f91ff', display:'grid', placeItems:'center', flex:'0 0 auto' }}><PortalIcon name="support" size={20} /></span>
                      <strong style={{ color:'#fff', fontSize:12.5, flex:'0 0 auto' }}>Soporte</strong>
                      <span style={{fontSize:11.5,fontWeight:700,opacity:.9}}>Lead@leadacademy.com.ve</span>
                      <span style={{fontSize:11.5,fontWeight:700,opacity:.9}}>+1 786 620 4377</span>
                    </div>
                  </div>
                </>
              ) : activeTab === 'chatLive' ? (
                <div
                  style={{
                    flex: 1,
                    minHeight: 0,
                    borderRadius: 18,
                    border: '1px solid rgba(255,255,255,0.08)',
                    background: 'linear-gradient(180deg, rgba(255,255,255,0.035) 0%, rgba(255,255,255,0.018) 100%)',
                    boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.02)',
                    display: 'flex',
                    flexDirection: 'column',
                    overflow: 'hidden',
                  }}
                >
                  <div style={{ padding: '16px 16px 12px', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                    <div style={{ display: 'grid', gap: 12 }}>
                      <div style={{ minWidth: 0 }}>
                        <h2 style={{ margin: 0, fontSize: 22 }}>Chat Live</h2>
                        <p className="helper" style={{ margin: '8px 0 0', fontSize: 12, lineHeight: 1.45 }}>
                          Escribe aquí durante la clase. Los mensajes aparecerán en tiempo real y el instructor podrá verlos y/o compartirlos.
                        </p>
                        <p className="helper" style={{ margin: '6px 0 0', fontSize: 11, lineHeight: 1.45 }}>
                          Estado del chat: <strong>{chatRealtimeStatus}</strong>{chatSoundEnabled ? ' · sonido activo' : ' · sonido apagado'}
                        </p>
                      </div>

                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: isChatAdmin ? '1fr 1fr' : '1fr',
                          gap: 10,
                          alignItems: 'stretch',
                          width: '100%',
                        }}
                      >
                        <button
                          type="button"
                          onClick={toggleChatSound}
                          className="btn btn-ghost"
                          style={{
                            width: '100%',
                            padding: '8px 10px',
                            fontSize: 12,
                            whiteSpace: 'nowrap',
                            border: chatSoundEnabled ? '1px solid rgba(34,197,94,0.46)' : '1px solid rgba(245,158,11,0.34)',
                            color: 'rgba(255,255,255,0.92)',
                            background: chatSoundEnabled ? 'rgba(34,197,94,0.12)' : 'rgba(245,158,11,0.10)',
                          }}
                        >
                          {chatSoundEnabled ? '🔇 Desactivar sonido' : '🔔 Activar sonido'}
                        </button>

                        {isChatAdmin ? (
                          <button
                            type="button"
                            onClick={clearAllChatMessages}
                            disabled={clearingChat || deletingMessageId !== null || !chatMessages.length}
                            className="btn btn-ghost"
                            style={{
                              width: '100%',
                              padding: '8px 10px',
                              fontSize: 12,
                              whiteSpace: 'nowrap',
                              border: '1px solid rgba(239,68,68,0.42)',
                              color: 'rgba(255,255,255,0.92)',
                              background: clearingChat ? 'rgba(239,68,68,0.16)' : 'rgba(239,68,68,0.08)',
                              opacity: clearingChat || deletingMessageId !== null || !chatMessages.length ? 0.72 : 1,
                            }}
                          >
                            {clearingChat ? 'Borrando chat...' : '🗑️ Borrar todo'}
                          </button>
                        ) : null}
                      </div>
                    </div>

                  </div>

                  <div
                    ref={chatScrollRef}
                    style={{
                      flex: 1,
                      minHeight: 0,
                      overflowY: 'auto',
                      padding: '14px 12px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                    }}
                  >
                    {chatLoading ? (
                      <div className="support-item">Cargando chat...</div>
                    ) : chatMessages.length ? (
                      chatMessages.map((message) => {
                        const isOwnMessage =
                          !!userEmail &&
                          !!message.user_email &&
                          message.user_email.toLowerCase() === userEmail.toLowerCase();

                        return (
                          <div
                            key={message.id}
                            style={{
                              alignSelf: isOwnMessage ? 'flex-end' : 'flex-start',
                              maxWidth: '92%',
                              padding: '12px 14px',
                              borderRadius: 16,
                              background: isOwnMessage
                                ? 'linear-gradient(180deg, rgba(245,158,11,0.22) 0%, rgba(180,83,9,0.18) 100%)'
                                : 'rgba(255,255,255,0.06)',
                              border: isOwnMessage
                                ? '1px solid rgba(245,158,11,0.42)'
                                : '1px solid rgba(255,255,255,0.07)',
                              boxShadow: '0 10px 24px rgba(0,0,0,0.14)',
                            }}
                          >
                            <div
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                gap: 10,
                                marginBottom: 6,
                                alignItems: 'flex-start',
                              }}
                            >
                              <div
                                style={{
                                  fontSize: 12,
                                  fontWeight: 700,
                                  letterSpacing: 0.3,
                                  color: 'rgba(255,255,255,0.92)',
                                }}
                              >
                                {message.user_name || 'Estudiante'}
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                                <div style={{ fontSize: 11, opacity: 0.58, whiteSpace: 'nowrap' }}>
                                  {formatChatMessageTime(message.created_at)}
                                </div>
                                {isChatAdmin || isOwnMessage ? (
                                  <button
                                    type="button"
                                    onClick={() => deleteChatMessage(message.id, message.user_email)}
                                    disabled={clearingChat || deletingMessageId === message.id}
                                    title={isChatAdmin && !isOwnMessage ? 'Eliminar mensaje de este estudiante' : 'Eliminar mi mensaje'}
                                    aria-label={isChatAdmin && !isOwnMessage ? 'Eliminar mensaje de este estudiante' : 'Eliminar mi mensaje'}
                                    style={{
                                      minWidth: 30,
                                      height: 30,
                                      padding: 0,
                                      display: 'grid',
                                      placeItems: 'center',
                                      borderRadius: 10,
                                      border: '1px solid rgba(255,255,255,0.08)',
                                      background: deletingMessageId === message.id ? 'rgba(239,68,68,0.18)' : 'rgba(255,255,255,0.04)',
                                      color: 'white',
                                      cursor: 'pointer',
                                      fontSize: 14,
                                      lineHeight: 1,
                                    }}
                                  >
                                    {deletingMessageId === message.id ? '…' : '🗑️'}
                                  </button>
                                ) : null}
                              </div>
                            </div>

                            {message.body ? (
                              <div style={{ fontSize: 14, lineHeight: 1.5, color: 'rgba(255,255,255,0.96)', whiteSpace: 'pre-wrap' }}>
                                {message.body}
                              </div>
                            ) : null}

                            {message.image_url ? (
                              <img
                                src={message.image_url}
                                alt="Imagen adjunta del chat"
                                onClick={() => setChatZoomImageUrl(message.image_url)}
                                style={{
                                  marginTop: message.body ? 10 : 0,
                                  width: '100%',
                                  maxWidth: 260,
                                  maxHeight: 320,
                                  objectFit: 'cover',
                                  display: 'block',
                                  borderRadius: 14,
                                  border: '1px solid rgba(255,255,255,0.08)',
                                  background: 'rgba(255,255,255,0.04)',
                                  cursor: 'zoom-in',
                                }}
                              />
                            ) : null}
                          </div>
                        );
                      })
                    ) : (
                      <div className="support-item">Aún no hay mensajes en el chat.</div>
                    )}
                  </div>

                  <form
                    onSubmit={sendChatMessage}
                    onDragOver={handleChatDragOver}
                    onDragLeave={handleChatDragLeave}
                    onDrop={handleChatDrop}
                    style={{
                      padding: 12,
                      borderTop: '1px solid rgba(255,255,255,0.06)',
                      display: 'grid',
                      gap: 10,
                      background: isDragOverChat ? 'rgba(59,130,246,0.08)' : 'transparent',
                      outline: isDragOverChat ? '1px dashed rgba(96,165,250,0.5)' : 'none',
                      outlineOffset: -1,
                    }}
                  >

                    <input
                      ref={chatFileInputRef}
                      type="file"
                      accept="image/*"
                      onChange={handleChatFileSelection}
                      style={{ display: 'none' }}
                    />

                    {chatImagePreviewUrl ? (
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'flex-start',
                          justifyContent: 'space-between',
                          gap: 12,
                          padding: 10,
                          borderRadius: 16,
                          border: '1px solid rgba(255,255,255,0.10)',
                          background: 'rgba(255,255,255,0.04)',
                        }}
                      >
                        <div style={{ display: 'flex', gap: 12, minWidth: 0 }}>
                          <img
                            src={chatImagePreviewUrl}
                            alt="Vista previa"
                            style={{
                              width: 72,
                              height: 72,
                              objectFit: 'cover',
                              borderRadius: 12,
                              border: '1px solid rgba(255,255,255,0.08)',
                              flexShrink: 0,
                            }}
                          />
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 4 }}>Imagen lista para enviar</div>
                            <div style={{ fontSize: 11, opacity: 0.72, lineHeight: 1.45 }}>
                              Puedes escribir un comentario y enviarlo junto con esta imagen.
                            </div>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={clearSelectedChatImage}
                          style={{
                            minWidth: 34,
                            height: 34,
                            borderRadius: 10,
                            border: '1px solid rgba(255,255,255,0.10)',
                            background: 'rgba(255,255,255,0.04)',
                            color: 'white',
                            cursor: 'pointer',
                            fontSize: 16,
                            lineHeight: 1,
                            flexShrink: 0,
                          }}
                          aria-label="Quitar imagen adjunta"
                          title="Quitar imagen"
                        >
                          ✕
                        </button>
                      </div>
                    ) : null}

                    {showEmojiPanel ? (
                      <div
                        ref={emojiPanelRef}
                        style={{
                          width: '100%',
                          maxHeight: 280,
                          overflowY: 'auto',
                          borderRadius: 18,
                          border: '1px solid rgba(255,255,255,0.12)',
                          background: 'linear-gradient(180deg, rgba(10,18,36,0.98) 0%, rgba(5,12,28,0.98) 100%)',
                          boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.03)',
                          padding: 12,
                          marginBottom: 8,
                        }}
                      >
                        <div style={{ fontSize: 12, fontWeight: 700, opacity: 0.9, marginBottom: 10 }}>
                          Elige emojis para tu mensaje
                        </div>
                        {EMOJI_CATEGORIES.map((category) => (
                          <div key={category.label} style={{ marginBottom: 12 }}>
                            <div style={{ fontSize: 11, letterSpacing: 0.5, textTransform: 'uppercase', opacity: 0.58, marginBottom: 8 }}>
                              {category.label}
                            </div>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(8, minmax(0, 1fr))', gap: 6 }}>
                              {category.emojis.map((emoji) => (
                                <button
                                  key={`${category.label}-${emoji}`}
                                  type="button"
                                  onClick={() => appendEmoji(emoji)}
                                  style={{
                                    height: 36,
                                    borderRadius: 10,
                                    border: '1px solid rgba(255,255,255,0.08)',
                                    background: 'rgba(255,255,255,0.04)',
                                    color: 'white',
                                    fontSize: 20,
                                    lineHeight: 1,
                                    cursor: 'pointer',
                                  }}
                                  aria-label={`Agregar ${emoji}`}
                                >
                                  {emoji}
                                </button>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : null}

                    <textarea
                      value={chatInput}
                      onChange={(e) => setChatInput(e.target.value)}
                      onPaste={handleChatPaste}
                      placeholder="Escribe tu mensaje aquí..."
                      rows={3}
                      style={{
                        width: '100%',
                        resize: 'none',
                        borderRadius: 14,
                        border: '1px solid rgba(255,255,255,0.10)',
                        background: 'rgba(2,6,23,0.42)',
                        color: 'white',
                        padding: '12px 14px',
                        outline: 'none',
                        font: 'inherit',
                        lineHeight: 1.45,
                      }}
                      maxLength={500}
                    />


                    <div style={{ fontSize: 11, opacity: 0.62, lineHeight: 1.4 }}>
                      Puedes pegar una captura con <strong>Ctrl+V</strong> o <strong>Cmd+V</strong>, o arrastrar una imagen aquí.
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          onClick={() => setShowEmojiPanel((prev) => !prev)}
                          style={{
                            minWidth: 48,
                            height: 40,
                            borderRadius: 12,
                            border: '1px solid rgba(255,255,255,0.10)',
                            background: showEmojiPanel ? 'rgba(245,158,11,0.18)' : 'rgba(255,255,255,0.04)',
                            color: 'white',
                            fontSize: 20,
                            cursor: 'pointer',
                          }}
                          aria-label="Abrir panel de emojis"
                          title="Emojis"
                        >
                          😊
                        </button>
                        <button
                          type="button"
                          onClick={() => chatFileInputRef.current?.click()}
                          style={{
                            minWidth: 48,
                            height: 40,
                            borderRadius: 12,
                            border: '1px solid rgba(255,255,255,0.10)',
                            background: chatImageFile ? 'rgba(34,197,94,0.18)' : 'rgba(255,255,255,0.04)',
                            color: 'white',
                            fontSize: 18,
                            cursor: 'pointer',
                          }}
                          aria-label="Adjuntar imagen"
                          title="Adjuntar imagen"
                        >
                          📎
                        </button>
                        <div style={{ fontSize: 11, opacity: 0.58 }}>
                          {chatInput.trim().length}/500{chatImageFile ? ' • imagen lista' : ''}
                        </div>
                      </div>
                      <button
                        type="submit"
                        className="btn btn-primary"
                        disabled={(!chatInput.trim() && !chatImageFile) || sendingChat}
                        style={{ minWidth: 140 }}
                      >
                        {sendingChat ? 'Enviando...' : 'Enviar mensaje'}
                      </button>
                    </div>

                    {chatError ? <p className="error" style={{ margin: 0 }}>{chatError}</p> : null}
                  </form>
                </div>
              ) : (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 14 }}>
                    <div>
                      <div style={{ fontSize: 10, fontWeight: 800, letterSpacing: 1.15, color: '#60a5fa', textTransform: 'uppercase', marginBottom: 4 }}>Recursos</div>
                      <h2 style={{ margin: 0, fontSize: 24, lineHeight: 1.05 }}>Biblioteca</h2>
                    </div>
                    <div style={{ width: 42, height: 42, borderRadius: 13, display: 'grid', placeItems: 'center', color: '#60a5fa', background: 'rgba(37,99,235,.13)', border: '1px solid rgba(59,130,246,.28)' }}>
                      <PortalIcon name="book" size={23} />
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10, flex: 1, alignContent: 'start' }}>
                    {LIBRARY_ITEMS.map((item) => {
                      const selected = selectedLibraryItemId === item.id;
                      const isExternal = item.kind === 'download' && item.url.startsWith('http');
                      const kindLabel = item.kind === 'video' ? 'VIDEO' : isExternal ? 'LINK' : item.kind === 'download' ? 'DESCARGA' : 'IMAGEN';
                      const actionIcon: PortalIconName = item.kind === 'video' ? 'play' : isExternal ? 'external' : item.kind === 'download' ? 'download' : 'arrow';
                      const itemIcon: PortalIconName = item.kind === 'video' ? 'play' : isExternal ? 'external' : item.kind === 'download' ? 'download' : 'image';
                      return (
                        <button
                          key={item.id}
                          onClick={() => openLibraryItem(item)}
                          title={item.description || item.title}
                          style={{
                            minHeight: 112,
                            textAlign: 'left',
                            padding: '14px 14px 13px',
                            borderRadius: 15,
                            border: selected ? '1px solid rgba(59,130,246,.88)' : '1px solid rgba(112,154,207,.20)',
                            background: selected
                              ? 'linear-gradient(145deg, rgba(37,99,235,.25) 0%, rgba(10,26,49,.96) 72%)'
                              : 'linear-gradient(180deg, rgba(17,35,61,.78) 0%, rgba(10,24,44,.86) 100%)',
                            boxShadow: selected ? '0 0 0 1px rgba(59,130,246,.10), inset 0 1px 0 rgba(255,255,255,.04)' : 'inset 0 1px 0 rgba(255,255,255,.025)',
                            color: 'white',
                            cursor: 'pointer',
                            display: 'flex',
                            flexDirection: 'column',
                            justifyContent: 'space-between',
                            gap: 10,
                            overflow: 'hidden',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                            <div style={{ width: 42, height: 42, borderRadius: 13, display: 'grid', placeItems: 'center', flex: '0 0 auto', color: selected ? '#bfdbfe' : '#60a5fa', background: selected ? 'rgba(37,99,235,.30)' : 'rgba(37,99,235,.14)', border: selected ? '1px solid rgba(96,165,250,.55)' : '1px solid rgba(59,130,246,.34)', boxShadow: selected ? '0 0 18px rgba(37,99,235,.22), inset 0 1px 0 rgba(255,255,255,.08)' : 'inset 0 1px 0 rgba(255,255,255,.05)' }}>
                              <PortalIcon name={itemIcon} size={25} />
                            </div>
                            <div style={{ fontSize: 10, fontWeight: 800, letterSpacing: .8, color: selected ? '#93c5fd' : 'rgba(203,220,241,.58)' }}>{kindLabel}</div>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 8 }}>
                            <div style={{ fontWeight: 800, fontSize: 14, lineHeight: 1.18, minWidth: 0 }}>{item.title}</div>
                            <div style={{ width: 30, height: 30, borderRadius: 9, display: 'grid', placeItems: 'center', color: selected ? '#bfdbfe' : 'rgba(203,220,241,.78)', background: selected ? 'rgba(37,99,235,.20)' : 'rgba(255,255,255,.035)', border: '1px solid rgba(112,154,207,.14)', flex: '0 0 auto' }}><PortalIcon name={actionIcon} size={19} /></div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
</>
          ) : (
            <>
              <div className="eyebrow">Soporte</div>
              <h2 style={{ marginTop: 12 }}>Clases en Vivo</h2>
              <div className="support-list">
                <div className="support-item"><strong>Acceso:</strong><br />Tener una suscripcion activa o inscribirte en el curso te dara acceso al portal.</div>
                <div className="support-item"><strong>Email de soporte:</strong><br />Lead@leadacademy.com.ve</div>
                <div className="support-item"><strong>WhatsApp:</strong><br />+1 786 620 4377</div>
              
              </div>

              <div style={{ marginTop: 18, textAlign: 'center' }}>
                <button
                  className="btn btn-primary"
                  style={{
                    minWidth: 220,
                    fontWeight: 600,
                    letterSpacing: 0.3,
                    boxShadow: '0 0 18px rgba(245,158,11,0.35)',
                    transition: 'all 0.2s ease'
                  }}
                  onClick={() => router.push('/')}
                >
                  Volver al inicio
                </button>
              </div>
            </>
          )}
        </aside>
      </div>

      {chatZoomImageUrl ? (
        <div
          onClick={() => setChatZoomImageUrl(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            background: 'rgba(0,0,0,0.72)',
            display: 'grid',
            placeItems: 'center',
            padding: 24,
            backdropFilter: 'blur(6px)',
          }}
        >
          <img
            src={chatZoomImageUrl}
            alt="Imagen ampliada del chat"
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: '92vw',
              maxHeight: '88vh',
              objectFit: 'contain',
              borderRadius: 18,
              boxShadow: '0 24px 80px rgba(0,0,0,0.55)',
            }}
          />

          <button
            type="button"
            onClick={() => setChatZoomImageUrl(null)}
            aria-label="Cerrar imagen ampliada"
            title="Cerrar"
            style={{
              position: 'fixed',
              top: 22,
              right: 28,
              width: 42,
              height: 42,
              borderRadius: 999,
              border: '1px solid rgba(255,255,255,0.22)',
              background: 'rgba(15,23,42,0.85)',
              color: 'white',
              fontSize: 22,
              cursor: 'pointer',
              lineHeight: 1,
            }}
          >
            ×
          </button>
        </div>
      ) : null}

      {portalConfirm ? (
        <div
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !portalConfirmWorking) setPortalConfirm(null);
          }}
          style={{ position: 'fixed', inset: 0, zIndex: 10030, background: 'rgba(0,0,0,.72)', backdropFilter: 'blur(8px)', display: 'grid', placeItems: 'center', padding: 20 }}
        >
          <div role="dialog" aria-modal="true" style={{ width: 'min(500px,94vw)', borderRadius: 22, border: '1px solid rgba(255,255,255,.14)', background: '#0b172a', boxShadow: '0 30px 90px rgba(0,0,0,.58)', padding: 24 }}>
            <div style={{ fontSize: 10, fontWeight: 950, letterSpacing: '.8px', color: '#ff858c', marginBottom: 8 }}>
              {portalConfirm.type === 'deleteTrade' ? 'ELIMINAR TRADE' : 'LIMPIAR CHAT LIVE'}
            </div>
            <h2 style={{ margin: '0 0 9px', fontSize: 24 }}>
              {portalConfirm.type === 'deleteTrade' ? '¿Eliminar este trade?' : '¿Borrar todos los mensajes?'}
            </h2>
            <p style={{ margin: 0, color: 'rgba(255,255,255,.68)', fontSize: 13.5, lineHeight: 1.55 }}>
              {portalConfirm.type === 'deleteTrade'
                ? 'El registro se eliminará de la bitácora correspondiente. Esta acción no se puede deshacer.'
                : 'Se eliminarán todos los mensajes del chat en vivo. Esta acción no se puede deshacer.'}
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 20 }}>
              <button type="button" disabled={portalConfirmWorking} onClick={() => setPortalConfirm(null)} className="btn btn-secondary" style={{ minHeight: 46, fontWeight: 900 }}>
                Cancelar
              </button>
              <button
                type="button"
                disabled={portalConfirmWorking}
                onClick={() => portalConfirm.type === 'deleteTrade'
                  ? confirmDeleteTradeJournalEntry(portalConfirm.tradeId)
                  : confirmClearAllChatMessages()}
                style={{ minHeight: 46, borderRadius: 11, border: '1px solid rgba(248,113,113,.5)', background: 'linear-gradient(180deg,#b72b35,#8f1f29)', color: '#fff', fontWeight: 950, cursor: portalConfirmWorking ? 'wait' : 'pointer', opacity: portalConfirmWorking ? .65 : 1 }}
              >
                {portalConfirmWorking ? 'Procesando...' : portalConfirm.type === 'deleteTrade' ? 'Sí, eliminar trade' : 'Sí, borrar mensajes'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {showAttendanceModal ? (
        <div
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !liveAttendanceLoading) setShowAttendanceModal(false);
          }}
          style={{
            position: 'fixed', inset: 0, zIndex: 10000,
            background: 'rgba(0,0,0,.72)', backdropFilter: 'blur(8px)',
            display: 'grid', placeItems: 'center', padding: 20,
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="attendance-title"
            style={{
              width: 'min(560px, 94vw)', borderRadius: 24,
              border: '1px solid rgba(255,255,255,.14)',
              background: '#111827', boxShadow: '0 30px 90px rgba(0,0,0,.55)', padding: 28,
            }}
          >
            <div className="eyebrow" style={{ marginBottom: 10 }}>Clase en vivo</div>
            <h2 id="attendance-title" style={{ margin: '0 0 12px', fontSize: 30 }}>Confirmar asistencia</h2>
            <p className="helper" style={{ fontSize: 17, lineHeight: 1.6, margin: '0 0 18px' }}>
              Al confirmar, esta clase quedará registrada como asistida aunque abandones la transmisión posteriormente.
            </p>
            {attendanceError ? (
              <div style={{ marginBottom: 16, padding: 12, borderRadius: 12, background: 'rgba(220,38,38,.14)' }}>
                {attendanceError}
              </div>
            ) : null}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-secondary" disabled={liveAttendanceLoading}
                onClick={() => setShowAttendanceModal(false)}>Cancelar</button>
              <button type="button" className="btn btn-primary" disabled={liveAttendanceLoading}
                onClick={confirmLiveAttendance}>
                {liveAttendanceLoading ? 'Confirmando...' : 'Confirmar asistencia y entrar'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {isChatAdmin && adminLiveAction ? (
        <div
          onMouseDown={(e) => { if (e.target === e.currentTarget && !adminLiveWorking) setAdminLiveAction(null); }}
          style={{ position: 'fixed', inset: 0, zIndex: 10020, background: 'rgba(0,0,0,.72)', backdropFilter: 'blur(8px)', display: 'grid', placeItems: 'center', padding: 20 }}
        >
          <div role="dialog" aria-modal="true" style={{ width: 'min(500px,94vw)', borderRadius: 22, border: '1px solid rgba(255,255,255,.14)', background: '#0b172a', boxShadow: '0 30px 90px rgba(0,0,0,.58)', padding: 24 }}>
            <div style={{ fontSize: 10, fontWeight: 950, letterSpacing: '.8px', color: adminLiveAction === 'start' ? '#5ee7ad' : '#ff858c', marginBottom: 8 }}>{adminLiveAction === 'start' ? 'INICIAR CLASE LIVE' : 'FINALIZAR CLASE LIVE'}</div>
            <h2 style={{ margin: '0 0 9px', fontSize: 24 }}>{adminLiveAction === 'start' ? '¿Iniciar la clase ahora?' : '¿Finalizar la clase actual?'}</h2>
            <p style={{ margin: 0, color: 'rgba(255,255,255,.68)', fontSize: 13.5, lineHeight: 1.55 }}>
              {adminLiveAction === 'start'
                ? 'Se creará una nueva sesión LIVE y quedará habilitado el registro de asistencia de los estudiantes.'
                : 'La sesión quedará cerrada y disponible en Gestión Operativa para asociar la repetición de Vimeo.'}
            </p>
            {adminLiveNotice && !adminLiveNotice.includes('correctamente') ? <div style={{ marginTop: 12, padding: 10, borderRadius: 10, background: 'rgba(220,38,38,.12)', color: '#ffadb1', fontSize: 12 }}>{adminLiveNotice}</div> : null}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 20 }}>
              <button type="button" disabled={adminLiveWorking} onClick={() => setAdminLiveAction(null)} className="btn btn-secondary" style={{ minHeight: 46, fontWeight: 900 }}>Cancelar</button>
              <button type="button" disabled={adminLiveWorking} onClick={runAdminLiveAction} style={{ minHeight: 46, borderRadius: 11, border: adminLiveAction === 'start' ? '1px solid rgba(52,211,153,.5)' : '1px solid rgba(248,113,113,.5)', background: adminLiveAction === 'start' ? 'linear-gradient(180deg,#0ebf79,#07945e)' : 'linear-gradient(180deg,#b72b35,#8f1f29)', color: '#fff', fontWeight: 950, cursor: adminLiveWorking ? 'wait' : 'pointer', opacity: adminLiveWorking ? .65 : 1 }}>
                {adminLiveWorking ? 'Procesando...' : adminLiveAction === 'start' ? '▶ Sí, iniciar clase' : '■ Sí, finalizar clase'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

    </main>
  );
}
