'use strict';

function shomerchProviderRef(trx = {}) {
  const id = String(trx.id || trx.ref_id || '').trim();
  return id ? `shomerch:${id}` : '';
}

function createPaymentVerificationService({
  shomerchClient = null,
  listPaidTransactions = null,
  getTransaction = null,
  listPendingFlows,
  getPendingFlow,
  finalizeFlow,
  expireFlow,
  isProviderUsed = () => false,
  now = () => Date.now(),
  manualCooldownMs = 3_000,
  graceMs = 180_000,
  logger = console,
} = {}) {
  const fetchPaidSince = typeof listPaidTransactions === 'function'
    ? listPaidTransactions
    : (shomerchClient
      ? ({ updatedSince }) => shomerchClient.listTransactions({
        status: 'PAID',
        updatedSince,
        limit: 100,
      })
      : null);

  const fetchSingleTx = typeof getTransaction === 'function'
    ? getTransaction
    : (shomerchClient ? (refId) => shomerchClient.getTransaction(refId) : null);

  if (typeof fetchPaidSince !== 'function' && typeof fetchSingleTx !== 'function') {
    throw new Error('shomerchClient atau fungsi query transaksi wajib disediakan.');
  }

  const flowLocks = new Map();
  const manualCheckedAt = new Map();
  const processedWebhookEvents = new Set();
  let nextSinceCursor = null;

  function rememberWebhookEvent(eventId) {
    const key = String(eventId || '').trim();
    if (!key) return false;
    if (processedWebhookEvents.has(key)) return true;
    processedWebhookEvents.add(key);
    if (processedWebhookEvents.size > 2000) {
      const oldest = processedWebhookEvents.values().next().value;
      processedWebhookEvents.delete(oldest);
    }
    return false;
  }

  function computeInitialSince(flows) {
    let earliest = now() - 60_000;
    for (const flow of flows) {
      const start = Number(flow?.data?.payment?.startTime || 0);
      if (start > 0 && start - 60_000 < earliest) {
        earliest = start - 60_000;
      }
    }
    return new Date(Math.max(0, earliest)).toISOString();
  }

  function isFlowPastGrace(flow) {
    const deadline = Number(flow?.data?.payment?.deadline || 0);
    return deadline > 0 && now() > deadline + graceMs;
  }

  function flowUserId(flow = {}) {
    return String(flow.whatsappId ?? flow.userId ?? '').trim();
  }

  async function finalizeLocked(flow, trx, { source }) {
    const remoteStatus = String(trx?.status || '').trim().toUpperCase();
    if (remoteStatus && remoteStatus !== 'PAID') {
      logger.error?.(JSON.stringify({ event: 'shomerch_status_not_paid', remoteStatus, source }));
      return { status: 'mismatch', reason: 'STATUS_NOT_PAID' };
    }
    const expectedRef = String(flow?.data?.trxid || '').trim();
    const remoteRef = String(trx?.ref_id || '').trim();
    if (!expectedRef || !remoteRef || remoteRef !== expectedRef) {
      logger.error?.(JSON.stringify({ event: 'shomerch_ref_mismatch', expectedRef, remoteRef, source }));
      return { status: 'mismatch', reason: 'REF_MISMATCH' };
    }
    const expectedAmount = Number(flow?.data?.payment?.totalAmount || 0);
    const remoteAmount = Number(trx?.total_amount ?? trx?.amount ?? 0);
    if (
      !Number.isSafeInteger(expectedAmount)
      || expectedAmount <= 0
      || !Number.isSafeInteger(remoteAmount)
      || remoteAmount <= 0
      || remoteAmount !== expectedAmount
    ) {
      logger.error?.(JSON.stringify({ event: 'shomerch_amount_mismatch', expectedRef, expectedAmount, remoteAmount, source }));
      return { status: 'mismatch', reason: 'AMOUNT_MISMATCH' };
    }
    const providerRef = shomerchProviderRef(trx) || `shomerch:${expectedRef}`;
    if (isProviderUsed(providerRef)) {
      return { status: 'already_processed', providerRef };
    }
    try {
      const result = await finalizeFlow(flow, { transaction: trx, providerRef, source });
      return { status: 'paid', result, providerRef };
    } catch (error) {
      if (['ALREADY_PROCESSED', 'PROVIDER_REF_ALREADY_USED'].includes(error?.message)) {
        return { status: 'already_processed', providerRef };
      }
      throw error;
    }
  }

  async function runWithFlowLock(flow, taskFn) {
    const flowKey = `${flow.flowType}:${flowUserId(flow)}:${flow.data?.trxid || ''}`;
    if (flowLocks.has(flowKey)) return flowLocks.get(flowKey);
    const task = Promise.resolve()
      .then(taskFn)
      .finally(() => flowLocks.delete(flowKey));
    flowLocks.set(flowKey, task);
    return task;
  }

  async function evaluateRemoteTransaction(flow, trx, { source = 'manual' } = {}) {
    const status = String(trx?.status || '').toUpperCase();
    if (status === 'PAID') {
      return finalizeLocked(flow, trx, { source });
    }
    if (status === 'EXPIRED' || status === 'CANCELED' || status === 'FAILED') {
      const reason = status.toLowerCase();
      await expireFlow(flow, { source, reason, transaction: trx });
      return { status: reason };
    }
    if (isFlowPastGrace(flow)) {
      await expireFlow(flow, { source, reason: 'expired', transaction: trx });
      return { status: 'expired' };
    }
    return { status: 'pending', transaction: trx };
  }

  async function verifyFlow({ flowType, whatsappId, userId, source = 'manual', bypassCooldown = false } = {}) {
    const uid = String(whatsappId ?? userId ?? '').trim();
    const data = await getPendingFlow(flowType, uid);
    if (!data || data?.payment?.status !== 'waiting' || !data?.trxid) {
      return { status: 'not_pending' };
    }
    const flow = { flowType, whatsappId: uid, data };
    const flowKey = `${flow.flowType}:${uid}:${flow.data.trxid}`;

    if (flowLocks.has(flowKey)) return flowLocks.get(flowKey);

    if (source === 'manual' && !bypassCooldown && manualCooldownMs > 0) {
      const lastAt = Number(manualCheckedAt.get(flowKey) || 0);
      if (lastAt && now() - lastAt < manualCooldownMs) {
        return { status: 'pending', throttled: true };
      }
    }

    return runWithFlowLock(flow, async () => {
      if (shomerchClient && typeof shomerchClient.isRateLimitedNow === 'function' && shomerchClient.isRateLimitedNow(now())) {
        return { status: 'pending', throttled: true };
      }
      if (source === 'manual') manualCheckedAt.set(flowKey, now());

      const startedAt = now();
      let trx;
      try {
        trx = await fetchSingleTx(data.trxid);
        logger.info?.(JSON.stringify({
          event: 'shomerch_tx_check',
          refId: data.trxid,
          status: trx?.status || 'UNKNOWN',
          durationMs: now() - startedAt,
        }));
      } catch (error) {
        if (error?.code === 'TRANSACTION_NOT_FOUND' && isFlowPastGrace(flow)) {
          await expireFlow(flow, { source, reason: 'expired' });
          return { status: 'expired' };
        }
        logger.error?.(JSON.stringify({
          event: 'shomerch_provider_error',
          action: 'get_transaction',
          refId: data.trxid,
          durationMs: now() - startedAt,
          code: error?.code || error?.message || 'UNKNOWN',
        }));
        throw error;
      }
      return evaluateRemoteTransaction(flow, trx, { source });
    });
  }

  async function sweepPending() {
    const flows = await listPendingFlows();
    if (!flows.length) {
      nextSinceCursor = null;
      return { checked: 0, paid: 0, expired: 0, skippedIdle: true };
    }
    if (shomerchClient && typeof shomerchClient.isConfigured === 'function' && !shomerchClient.isConfigured()) {
      return { checked: 0, paid: 0, expired: 0, unconfigured: true };
    }
    if (shomerchClient && typeof shomerchClient.isRateLimitedNow === 'function' && shomerchClient.isRateLimitedNow(now())) {
      return { checked: 0, paid: 0, expired: 0, rateLimited: true };
    }

    const updatedSince = nextSinceCursor || computeInitialSince(flows);
    const startedAt = now();
    const paidMap = new Map();
    if (typeof fetchPaidSince === 'function') {
      try {
        const res = await fetchPaidSince({ updatedSince });
        const list = Array.isArray(res?.transactions) ? res.transactions : [];
        if (res?.next_since) {
          nextSinceCursor = res.next_since;
        }
        for (const trx of list) {
          const refId = String(trx?.ref_id || '').trim();
          if (refId) paidMap.set(refId, trx);
        }
        logger.info?.(JSON.stringify({
          event: 'shomerch_poll_paid',
          pendingCount: flows.length,
          paidReturned: list.length,
          durationMs: now() - startedAt,
        }));
      } catch (error) {
        logger.error?.(JSON.stringify({
          event: 'shomerch_provider_error',
          action: 'poll_paid',
          durationMs: now() - startedAt,
          code: error?.code || error?.message || 'UNKNOWN',
        }));
        return { checked: 0, paid: 0, expired: 0, providerError: true, errorCode: error?.code || null };
      }
    }

    const summary = { checked: 0, paid: 0, expired: 0 };
    for (const flow of flows) {
      const refId = String(flow?.data?.trxid || '').trim();
      if (!refId) continue;
      summary.checked += 1;
      try {
        const matched = paidMap.get(refId);
        if (matched) {
          const outcome = await runWithFlowLock(flow, () =>
            finalizeLocked(flow, matched, { source: 'automatic' })
          );
          if (outcome.status === 'paid') summary.paid += 1;
          continue;
        }

        if (isFlowPastGrace(flow)) {
          const outcome = await runWithFlowLock(flow, async () => {
            if (typeof fetchSingleTx === 'function') {
              try {
                const remote = await fetchSingleTx(refId);
                return await evaluateRemoteTransaction(flow, remote, { source: 'automatic' });
              } catch (err) {
                if (err?.code !== 'TRANSACTION_NOT_FOUND') throw err;
              }
            }
            await expireFlow(flow, { source: 'automatic', reason: 'expired' });
            return { status: 'expired' };
          });
          if (outcome.status === 'paid') summary.paid += 1;
          if (['expired', 'canceled', 'failed'].includes(outcome.status)) summary.expired += 1;
        }
      } catch (error) {
        logger.error?.(JSON.stringify({
          event: 'payment_flow_error',
          flowType: flow.flowType,
          whatsappId: flowUserId(flow),
          refId,
          class: error?.code || error?.message || 'UNKNOWN',
        }));
      }
    }
    return summary;
  }

  async function handleWebhookEvent(event = {}, { eventId = '' } = {}) {
    const eventType = String(event?.event || '').trim().toLowerCase();
    const data = event?.data || {};
    const refId = String(data.ref_id || '').trim();
    if (!eventType || !refId) {
      return { status: 'ignored', reason: 'MISSING_EVENT_OR_REF_ID' };
    }
    if (eventId && rememberWebhookEvent(eventId)) {
      return { status: 'already_processed', reason: 'DUPLICATE_EVENT_ID' };
    }

    const flows = await listPendingFlows();
    const flow = flows.find((entry) => String(entry?.data?.trxid || '').trim() === refId);
    if (!flow) {
      return { status: 'not_pending', refId };
    }

    return runWithFlowLock(flow, async () => {
      if (eventType === 'payment.paid') {
        return finalizeLocked(flow, data, { source: 'webhook' });
      }
      if (eventType === 'payment.expired') {
        await expireFlow(flow, { source: 'webhook', reason: 'expired', transaction: data });
        return { status: 'expired', refId };
      }
      if (eventType === 'payment.canceled') {
        await expireFlow(flow, { source: 'webhook', reason: 'canceled', transaction: data });
        return { status: 'canceled', refId };
      }
      if (eventType === 'payment.failed') {
        await expireFlow(flow, { source: 'webhook', reason: 'failed', transaction: data });
        return { status: 'failed', refId };
      }
      return { status: 'ignored', eventType };
    });
  }

  return {
    verifyFlow,
    sweepPending,
    handleWebhookEvent,
    getNextSinceCursor: () => nextSinceCursor,
  };
}

module.exports = {
  shomerchProviderRef,
  createPaymentVerificationService,
};
