// Voice messages in the room chat — server validation (web + ChatAPI share
// handleSendMessage), notification/webhook/inbox text fallback, client
// recording helpers, upload naming, and the voice bubble render.
// Fake-based like the other suites; no network, no real credentials.
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { messageDisplayText } from '../functions/api/_lib/message-display';
import { sha256Hex } from '../functions/api/_lib/notify-guard';
import { handleSendMessage } from '../functions/api/_lib/room-messages';
import { buildPushPayload } from '../functions/api/_lib/web-push';
import { RoomMessageMedia } from '../src/components/RoomMessageMedia';
import { uploadVoiceRoomMedia } from '../src/lib/media';
import {
  createVoicePlaybackRegistry,
  formatVoiceDuration,
  isVoiceRecordingSupported,
  MAX_VOICE_BYTES,
  MAX_VOICE_DURATION_SEC,
  nextVoiceState,
  pickVoiceMimeType,
  validateVoiceRecording,
  voiceContentType,
  voiceFileExtension,
} from '../src/lib/voice';
import { extractMessageMediaFields, sendRoomMessage } from '../src/services/rooms';
import {
  TEST_ENV,
  guardDepsFor,
  makeFakeKv,
  newFakeDb,
  type FakeDb,
} from './helpers/chatapi-fake';

const NOW = 1780000000000;
const T0 = new Date(NOW - 60000);
const TOK1 = 'chat_tok-uid1';
const AUDIO_URL =
  'https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room1/uuid-voice.webm';

async function seedWorld() {
  const db: FakeDb = newFakeDb();
  db.docs.set('platformConfig/chatapi', {
    readApiEnabled: true,
    webhooksEnabled: true,
    writeApiEnabled: true,
  });
  db.docs.set('rooms/room1', {
    name: 'غرفة الاختبار',
    code: 'CODE1',
    creatorUid: 'uid1',
    createdAt: T0,
  });
  db.docs.set('rooms/room1/members/mem1', {
    name: 'معاذ',
    status: 'approved',
    userId: 'uid1',
    roomCode: 'CODE1',
    isCreator: true,
    createdAt: T0,
    updatedAt: T0,
  });
  db.docs.set('rooms/room1/members/mem2', {
    name: 'فريم',
    status: 'approved',
    userId: 'uid2',
    roomCode: 'CODE1',
    isCreator: false,
    createdAt: T0,
    updatedAt: T0,
  });
  db.docs.set('users/uid1/rooms/room1', {
    roomId: 'room1',
    memberId: 'mem1',
    memberName: 'معاذ',
    roomCode: 'CODE1',
    updatedAt: T0,
  });
  db.docs.set('users/uid1', { username: 'muadh', status: 'active' });
  const hash = await sha256Hex(TOK1);
  db.docs.set(`botTokens/${hash}`, {
    uid: 'uid1',
    tokenId: 'tok-uid1',
    rooms: ['room1'],
    revoked: false,
    lastUsedAt: null,
  });
  const fake = makeFakeKv();
  return { db, ...fake };
}

type World = Awaited<ReturnType<typeof seedWorld>>;

function depsFor(world: World, nowMs: number, delivered?: Array<{ url: string; init: any }>) {
  return {
    ...guardDepsFor(world.db, world.kv, nowMs),
    deliverFetch: (async (url: string, init?: any) => {
      delivered?.push({ url, init });
      return { status: 200 };
    }) as unknown as typeof fetch,
    sleep: async () => {},
  } as any;
}

