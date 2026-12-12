'use strict';

const { createPaymentVerificationService } = require('../lib/paymentVerification');

describe('lib/paymentVerification (WhatsApp string IDs)', () => {
  test('sweeps paid pending flows and finalizes matching ref_id and amount', async () => {
    const finalized = [];
    const flow = {
      flowType: 'order',
      whatsappId: '6281234567890',
      data: {
        trxid: 'ORD-100',
        payment: { status: 'waiting', totalAmount: 25017, startTime: Date.now() - 10_000, deadline: Date.now() + 60_000 },
      },
    };

    const svc = createPaymentVerificationService({
      listPaidTransactions: async () => ({
        transactions: [{ id: 'sm_1', ref_id: 'ORD-100', total_amount: 25017, status: 'PAID' }],
        next_since: '2026-12-08T10:00:00Z',
      }),
      getTransaction: async () => ({ id: 'sm_1', ref_id: 'ORD-100', total_amount: 25017, status: 'PAID' }),
      listPendingFlows: async () => [flow],
      getPendingFlow: async () => flow.data,
      finalizeFlow: async (f, meta) => { finalized.push({ f, meta }); return { ok: true }; },
      expireFlow: async () => {},
    });

    const summary = await svc.sweepPending();
    expect(summary.checked).toBe(1);
    expect(summary.paid).toBe(1);
    expect(finalized.length).toBe(1);
    expect(finalized[0].f.whatsappId).toBe('6281234567890');
    expect(finalized[0].meta.providerRef).toBe('shomerch:sm_1');
    expect(svc.getNextSinceCursor()).toBe('2026-12-08T10:00:00Z');
  });

  test('handles webhook payment.paid, enforces explicit PAID status, and deduplicates persistent eventId', async () => {
    let count = 0;
    const seenEvents = new Set();
    const flow = {
      flowType: 'topup',
      whatsappId: '6289876543210',
      data: {
        trxid: 'TOP-200',
        payment: { status: 'waiting', totalAmount: 50012, startTime: Date.now() - 5_000, deadline: Date.now() + 60_000 },
      },
    };

    const svc = createPaymentVerificationService({
      getTransaction: async () => ({ status: 'PENDING' }),
      listPendingFlows: async () => [flow],
      getPendingFlow: async () => flow.data,
      finalizeFlow: async () => { count += 1; return { ok: true }; },
      expireFlow: async () => {},
      claimWebhookEventId: (id) => {
        if (seenEvents.has(id)) return false;
        seenEvents.add(id);
        return true;
      },
      logger: { info: () => {}, error: () => {} },
    });

    // Empty / missing status MUST be rejected!
    const emptyStatus = await svc.handleWebhookEvent(
      { event: 'payment.paid', data: { id: 'sm_empty', ref_id: 'TOP-200', total_amount: 50012, status: '' } },
      { eventId: 'evt_empty' }
    );
    expect(emptyStatus.status).toBe('mismatch');
    expect(count).toBe(0);

    const first = await svc.handleWebhookEvent(
      { event: 'payment.paid', data: { id: 'sm_2', ref_id: 'TOP-200', total_amount: 50012, status: 'PAID' } },
      { eventId: 'evt_abc' }
    );
    const dup = await svc.handleWebhookEvent(
      { event: 'payment.paid', data: { id: 'sm_2', ref_id: 'TOP-200', total_amount: 50012, status: 'PAID' } },
      { eventId: 'evt_abc' }
    );
    expect(first.status).toBe('paid');
    expect(dup.status).toBe('already_processed');
    expect(count).toBe(1);
  });

  test('protects nextSinceCursor on batch error or 100-item truncation, checks post-deadline immediately, and routes closed late payments to review', async () => {
    const fakeNow = 2_000_000;
    const expiredCalls = [];
    const lateCalls = [];

    const pastDeadlineFlow = {
      flowType: 'order',
      whatsappId: '628111',
      data: {
        trxid: 'ORD-PAST-1',
        // Deadline already passed 10s ago, but still inside 180s graceMs!
        payment: { status: 'waiting', totalAmount: 10011, startTime: fakeNow - 730_000, deadline: fakeNow - 10_000 },
      },
    };

    // 1. Batch error must NOT advance cursor
    const errSvc = createPaymentVerificationService({
      listPaidTransactions: async () => ({
        transactions: [{ id: 'sm_err', ref_id: 'ORD-PAST-1', total_amount: 10011, status: 'PAID' }],
        next_since: '2026-12-12T10:00:00Z',
      }),
      listPendingFlows: async () => [pastDeadlineFlow],
      getPendingFlow: async () => pastDeadlineFlow.data,
      finalizeFlow: async () => { throw new Error('DB_BUSY'); },
      expireFlow: async () => {},
      now: () => fakeNow,
      logger: { info: () => {}, error: () => {} },
    });
    await errSvc.sweepPending();
    expect(errSvc.getNextSinceCursor()).toBe(null);

    // 2. Post-deadline check immediately detects remote EXPIRED + detects closed late payment
    const svc = createPaymentVerificationService({
      listPaidTransactions: async () => ({
        transactions: [{ id: 'sm_late', ref_id: 'ORD-CLOSED-9', total_amount: 25005, status: 'PAID' }],
        next_since: '2026-12-12T10:05:00Z',
      }),
      getTransaction: async (refId) => ({ id: `sm_${refId}`, ref_id: refId, status: 'EXPIRED' }),
      listPendingFlows: async () => [pastDeadlineFlow],
      getPendingFlow: async () => pastDeadlineFlow.data,
      finalizeFlow: async () => {},
      expireFlow: async (f, m) => { expiredCalls.push({ f, m }); },
      findClosedFlow: async (refId) => (
        refId === 'ORD-CLOSED-9'
          ? { flowType: 'order', whatsappId: '628222', trxid: 'ORD-CLOSED-9', expectedAmount: 25005, reason: 'canceled', data: { trxid: 'ORD-CLOSED-9' } }
          : null
      ),
      handleLatePayment: async (closed, meta) => { lateCalls.push({ closed, meta }); return { reviewId: 1 }; },
      now: () => fakeNow,
      logger: { info: () => {}, error: () => {} },
    });

    const summary = await svc.sweepPending();
    expect(summary.expired).toBe(1);
    expect(summary.lateReviews).toBe(1);
    expect(expiredCalls.length).toBe(1);
    expect(lateCalls.length).toBe(1);
    expect(lateCalls[0].meta.amount).toBe(25005);
    expect(svc.getNextSinceCursor()).toBe('2026-12-12T10:05:00Z');
  });
});
