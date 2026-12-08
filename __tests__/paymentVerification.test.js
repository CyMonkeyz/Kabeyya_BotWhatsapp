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
  });

  test('handles webhook payment.paid and deduplicates duplicate eventId', async () => {
    let count = 0;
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
    });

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
});