describe('voice messages — server send validation', () => {
  test('audio with duration is accepted, stored, and returned in media shape', async () => {
    const world = await seedWorld();
    const res = await handleSendMessage(
      TEST_ENV,
      {
        roomId: 'room1',
        mediaType: 'audio',
        mediaUrl: AUDIO_URL,
        mediaDurationSec: 7.5,
      },
      `Bearer ${TOK1}`,
      depsFor(world, NOW)
    );
    expect(res.status).toBe(201);
    const msg = (res.payload as any).message;
    expect(msg.text).toBe('');
    expect(msg.media).toEqual({
      mediaType: 'audio',
      mediaUrl: AUDIO_URL,
      mediaDurationSec: 7.5,
    });
    const stored = world.db.docs.get(`rooms/room1/messages/${msg.id}`);
    expect(stored!.mediaType).toBe('audio');
    expect(stored!.mediaUrl).toBe(AUDIO_URL);
    expect(stored!.mediaDurationSec).toBe(7.5);
    expect(stored!.mediaThumbUrl).toBe(undefined);
  });

  test('audio without duration is accepted (duration optional)', async () => {
    const world = await seedWorld();
    const res = await handleSendMessage(
      TEST_ENV,
      { roomId: 'room1', mediaType: 'audio', mediaUrl: AUDIO_URL },
      `Bearer ${TOK1}`,
      depsFor(world, NOW)
    );
    expect(res.status).toBe(201);
    expect((res.payload as any).message.media).toEqual({
      mediaType: 'audio',
      mediaUrl: AUDIO_URL,
    });
  });

  test('audio with a thumbnail is rejected (thumb stays video-only)', async () => {
    const world = await seedWorld();
    const res = await handleSendMessage(
      TEST_ENV,
      {
        roomId: 'room1',
        mediaType: 'audio',
        mediaUrl: AUDIO_URL,
        mediaThumbUrl: 'https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room1/uuid-thumb.jpg',
      },
      `Bearer ${TOK1}`,
      depsFor(world, NOW)
    );
    expect(res.status).toBe(400);
  });

  test('invalid durations are rejected: 0, negative, over 120, non-number', async () => {
    const world = await seedWorld();
    let now = NOW;
    for (const bad of [0, -3, 120.1, 121, '7', null]) {
      now += 3000;
      const res = await handleSendMessage(
        TEST_ENV,
        {
          roomId: 'room1',
          mediaType: 'audio',
          mediaUrl: AUDIO_URL,
          mediaDurationSec: bad,
        },
        `Bearer ${TOK1}`,
        depsFor(world, now)
      );
      expect(res.status).toBe(400);
    }
    // Boundary: exactly 120 is allowed.
    now += 3000;
    const ok = await handleSendMessage(
      TEST_ENV,
      {
        roomId: 'room1',
        mediaType: 'audio',
        mediaUrl: AUDIO_URL,
        mediaDurationSec: 120,
      },
      `Bearer ${TOK1}`,
      depsFor(world, now)
    );
    expect(ok.status).toBe(201);
  });

  test('duration on image/video/text-only is rejected', async () => {
    const world = await seedWorld();
    let now = NOW;
    for (const body of [
      {
        roomId: 'room1',
        mediaType: 'image',
        mediaUrl: 'https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room1/uuid-pic.jpg',
        mediaDurationSec: 5,
      },
      { roomId: 'room1', text: 'مرحباً', mediaDurationSec: 5 },
    ]) {
      now += 3000;
      const res = await handleSendMessage(
        TEST_ENV,
        body,
        `Bearer ${TOK1}`,
        depsFor(world, now)
      );
      expect(res.status).toBe(400);
    }
  });

  test('unknown mediaType and non-https audio URL are still rejected', async () => {
    const world = await seedWorld();
    const badType = await handleSendMessage(
      TEST_ENV,
      { roomId: 'room1', mediaType: 'file', mediaUrl: AUDIO_URL },
      `Bearer ${TOK1}`,
      depsFor(world, NOW)
    );
    expect(badType.status).toBe(400);
    const badUrl = await handleSendMessage(
      TEST_ENV,
      {
        roomId: 'room1',
        mediaType: 'audio',
        mediaUrl: 'http://insecure.example.com/voice.webm',
      },
      `Bearer ${TOK1}`,
      depsFor(world, NOW + 3000)
    );
    expect(badUrl.status).toBe(400);
  });
});

