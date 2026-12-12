'use strict';

const {
  normalizePhone,
  normalizeWhatsappId,
  isGroupJid,
  isStatusOrBroadcastJid,
  toTargetJid,
  extractSenderIdentity,
} = require('../lib/waJid');

describe('lib/waJid', () => {
  test('normalizes Indonesian 08 numbers and formatted phones to 628...', () => {
    expect(normalizePhone('0812-3456-7890')).toBe('6281234567890');
    expect(normalizePhone('+62 812 3456 7890')).toBe('6281234567890');
    expect(normalizeWhatsappId('6281234567890:12@s.whatsapp.net')).toBe('6281234567890');
  });

  test('handles @lid fallback cleanly and prefers PN remoteJidAlt when present', () => {
    expect(normalizeWhatsappId('9988776655@lid')).toBe('lid:9988776655');
    expect(toTargetJid('lid:9988776655')).toBe('9988776655@lid');
    expect(toTargetJid('6281234567890')).toBe('6281234567890@s.whatsapp.net');

    const withAlt = extractSenderIdentity({
      key: {
        remoteJid: '9988776655@lid',
        remoteJidAlt: '6281234567890@s.whatsapp.net',
      },
      pushName: 'Budi',
    });
    expect(withAlt.whatsappId).toBe('6281234567890');
    expect(withAlt.chatJid).toBe('9988776655@lid');
    expect(withAlt.replyJid).toBe('9988776655@lid');
    expect(withAlt.isGroup).toBe(false);
    expect(withAlt.pushName).toBe('Budi');
  });

  test('identifies group and broadcast JIDs accurately and computes private senderDmJid for group members', () => {
    expect(isGroupJid('120363012345678901@g.us')).toBe(true);
    expect(isGroupJid('6281234567890@s.whatsapp.net')).toBe(false);
    expect(isStatusOrBroadcastJid('status@broadcast')).toBe(true);
    expect(isStatusOrBroadcastJid('1203630@newsletter')).toBe(true);
    expect(isStatusOrBroadcastJid('6281234567890@s.whatsapp.net')).toBe(false);

    const groupMsg = extractSenderIdentity({
      key: {
        remoteJid: '120363012345678901@g.us',
        participant: '99887766@lid',
        participantAlt: '6281234567890@s.whatsapp.net',
      },
      pushName: 'Riko',
    });
    expect(groupMsg.isGroup).toBe(true);
    expect(groupMsg.chatJid).toBe('120363012345678901@g.us');
    expect(groupMsg.whatsappId).toBe('6281234567890');
    expect(groupMsg.senderDmJid).toBe('6281234567890@s.whatsapp.net');
  });
});
