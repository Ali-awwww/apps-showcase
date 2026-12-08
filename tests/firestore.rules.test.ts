import fs from 'node:fs';
import path from 'node:path';

const rulesPath = path.resolve(import.meta.dirname, '..', 'firestore.rules');
const blueprintPath = path.resolve(
  import.meta.dirname,
  '..',
  'firebase-blueprint.json'
);

const rulesText = fs.readFileSync(rulesPath, 'utf-8');
const blueprint = JSON.parse(fs.readFileSync(blueprintPath, 'utf-8')) as {
  entities: Record<
    string,
    {
      properties: Record<string, { maxLength?: number; minLength?: number }>;
      required?: string[];
    }
  >;
  firestore: Record<string, unknown>;
};

describe('Firestore security rules & blueprint invariants', () => {
  test('declares rules_version = 2 and global default-deny catch-all', () => {
    expect(rulesText).toContain("rules_version = '2';");
    expect(rulesText).toMatch(
      /match \/\{document=\*\*\} \{\s*allow read, write: if false;\s*\}/
    );
  });

  test('covers all blueprint collections with match blocks', () => {
    expect(Object.keys(blueprint.firestore)).toEqual([
      '/users/{userId}',
      '/users/{userId}/rooms/{roomId}',
      '/usernames/{usernameHash}',
      '/rooms/{roomId}',
      '/roomSearch/{roomId}',
      '/rooms/{roomId}/creatorProofs/{proofId}',
      '/rooms/{roomId}/joinRequests/{requestId}',
      '/rooms/{roomId}/decisions/{requestId}',
      '/rooms/{roomId}/members/{memberId}',
      '/rooms/{roomId}/memberHistory/{historyId}',
      '/rooms/{roomId}/messages/{messageId}',
    ]);
    expect(rulesText).toContain('match /users/{userId}');
    expect(rulesText).toContain('match /rooms/{roomId}');
    expect(rulesText).toContain('match /usernames/{usernameHash}');
    expect(rulesText).toContain('match /roomSearch/{roomId}');
    expect(rulesText).toContain('match /creatorProofs/{proofId}');
    expect(rulesText).toContain('match /joinRequests/{requestId}');
    expect(rulesText).toContain('match /decisions/{requestId}');
    expect(rulesText).toContain('match /members/{memberId}');
    expect(rulesText).toContain('match /memberHistory/{historyId}');
    expect(rulesText).toContain('match /messages/{messageId}');
  });

  test('enforces Firebase Auth gating while leaving roomSearch open and never storing passwords', () => {
    expect(rulesText).toContain('function isSignedIn()');
    expect(rulesText).toContain('function isOwner(userId)');
    expect(rulesText).toMatch(
      /match \/users\/\{userId\}[\s\S]*allow get:\s*if isValidId\(userId\) && isOwner\(userId\)/
    );
    expect(rulesText).toMatch(
      /match \/usernames\/\{usernameHash\}[\s\S]*!exists\(\/databases\/\$\(database\)\/documents\/usernames\/\$\(usernameHash\)\)/
    );
    expect(rulesText).toMatch(
      /match \/roomSearch\/\{roomId\}[\s\S]*allow list:\s*if true;/
    );
    expect(rulesText).not.toContain("'password'");
    expect(blueprint.entities.UserProfile.properties.password).toBe(undefined);
    expect(blueprint.entities.UserProfile.properties.passwordHash).toBe(
      undefined
    );
  });

  test('never exposes room access code or creatorToken in public reads', () => {
    expect(rulesText).toMatch(/match \/rooms\/\{roomId\}[\s\S]*allow read:\s*if false;/);
    expect(rulesText).toMatch(/match \/creatorProofs\/\{proofId\}[\s\S]*allow read:\s*if false;/);
    expect(rulesText).toContain("!('code' in data)");
    expect(rulesText).toContain("!('creatorToken' in data)");
    expect(rulesText).toContain("!('code' in existing())");
    expect(rulesText).toContain("!('creatorToken' in existing())");
  });

  test('enforces creator proof on decisions, member updates, settings updates, and preserves full history without deletes', () => {
    expect(rulesText).toMatch(
      /match \/messages\/\{messageId\}[\s\S]*allow get:\s*if false;/
    );
    expect(rulesText).toContain(
      'existing().roomCode == get(/databases/$(database)/documents/rooms/$(roomId)).data.code'
    );
    expect(rulesText).toContain(
      'incoming().roomCode == get(/databases/$(database)/documents/rooms/$(roomId)).data.code'
    );
    expect(rulesText).toContain(
      'getAfter(/databases/$(database)/documents/rooms/$(roomId)/creatorProofs/$(incoming().proofId)).data.creatorToken == get(/databases/$(database)/documents/rooms/$(roomId)).data.creatorToken'
    );
    expect(rulesText).toContain("action == 'update_room_settings'");
    expect(rulesText).toMatch(
      /match \/roomSearch\/\{roomId\}[\s\S]*allow update:[\s\S]*getAfter\(\/databases\/\$\(database\)\/documents\/rooms\/\$\(roomId\)\)/
    );
    expect(rulesText).toContain('allow update, delete: if false;');
    expect(rulesText).toContain('allow delete: if false;');
  });

  test('synchronizes maxLength constraints between blueprint and rules', () => {
    const room = blueprint.entities.Room.properties;
    const msg = blueprint.entities.RoomMessage.properties;
    const req = blueprint.entities.JoinRequest.properties;
    const user = blueprint.entities.UserProfile.properties;
    expect(rulesText).toContain(`data.name.size() <= ${room.name.maxLength}`);
    expect(rulesText).toContain(
      `data.description.size() <= ${room.description.maxLength}`
    );
    expect(rulesText).toContain(`data.code.size() <= ${room.code.maxLength}`);
    expect(rulesText).toContain(
      `data.requestedRank.size() <= ${req.requestedRank.maxLength}`
    );
    expect(rulesText).toContain(
      `data.senderName.size() <= ${msg.senderName.maxLength}`
    );
    expect(rulesText).toContain(`data.text.size() <= ${msg.text.maxLength}`);
    expect(rulesText).toContain(
      `data.username.size() <= ${user.username.maxLength}`
    );
    expect(rulesText).toContain(
      `data.displayName.size() <= ${user.displayName.maxLength}`
    );
  });
});