describe('voice messages — notification / webhook / inbox text fallback', () => {
  test('messageDisplayText: text wins, audio falls back, image/video unchanged', () => {
    expect(messageDisplayText({ text: 'مرحباً', mediaType: 'audio' })).toBe('مرحباً');
    expect(messageDisplayText({ text: '', mediaType: 'audio' })).toBe('رسالة صوتية');
    expect(messageDisplayText({ text: '  ', mediaType: 'audio' })).toBe('رسالة صوتية');
    expect(messageDisplayText({ mediaType: 'audio' })).toBe('رسالة صوتية');
    expect(messageDisplayText({ text: '', mediaType: 'image' })).toBe('');
    expect(messageDisplayText({ text: '', mediaType: 'video' })).toBe('');
    expect(messageDisplayText({ text: 'نص' })).toBe('نص');
    expect(messageDisplayText({})).toBe('');
  });

  test('push payload body text is «رسالة صوتية» for a voice-only message', () => {
    const payload = buildPushPayload(
      'room1',
      'msg1',
      'معاذ',
      'غرفة الاختبار',
      messageDisplayText({ text: '', mediaType: 'audio' })
    );
    const decoded = JSON.parse(new TextDecoder().decode(payload));
    expect(decoded.text).toBe('رسالة صوتية');
  });

  test('webhook payload carries fallback text + media (inbox stores it verbatim)', async () => {
    const world = await seedWorld();
    world.db.docs.set('users/uid1/webhooks/wh1', {
      url: 'https://apps-showcase.pages.dev/api/inbox/inbox_AAAAAAAAAAAAAAAA',
      rooms: ['room1'],
      enabled: true,
      status: 'active',
      consecutiveFailures: 0,
    });
    world.db.docs.set('webhookSecrets/wh1', { secret: 's-wh1' });
    const delivered: Array<{ url: string; init: any }> = [];
    const res = await handleSendMessage(
      TEST_ENV,
      {
        roomId: 'room1',
        mediaType: 'audio',
        mediaUrl: AUDIO_URL,
        mediaDurationSec: 12,
      },
      `Bearer ${TOK1}`,
      depsFor(world, NOW, delivered)
    );
    expect(res.status).toBe(201);
    expect(delivered.length).toBe(1);
    const payload = JSON.parse(delivered[0].init.body as string);
    expect(payload.message.text).toBe('رسالة صوتية');
    expect(payload.message.media).toEqual({
      mediaType: 'audio',
      mediaUrl: AUDIO_URL,
      mediaDurationSec: 12,
    });
    // Stored message text itself stays empty.
    const msg = (res.payload as any).message;
    expect(msg.text).toBe('');
  });
});

