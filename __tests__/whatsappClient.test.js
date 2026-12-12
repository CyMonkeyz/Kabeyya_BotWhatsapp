'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  unwrapMessageContent,
  extractMessageText,
  extractContextMetadata,
  parseMessageTimestamp,
  formatPairingCode,
  validatePairingPhone,
  isStaleUnregisteredCreds,
  cleanStaleAuthIfNeeded,
  createSentMessageStore,
  generateBotMessageId,
  isSelfChatMessage,
  resolveBrowserTuple,
} = require('../lib/whatsappClient');

describe('lib/whatsappClient Baileys v7 hardening', () => {
  test('resolves a valid Chrome companion browser tuple recognized by Baileys v7', async () => {
    const baileys = await import('@whiskeysockets/baileys');
    const tuple = resolveBrowserTuple(baileys.Browsers);
    expect(tuple).toEqual(['Ubuntu', 'Chrome', '22.04.4']);
    // Verifikasi langsung dengan companion-reg-client-utils Baileys v7: Chrome harus map ke '1', bukan '9'
    const qrPayload = baileys.buildPairingQRData
      ? baileys.buildPairingQRData('ref', 'noise', 'id', 'adv', tuple)
      : null;
    if (qrPayload) {
      expect(qrPayload.endsWith(',1')).toBe(true);
    }
  });

  test('detects and auto-cleans stale unregistered auth creds without touching registered sessions', () => {
    expect(isStaleUnregisteredCreds({ registered: false, me: { id: '628123@s.whatsapp.net' } })).toBe(true);
    expect(isStaleUnregisteredCreds({ registered: false, pairingCode: 'ABCD1234' })).toBe(true);
    expect(isStaleUnregisteredCreds({ registered: false })).toBe(false);
    expect(isStaleUnregisteredCreds({ registered: true, me: { id: '628123@s.whatsapp.net' } })).toBe(false);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kabeyya-wa-auth-'));
    const silentLogger = { log: () => {}, warn: () => {}, error: () => {} };
    try {
      // 1. Half-registered creds (gagal pairing code sebelumnya) -> HARUS dibersihkan
      fs.writeFileSync(
        path.join(tmpDir, 'creds.json'),
        JSON.stringify({ registered: false, me: { id: '62895634595634@s.whatsapp.net', name: '~' }, pairingCode: 'ABCD1234' })
      );
      fs.writeFileSync(path.join(tmpDir, 'pre-key-1.json'), '{}');

      const res1 = cleanStaleAuthIfNeeded(tmpDir, silentLogger);
      expect(res1).toEqual({ cleaned: true, reason: 'unregistered_stale' });
      expect(fs.readdirSync(tmpDir)).toEqual([]);

      // 2. Registered creds (sesi aktif valid) -> TIDAK boleh dihapus
      fs.writeFileSync(
        path.join(tmpDir, 'creds.json'),
        JSON.stringify({ registered: true, me: { id: '62895634595634:2@s.whatsapp.net' } })
      );
      const res2 = cleanStaleAuthIfNeeded(tmpDir, silentLogger);
      expect(res2).toEqual({ cleaned: false, reason: 'ok' });
      expect(fs.existsSync(path.join(tmpDir, 'creds.json'))).toBe(true);

      // 3. Corrupt JSON creds -> dibersihkan
      fs.writeFileSync(path.join(tmpDir, 'creds.json'), '{corrupt-json');
      const res3 = cleanStaleAuthIfNeeded(tmpDir, silentLogger);
      expect(res3).toEqual({ cleaned: true, reason: 'corrupt_creds' });
      expect(fs.readdirSync(tmpDir)).toEqual([]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('formats 8-char pairing code as XXXX-XXXX and validates pairing phone numbers', () => {
    expect(formatPairingCode('abcd1234')).toBe('ABCD-1234');
    expect(formatPairingCode('XY99-88ZZ')).toBe('XY99-88ZZ');

    expect(validatePairingPhone('0895-6345-95634')).toEqual({
      valid: true,
      phone: '62895634595634',
      reason: null,
    });
    expect(validatePairingPhone('+62 812 3456 7890')).toEqual({
      valid: true,
      phone: '6281234567890',
      reason: null,
    });
    expect(validatePairingPhone('12345').valid).toBe(false);
    expect(validatePairingPhone('').valid).toBe(false);
  });

  test('parses numeric, string, BigInt, and protobuf Long message timestamps', () => {
    expect(parseMessageTimestamp(1735000000)).toBe(1735000000);
    expect(parseMessageTimestamp('1735000001')).toBe(1735000001);
    expect(parseMessageTimestamp(BigInt(1735000002))).toBe(1735000002);
    expect(parseMessageTimestamp({ toNumber: () => 1735000003 })).toBe(1735000003);
    expect(parseMessageTimestamp({ low: 1735000004, high: 0, unsigned: true })).toBe(1735000004);
    expect(parseMessageTimestamp(null)).toBe(0);
    expect(parseMessageTimestamp(undefined)).toBe(0);
  });

  test('unwraps nested WhatsApp wrappers and extracts text cleanly', () => {
    const ephemeral = {
      message: {
        ephemeralMessage: {
          message: {
            extendedTextMessage: { text: 'menu' },
          },
        },
      },
    };
    expect(extractMessageText(ephemeral)).toBe('menu');

    const edited = {
      message: {
        editedMessage: {
          message: {
            protocolMessage: {
              editedMessage: { conversation: 'produk' },
            },
          },
        },
      },
    };
    expect(extractMessageText(edited)).toBe('produk');

    const viewOnceV2Ext = {
      viewOnceMessageV2Extension: {
        message: { imageMessage: { caption: 'cek' } },
      },
    };
    expect(unwrapMessageContent(viewOnceV2Ext).imageMessage.caption).toBe('cek');
  });

  test('sentMessageStore caches sent payloads for Signal retry getMessage and tracks anti-loop IDs', () => {
    const store = createSentMessageStore(3, 5);
    const id1 = generateBotMessageId();
    expect(id1.startsWith('3EB0')).toBe(true);
    expect(id1.length).toBe(22);

    store.rememberId(id1);
    expect(store.hasSentId(id1)).toBe(true);

    const payload1 = { conversation: 'Halo Menu' };
    store.saveMessage({ remoteJid: '628123:4@s.whatsapp.net', id: id1 }, payload1);
    expect(store.getMessage({ remoteJid: '628123@s.whatsapp.net', id: id1 })).toEqual(payload1);
    expect(store.getMessage({ id: id1 })).toEqual(payload1);

    // LRU eviction when exceeding maxMessages=3
    store.saveMessage({ remoteJid: '6281@s.whatsapp.net', id: 'ID2' }, { conversation: '2' });
    store.saveMessage({ remoteJid: '6281@s.whatsapp.net', id: 'ID3' }, { conversation: '3' });
    store.saveMessage({ remoteJid: '6281@s.whatsapp.net', id: 'ID4' }, { conversation: '4' });
    expect(store.getMessage({ id: id1 })).toBe(undefined);
    expect(store.getMessage({ id: 'ID4' })).toEqual({ conversation: '4' });
  });

  test('isSelfChatMessage only allows direct chat with own PN or LID, never groups or other users', () => {
    const sockUser = {
      id: '62895634595634:2@s.whatsapp.net',
      lid: '1122334455:2@lid',
    };

    expect(isSelfChatMessage({ key: { remoteJid: '62895634595634@s.whatsapp.net' } }, sockUser)).toBe(true);
    expect(isSelfChatMessage({ key: { remoteJid: '1122334455@lid' } }, sockUser)).toBe(true);
    expect(isSelfChatMessage({ key: { remoteJid: '999999@lid', remoteJidAlt: '62895634595634@s.whatsapp.net' } }, sockUser)).toBe(true);
    expect(isSelfChatMessage({ key: { remoteJid: '6281111111111@s.whatsapp.net' } }, sockUser)).toBe(false);
    expect(isSelfChatMessage({ key: { remoteJid: '120363012345678901@g.us' } }, sockUser)).toBe(false);
  });

  test('extractContextMetadata detects reply-to-bot, mention-bot, quotedMessageId, and botPhone', () => {
    const store = createSentMessageStore(10, 20);
    store.rememberId('3EB0BOTMSG001');
    const sockUser = { id: '62895634595634:2@s.whatsapp.net', lid: '1122334455:2@lid' };

    const replyMeta = extractContextMetadata({
      message: {
        extendedTextMessage: {
          text: '1 beli',
          contextInfo: {
            stanzaId: '3EB0BOTMSG001',
            participant: '62895634595634@s.whatsapp.net',
            mentionedJid: ['62895634595634@s.whatsapp.net'],
          },
        },
      },
    }, sockUser, store);

    expect(replyMeta.quotedMessageId).toBe('3EB0BOTMSG001');
    expect(replyMeta.isReplyToBot).toBe(true);
    expect(replyMeta.isMentioningBot).toBe(true);
    expect(replyMeta.botPhone).toBe('62895634595634');
  });

  test('extractParticipantMemberTokens bridges LID and PN pairs and SQLite group_members persists add/remove cleanly', () => {
    const { extractParticipantMemberTokens } = require('../lib/whatsappClient');
    const db = require('../lib/db');
    const mapped = [];
    const tokens = extractParticipantMemberTokens(
      { id: '9988776655@lid', phoneNumber: '6281234500001@s.whatsapp.net' },
      (lid, pn) => mapped.push({ lid, pn })
    );
    expect(tokens.has('lid:9988776655')).toBe(true);
    expect(tokens.has('6281234500001')).toBe(true);
    expect(mapped.length).toBe(1);

    const gJid = '120363077711199@g.us';
    db.replaceGroupMembers(gJid, Array.from(tokens));
    expect(db.isPersistedGroupMember([gJid], ['6281234500001'])).toBe(true);
    expect(db.isPersistedGroupMember([gJid], ['lid:9988776655'])).toBe(true);
    expect(db.isPersistedGroupMember([gJid], ['6289999999999'])).toBe(false);

    db.addGroupMemberTokens(gJid, ['6281234500002', 'lid:5544332211']);
    expect(db.isPersistedGroupMember([gJid], ['lid:5544332211'])).toBe(true);

    db.removeGroupMemberTokens(gJid, ['6281234500002', 'lid:5544332211']);
    expect(db.isPersistedGroupMember([gJid], ['lid:5544332211'])).toBe(false);
    db.disallowGroup(gJid);
    expect(db.countPersistedGroupMembers(gJid)).toBe(0);
  });

  test('creds.json rolling backup recovers corrupted creds without wiping registered session & extractDisconnectDetail detects device_removed', () => {
    const {
      backupCredsFile,
      restoreCredsBackupIfNeeded,
      extractDisconnectDetail,
    } = require('../lib/whatsappClient');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kabeyya-creds-bak-'));
    try {
      const credsPath = path.join(dir, 'creds.json');
      fs.writeFileSync(credsPath, JSON.stringify({ registered: true, me: { id: '628999:1@s.whatsapp.net' } }));
      expect(backupCredsFile(dir)).toBe(true);

      // Simulate truncated/corrupted creds.json write crash
      fs.writeFileSync(credsPath, '{truncated');
      const restored = restoreCredsBackupIfNeeded(dir, { warn: () => {} });
      expect(restored).toBe(true);
      const parsed = JSON.parse(fs.readFileSync(credsPath, 'utf8'));
      expect(parsed.registered).toBe(true);

      // cleanStaleAuthIfNeeded must NOT wipe after recovery
      const res = cleanStaleAuthIfNeeded(dir, { warn: () => {} });
      expect(res.cleaned).toBe(false);

      const devRemoved = extractDisconnectDetail({
        error: { output: { statusCode: 401 }, message: 'Stream Errored (conflict)', data: { attrs: { type: 'device_removed' } } },
      });
      expect(devRemoved.statusCode).toBe(401);
      expect(devRemoved.isDeviceRemoved).toBe(true);

      const transient401 = extractDisconnectDetail({
        error: { output: { statusCode: 401 }, message: 'Connection Failure', data: { reason: '401' } },
      });
      expect(transient401.statusCode).toBe(401);
      expect(transient401.isDeviceRemoved).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('createOutgoingPacer serializes bursts with humanized gap + typing presence and recovers from send errors', async () => {
    const { createOutgoingPacer } = require('../lib/whatsappClient');
    const sleeps = [];
    const events = [];
    const pacer = createOutgoingPacer({
      enabled: true,
      minGapMs: 900,
      jitterMs: 0,
      typingDelayMs: 300,
      typingJitterMs: 0,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
    });

    const presence = async (state, jid) => {
      events.push(`presence:${state}:${jid}`);
    };

    const p1 = pacer.schedule(async () => {
      events.push('send:1');
      return 'ok1';
    }, { typingJid: '628111@s.whatsapp.net', sendPresence: presence });

    const p2 = pacer.schedule(async () => {
      events.push('send:2:fail');
      throw new Error('TEMP_FAIL');
    }, { typingJid: '120363@g.us', sendPresence: presence });

    const p3 = pacer.schedule(async () => {
      events.push('send:3');
      return 'ok3';
    }, { skipTyping: true });

    expect(await p1).toBe('ok1');
    let errCaught = '';
    try {
      await p2;
    } catch (err) {
      errCaught = err.message;
    }
    expect(errCaught).toBe('TEMP_FAIL');
    expect(await p3).toBe('ok3');

    // Presence emitted cleanly & paused even on error; sends never overlapped
    expect(events).toEqual([
      'presence:composing:628111@s.whatsapp.net',
      'send:1',
      'presence:paused:628111@s.whatsapp.net',
      'presence:composing:120363@g.us',
      'send:2:fail',
      'presence:paused:120363@g.us',
      'send:3',
    ]);
    // Must have slept for typing (300ms) + inter-message gap (~900ms)
    expect(sleeps.some((ms) => ms === 300)).toBe(true);
    expect(sleeps.some((ms) => ms >= 800 && ms <= 900)).toBe(true);

    // Disabled mode runs immediately with zero sleep
    const fastSleeps = [];
    const fastPacer = createOutgoingPacer({
      enabled: false,
      sleepFn: async (ms) => { fastSleeps.push(ms); },
    });
    expect(await fastPacer.schedule(async () => 'instant')).toBe('instant');
    expect(fastSleeps.length).toBe(0);
  });
});
