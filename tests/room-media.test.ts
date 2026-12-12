import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RoomMessageMedia } from '../src/components/RoomMessageMedia';
import {
  assertCanUploadRoomMedia,
  buildAvatarObjectPath,
  buildRoomMediaObjectPath,
  compressImageFile,
  MAX_IMAGE_WIDTH,
  MAX_MEDIA_IMAGE_BYTES,
  MAX_MEDIA_VIDEO_BYTES,
  SLOW_VIDEO_UPLOAD_NOTICE,
  uploadAvatarToSupabase,
  uploadRoomMedia,
  validateMediaAttachmentInput,
  VIDEO_TOO_LARGE_ERROR,
} from '../src/lib/media';
import {
  createSupabaseStorageClient,
  getSupabaseConfig,
  ROOM_MEDIA_BUCKET,
} from '../src/lib/supabase';
import { sendRoomMessage } from '../src/services/rooms';

describe('Room Media (Images & Videos via Supabase Storage) (Prompt 22)', () => {
  test('image upload compresses to max width 1600, uses unguessable roomId/uuid path, reports progress, and succeeds', async () => {
    const rawImage = new File(
      [new Uint8Array(1024 * 600)],
      'Camera Photo (1).PNG',
      { type: 'image/png' }
    );

    let observedMaxWidth = 0;
    let observedQuality = 0;
    const progressEvents: number[] = [];
    const uploadedCalls: Array<{
      bucket: string;
      path: string;
      contentType: string;
      size: number;
    }> = [];

    const result = await uploadRoomMedia(
      {
        file: rawImage,
        memberContext: {
          roomId: 'room_media_1',
          roomCode: 'LIVE99',
          uid: 'uid_member_1',
          isSuspended: false,
          member: { id: 'mem_1', status: 'approved', userId: 'uid_member_1' },
        },
        onProgress: (pct) => {
          progressEvents.push(pct);
        },
      },
      {
        uuidGenerator: () => '9f1c2e3a-4b5d-4678-9abc-def012345678',
        compressInBrowser: async ({ maxWidth, quality }) => {
          observedMaxWidth = maxWidth;
          observedQuality = quality;
          return new Blob([new Uint8Array(120_000)], { type: 'image/jpeg' });
        },
        uploadObject: async ({ bucket, path, file, contentType, onProgress }) => {
          uploadedCalls.push({
            bucket,
            path,
            contentType,
            size: file.size,
          });
          onProgress?.(40);
          onProgress?.(100);
          return `https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/${bucket}/${path}`;
        },
      }
    );

    expect(observedMaxWidth).toBe(MAX_IMAGE_WIDTH);
    expect(observedQuality).toBe(0.8);
    expect(uploadedCalls).toHaveLength(1);
    expect(uploadedCalls[0].bucket).toBe(ROOM_MEDIA_BUCKET);
    expect(uploadedCalls[0].path).toBe(
      'room_media_1/9f1c2e3a-4b5d-4678-9abc-def012345678-camera-photo-1.jpg'
    );
    expect(uploadedCalls[0].contentType).toBe('image/jpeg');
    expect(uploadedCalls[0].size).toBe(120_000);
    expect(progressEvents).toEqual([40, 100]);
    expect(result).toEqual({
      mediaType: 'image',
      mediaUrl:
        'https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room_media_1/9f1c2e3a-4b5d-4678-9abc-def012345678-camera-photo-1.jpg',
    });

    // Still rejects image if compressed output exceeds 5MB
    await expect(
      compressImageFile(
        new File([new Uint8Array(MAX_MEDIA_IMAGE_BYTES + 10)], 'huge.png', {type:'image/png'}),
        undefined,
        {
          compressInBrowser: async () =>
            new Blob([new Uint8Array(MAX_MEDIA_IMAGE_BYTES + 1)], {
              type: 'image/jpeg',
            }),
        }
      )
    ).rejects.toThrow('5 ميجابايت');
  });

  test('video larger than 10MB is rejected with clear Arabic message without uploading; valid video uploads thumbnail & video', async () => {
    const oversizedVideo = {
      name: 'long-clip.mp4',
      type: 'video/mp4',
      size: MAX_MEDIA_VIDEO_BYTES + 1024,
    };

    const validation = validateMediaAttachmentInput(oversizedVideo);
    expect(validation.valid).toBe(false);
    expect(validation.error).toContain('الفيديو كبير — أرسل مقطعاً أقصر');

    let uploadInvoked = false;
    const oversizedFile = new File(
      [new Uint8Array(16)],
      'too-big.mp4',
      { type: 'video/mp4' }
    );
    Object.defineProperty(oversizedFile, 'size', {
      value: MAX_MEDIA_VIDEO_BYTES + 1,
    });

    await expect(
      uploadRoomMedia(
        {
          file: oversizedFile,
          memberContext: {
            roomId: 'room_media_1',
            roomCode: 'LIVE99',
            uid: 'uid_member_1',
            isSuspended: false,
            member: { id: 'mem_1', status: 'approved', userId: 'uid_member_1' },
          },
        },
        {
          uploadObject: async () => {
            uploadInvoked = true;
            return 'https://rfielbpyvgcpqqebmtgd.supabase.co/should-not-run';
          },
        }
      )
    ).rejects.toThrow(VIDEO_TOO_LARGE_ERROR);
    expect(uploadInvoked).toBe(false);

    // Valid video <= 10MB extracts thumbnail and uploads both thumb & video
    const validVideo = new File([new Uint8Array(2048)], 'demo-clip.mp4', {
      type: 'video/mp4',
    });
    let uuidSeq = 0;
    const uploadedPaths: string[] = [];

    const videoResult = await uploadRoomMedia(
      {
        file: validVideo,
        memberContext: {
          roomId: 'room_media_1',
          roomCode: 'LIVE99',
          uid: 'uid_member_1',
          isSuspended: false,
          member: { id: 'mem_1', status: 'approved', userId: 'uid_member_1' },
        },
      },
      {
        uuidGenerator: () => `uuid-${++uuidSeq}`,
        extractThumbBlob: async () =>
          new Blob([new Uint8Array(512)], { type: 'image/jpeg' }),
        uploadObject: async ({ bucket, path }) => {
          uploadedPaths.push(`${bucket}/${path}`);
          return `https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/${bucket}/${path}`;
        },
      }
    );

    expect(uploadedPaths).toEqual([
      'room-media/room_media_1/uuid-1-thumb.jpg',
      'room-media/room_media_1/uuid-2-demo-clip.mp4',
    ]);
    expect(videoResult).toEqual({
      mediaType: 'video',
      mediaUrl:
        'https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room_media_1/uuid-2-demo-clip.mp4',
      mediaThumbUrl:
        'https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room_media_1/uuid-1-thumb.jpg',
    });
  });

  test('non-member, removed member, mismatched userId, unauthenticated, or suspended user cannot attach or upload media', async () => {
    const smallImage = new File([new Uint8Array(128)], 'pic.jpg', {
      type: 'image/jpeg',
    });
    let uploadAttempted = false;
    const uploader = async () => {
      uploadAttempted = true;
      return 'https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/x.jpg';
    };

    // 1. Visitor (no member record)
    await expect(
      uploadRoomMedia(
        {
          file: smallImage,
          memberContext: {
            roomId: 'room_media_1',
            uid: 'uid_visitor',
            isSuspended: false,
            member: null,
          },
        },
        { uploadObject: uploader }
      )
    ).rejects.toThrow('أعضاء الغرفة');

    // 2. Removed member
    expect(() =>
      assertCanUploadRoomMedia({
        roomId: 'room_media_1',
        uid: 'uid_removed',
        isSuspended: false,
        member: { id: 'mem_removed', status: 'removed', userId: 'uid_removed' },
      })
    ).toThrow('أعضاء الغرفة');

    // 3. Mismatched member userId
    expect(() =>
      assertCanUploadRoomMedia({
        roomId: 'room_media_1',
        uid: 'uid_attacker',
        isSuspended: false,
        member: { id: 'mem_1', status: 'approved', userId: 'uid_victim' },
      })
    ).toThrow('أعضاء الغرفة');

    // 4. Suspended member
    expect(() =>
      assertCanUploadRoomMedia({
        roomId: 'room_media_1',
        uid: 'uid_suspended',
        isSuspended: true,
        member: { id: 'mem_1', status: 'approved', userId: 'uid_suspended' },
      })
    ).toThrow('أعضاء الغرفة');

    // 5. Unauthenticated user
    expect(() =>
      assertCanUploadRoomMedia({
        roomId: 'room_media_1',
        uid: null,
        isSuspended: false,
        member: { id: 'mem_1', status: 'approved' },
      })
    ).toThrow('أعضاء الغرفة');

    expect(uploadAttempted).toBe(false);
  });

  test('media messages send with optional caption, render image/video players safely, and RoomPage includes attach + preview + progress UI', async () => {
    const writtenPayloads: Record<string, unknown>[] = [];

    // Image without text caption
    await sendRoomMessage(
      'room_media_1',
      'LIVE99',
      {
        senderName: 'أبو معاذ',
        memberId: 'mem_1',
        mediaType: 'image',
        mediaUrl:
          'https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room_media_1/uuid-pic.jpg',
      },
      {
        getSenderUid: () => 'uid_1',
        writeMessageDoc: async (_roomId, payload) => {
          writtenPayloads.push(payload);
          return 'msg_img_1';
        },
      }
    );

    expect(writtenPayloads[0].mediaType).toBe('image');
    expect(writtenPayloads[0].mediaUrl).toBe(
      'https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room_media_1/uuid-pic.jpg'
    );
    expect(writtenPayloads[0].text).toBe(undefined);

    // Video with optional caption + mediaThumbUrl
    await sendRoomMessage(
      'room_media_1',
      'LIVE99',
      {
        senderName: 'أبو معاذ',
        memberId: 'mem_1',
        text: 'شرح سريع للواجهة',
        mediaType: 'video',
        mediaUrl:
          'https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room_media_1/uuid-vid.mp4',
        mediaThumbUrl:
          'https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room_media_1/uuid-thumb.jpg',
      },
      {
        getSenderUid: () => 'uid_1',
        writeMessageDoc: async (_roomId, payload) => {
          writtenPayloads.push(payload);
          return 'msg_vid_1';
        },
      }
    );

    expect(writtenPayloads[1].mediaType).toBe('video');
    expect(writtenPayloads[1].mediaThumbUrl).toBe(
      'https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room_media_1/uuid-thumb.jpg'
    );
    expect(writtenPayloads[1].text).toBe('شرح سريع للواجهة');

    // Rejects non-https mediaUrl
    await expect(
      sendRoomMessage(
        'room_media_1',
        'LIVE99',
        {
          senderName: 'أبو معاذ',
          memberId: 'mem_1',
          mediaType: 'image',
          mediaUrl: 'http://insecure.example.com/pic.jpg',
        },
        {
          getSenderUid: () => 'uid_1',
          writeMessageDoc: async () => 'never',
        }
      )
    ).rejects.toThrow('https://');

    // RoomMessageMedia renders image and video with poster safely, and drops insecure URLs
    const imageHtml = renderToStaticMarkup(
      createElement(RoomMessageMedia, {
        mediaType: 'image',
        mediaUrl:
          'https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room_media_1/uuid-pic.jpg',
        caption: 'صورة تجربة',
      })
    );
    expect(imageHtml).toContain('<img');
    expect(imageHtml).toContain('uuid-pic.jpg');
    expect(imageHtml).toContain('alt="صورة تجربة"');

    const videoHtml = renderToStaticMarkup(
      createElement(RoomMessageMedia, {
        mediaType: 'video',
        mediaUrl:
          'https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room_media_1/uuid-vid.mp4',
        mediaThumbUrl:
          'https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room_media_1/uuid-thumb.jpg',
      })
    );
    expect(videoHtml).toContain('<video');
    expect(videoHtml).toContain('controls=""');
    expect(videoHtml).toContain('poster="https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room_media_1/uuid-thumb.jpg"');

    const unsafeHtml = renderToStaticMarkup(
      createElement(RoomMessageMedia, {
        mediaType: 'image',
        mediaUrl: 'javascript:alert(1)',
      })
    );
    expect(unsafeHtml).toBe('');

    // UI wiring assertions in RoomPage.tsx
    const roomSource = readFileSync(
      new URL('../src/pages/RoomPage.tsx', import.meta.url),
      'utf8'
    );
    expect(roomSource).toContain('إرفاق');
    expect(roomSource).toContain('role="progressbar"');
    expect(roomSource).toContain('SLOW_VIDEO_UPLOAD_NOTICE');
    expect(roomSource).toContain('<RoomMessageMedia');
    expect(SLOW_VIDEO_UPLOAD_NOTICE).toContain('اتصال');
  });

  test('avatars upload to room-media/avatars/ without Firebase Storage and Supabase config validates env vars cleanly', async () => {
    expect(buildRoomMediaObjectPath('room1', 'my photo.png', 'u-1')).toBe(
      'room1/u-1-my-photo.png'
    );
    expect(buildAvatarObjectPath('uid1', 'avatar.webp', 'u-2')).toBe(
      'avatars/uid1/u-2-avatar.webp'
    );

    const avatarFile = new File([new Uint8Array(64)], 'face.webp', {
      type: 'image/webp',
    });
    let avatarPath = '';
    const avatarUrl = await uploadAvatarToSupabase('uid_9', avatarFile, {
      uuidGenerator: () => 'av-uuid-9',
      uploadObject: async ({ bucket, path }) => {
        avatarPath = `${bucket}/${path}`;
        return `https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/${bucket}/${path}`;
      },
    });
    expect(avatarPath).toBe('room-media/avatars/uid_9/av-uuid-9-face.webp');
    expect(avatarUrl).toContain('/room-media/avatars/uid_9/av-uuid-9-face.webp');

    const authSource = readFileSync(
      new URL('../src/services/auth.ts', import.meta.url),
      'utf8'
    );
    expect(authSource).not.toContain('firebase/storage');

    // Missing Supabase env vars yields null config and informative error on client creation
    if (!getSupabaseConfig()) {
      expect(() => createSupabaseStorageClient()).toThrow('VITE_SUPABASE_URL');
    }
  });
});