describe('voice messages — client helpers', () => {
  test('mime preference: opus webm, then webm, then mp4, else undefined', () => {
    expect(pickVoiceMimeType(() => true)).toBe('audio/webm;codecs=opus');
    expect(pickVoiceMimeType((m) => m === 'audio/webm' || m === 'audio/mp4')).toBe(
      'audio/webm'
    );
    expect(pickVoiceMimeType((m) => m === 'audio/mp4')).toBe('audio/mp4');
    expect(pickVoiceMimeType(() => false)).toBe(undefined);
  });

  test('extension/content-type mapping never yields m4a (Supabase policy)', () => {
    expect(voiceFileExtension('audio/webm;codecs=opus')).toBe('webm');
    expect(voiceFileExtension('audio/webm')).toBe('webm');
    expect(voiceFileExtension('audio/mp4')).toBe('mp4');
    expect(voiceFileExtension('audio/mp4;codecs=mp4a.40.2')).toBe('mp4');
    expect(voiceFileExtension(undefined)).toBe('webm');
    expect(voiceContentType('audio/webm;codecs=opus')).toBe('audio/webm');
    expect(voiceContentType('audio/mp4')).toBe('audio/mp4');
    expect(voiceContentType(undefined)).toBe('audio/webm');
  });

  test('duration format m:ss', () => {
    expect(formatVoiceDuration(0)).toBe('0:00');
    expect(formatVoiceDuration(7)).toBe('0:07');
    expect(formatVoiceDuration(7.9)).toBe('0:07');
    expect(formatVoiceDuration(65)).toBe('1:05');
    expect(formatVoiceDuration(120)).toBe('2:00');
    expect(formatVoiceDuration(-5)).toBe('0:00');
    expect(formatVoiceDuration(Number.NaN)).toBe('0:00');
    expect(formatVoiceDuration(Number.POSITIVE_INFINITY)).toBe('0:00');
  });

  test('recording validation: size and duration caps', () => {
    expect(validateVoiceRecording({ size: 1000, durationSec: 5 })).toBe(null);
    expect(
      validateVoiceRecording({ size: MAX_VOICE_BYTES + 1, durationSec: 5 })
    ).toContain('كبيرة');
    expect(
      validateVoiceRecording({ size: 1000, durationSec: MAX_VOICE_DURATION_SEC + 1 })
    ).toContain('دقيقتين');
    expect(validateVoiceRecording({ size: 0, durationSec: 5 })).not.toBe(null);
    expect(validateVoiceRecording({ size: 1000, durationSec: 0 })).not.toBe(null);
  });

  test('recorder state machine: legal path and illegal events stay put', () => {
    expect(nextVoiceState('idle', 'start')).toBe('recording');
    expect(nextVoiceState('recording', 'stop')).toBe('preview');
    expect(nextVoiceState('recording', 'cancel')).toBe('idle');
    expect(nextVoiceState('preview', 'send')).toBe('sending');
    expect(nextVoiceState('preview', 'cancel')).toBe('idle');
    expect(nextVoiceState('sending', 'sent')).toBe('idle');
    expect(nextVoiceState('sending', 'fail')).toBe('failed');
    expect(nextVoiceState('failed', 'retry')).toBe('sending');
    expect(nextVoiceState('failed', 'cancel')).toBe('idle');
    // Illegal transitions never move the machine.
    expect(nextVoiceState('idle', 'stop')).toBe('idle');
    expect(nextVoiceState('idle', 'send')).toBe('idle');
    expect(nextVoiceState('recording', 'send')).toBe('recording');
    expect(nextVoiceState('sending', 'cancel')).toBe('sending');
    expect(nextVoiceState('preview', 'start')).toBe('preview');
  });

  test('support detection requires MediaRecorder + getUserMedia', () => {
    expect(
      isVoiceRecordingSupported({
        MediaRecorder: function () {},
        getUserMedia: async () => null,
      })
    ).toBe(true);
    expect(isVoiceRecordingSupported({ getUserMedia: async () => null })).toBe(false);
    expect(isVoiceRecordingSupported({ MediaRecorder: function () {} })).toBe(false);
    expect(isVoiceRecordingSupported({})).toBe(false);
  });

  test('playback registry pauses every other voice when one starts', () => {
    const registry = createVoicePlaybackRegistry();
    const paused: string[] = [];
    const a = { pause: () => paused.push('a') };
    const b = { pause: () => paused.push('b') };
    registry.register(a);
    registry.register(b);
    registry.playStarted(a);
    expect(paused).toEqual(['b']);
    registry.playStarted(b);
    expect(paused).toEqual(['b', 'a']);
    registry.unregister(b);
    registry.playStarted(a);
    expect(paused).toEqual(['b', 'a']);
  });
});

describe('voice messages — client upload + send + read mapping', () => {
  const memberContext = {
    roomId: 'room1',
    uid: 'uid1',
    isSuspended: false,
    member: { id: 'mem1', status: 'approved', userId: 'uid1' },
  };

  test('upload names the object voice.webm / voice.mp4 with audio content type', async () => {
    const calls: Array<{ path: string; contentType: string; bucket: string }> = [];
    const uploader = async ({ bucket, path, contentType }: any) => {
      calls.push({ bucket, path, contentType });
      return `https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/${bucket}/${path}`;
    };
    const webm = await uploadVoiceRoomMedia(
      {
        blob: new Blob([new Uint8Array(2048)], { type: 'audio/webm;codecs=opus' }),
        mimeType: 'audio/webm;codecs=opus',
        durationSec: 9,
        memberContext,
      },
      { uploadObject: uploader, uuidGenerator: () => 'uuid-1' }
    );
    expect(calls[0].path).toBe('room1/uuid-1-voice.webm');
    expect(calls[0].contentType).toBe('audio/webm');
    expect(webm).toEqual({
      mediaType: 'audio',
      mediaUrl:
        'https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room1/uuid-1-voice.webm',
      mediaDurationSec: 9,
    });

    const mp4 = await uploadVoiceRoomMedia(
      {
        blob: new Blob([new Uint8Array(2048)], { type: 'audio/mp4' }),
        mimeType: 'audio/mp4',
        durationSec: 9,
        memberContext,
      },
      { uploadObject: uploader, uuidGenerator: () => 'uuid-2' }
    );
    expect(calls[1].path).toBe('room1/uuid-2-voice.mp4');
    expect(calls[1].contentType).toBe('audio/mp4');
    expect(mp4.mediaUrl).toContain('voice.mp4');
  });

  test('upload enforces the 5MB / 2-minute caps before uploading', async () => {
    let attempted = false;
    const uploader = async () => {
      attempted = true;
      return 'https://example.com/x.webm';
    };
    await expect(
      uploadVoiceRoomMedia(
        {
          blob: new Blob([new Uint8Array(MAX_VOICE_BYTES + 1)]),
          mimeType: 'audio/webm',
          durationSec: 10,
          memberContext,
        },
        { uploadObject: uploader }
      )
    ).rejects.toThrow('كبيرة');
    await expect(
      uploadVoiceRoomMedia(
        {
          blob: new Blob([new Uint8Array(100)]),
          mimeType: 'audio/webm',
          durationSec: 121,
          memberContext,
        },
        { uploadObject: uploader }
      )
    ).rejects.toThrow('دقيقتين');
    expect(attempted).toBe(false);
  });

  test('sendRoomMessage carries audio + duration; rejects bad duration client-side', async () => {
    const written: Record<string, unknown>[] = [];
    await sendRoomMessage(
      'room1',
      'CODE1',
      {
        senderName: 'معاذ',
        memberId: 'mem1',
        mediaType: 'audio',
        mediaUrl: AUDIO_URL,
        mediaDurationSec: 7.5,
      },
      {
        getSenderUid: () => 'uid1',
        writeMessageDoc: async (_roomId, payload) => {
          written.push(payload);
          return 'msg_voice_1';
        },
      }
    );
    expect(written[0].mediaType).toBe('audio');
    expect(written[0].mediaDurationSec).toBe(7.5);

    await expect(
      sendRoomMessage(
        'room1',
        'CODE1',
        {
          senderName: 'معاذ',
          memberId: 'mem1',
          mediaType: 'audio',
          mediaUrl: AUDIO_URL,
          mediaDurationSec: 121,
        },
        {
          getSenderUid: () => 'uid1',
          writeMessageDoc: async () => 'never',
        }
      )
    ).rejects.toThrow('مدة الرسالة الصوتية');
  });

  test('extractMessageMediaFields accepts audio, sanitises duration, drops thumb', () => {
    expect(
      extractMessageMediaFields({
        mediaType: 'audio',
        mediaUrl: AUDIO_URL,
        mediaDurationSec: 7.5,
        mediaThumbUrl: 'https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room1/uuid-thumb.jpg',
      })
    ).toEqual({ mediaType: 'audio', mediaUrl: AUDIO_URL, mediaDurationSec: 7.5 });
    expect(
      extractMessageMediaFields({
        mediaType: 'audio',
        mediaUrl: AUDIO_URL,
        mediaDurationSec: 999,
      })
    ).toEqual({ mediaType: 'audio', mediaUrl: AUDIO_URL });
    expect(
      extractMessageMediaFields({ mediaType: 'audio', mediaUrl: 'http://x/y.webm' })
    ).toEqual({});
  });
});

describe('voice messages — bubble render + composer wiring', () => {
  test('RoomMessageMedia renders a voice bubble with play button and duration', () => {
    const html = renderToStaticMarkup(
      createElement(RoomMessageMedia, {
        mediaType: 'audio',
        mediaUrl: AUDIO_URL,
        mediaDurationSec: 7,
      })
    );
    expect(html).toContain('data-message-media="audio"');
    expect(html).toContain('رسالة صوتية');
    expect(html).toContain('0:07');
    expect(html).toContain('تشغيل الرسالة الصوتية');
    expect(html).toContain('<audio');
    expect(html).toContain('uuid-voice.webm');
  });

  test('RoomPage composer has mic button, recording bar, preview and Arabic errors', () => {
    const roomSource = readFileSync(
      new URL('../src/pages/RoomPage.tsx', import.meta.url),
      'utf8'
    );
    expect(roomSource).toContain('تسجيل رسالة صوتية');
    expect(roomSource).toContain('جاري التسجيل');
    expect(roomSource).toContain('إيقاف التسجيل');
    expect(roomSource).toContain('nextVoiceState');
    expect(roomSource).toContain('uploadVoiceRoomMedia');
    expect(roomSource).toContain('VOICE_PERMISSION_DENIED_ERROR');
    expect(roomSource).toContain('VOICE_UNSUPPORTED_ERROR');
  });
});
