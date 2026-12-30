'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { TransactionStatus } from '@expenseflow/shared-types';
import {
  AnalyticsSummary,
  EditableTransactionFields,
  PendingTransaction,
  SyncHealthStatus,
  WebAuthSession,
  clearWebSession,
  createWebAuthClient,
  formatCurrencyAmount,
  loadWebSession,
  saveWebSession,
} from '../lib/auth';

export default function WebDashboardHome() {
  const client = useMemo(() => createWebAuthClient(), []);
  const [session, setSession] = useState<WebAuthSession | null>(null);
  const [sessionReady, setSessionReady] = useState(false);

  const [emailInput, setEmailInput] = useState('');
  const [otpInput, setOtpInput] = useState('');
  const [otpSentTo, setOtpSentTo] = useState<string | null>(null);
  const [devOtpHint, setDevOtpHint] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authStatus, setAuthStatus] = useState<string | null>(null);

  const [data, setData] = useState<AnalyticsSummary | null>(null);
  const [pendingTransactions, setPendingTransactions] = useState<PendingTransaction[]>([]);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [syncHealth, setSyncHealth] = useState<SyncHealthStatus | null>(null);
  const [syncHealthError, setSyncHealthError] = useState<string | null>(null);
  const [loadingMetrics, setLoadingMetrics] = useState(false);
  const [metricsError, setMetricsError] = useState<string | null>(null);
  const [busyTxIds, setBusyTxIds] = useState<Record<string, boolean>>({});
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [archiveNotice, setArchiveNotice] = useState<string | null>(null);
  const [editingTxId, setEditingTxId] = useState<string | null>(null);
  const [editCategory, setEditCategory] = useState('');
  const [editPurpose, setEditPurpose] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [deviceTokenInput, setDeviceTokenInput] = useState('');
  const [deviceNameInput, setDeviceNameInput] = useState('');
  const [registeringDevice, setRegisteringDevice] = useState(false);
  const [deviceTokenError, setDeviceTokenError] = useState<string | null>(null);
  const [issuedDeviceToken, setIssuedDeviceToken] = useState<string | null>(null);

  const loadSummary = useCallback(
    async (activeSession: WebAuthSession) => {
      setLoadingMetrics(true);
      setMetricsError(null);
      setSyncHealthError(null);
      try {
        const [summaryResult, inboxResult, statusResult] = await Promise.allSettled([
          client.fetchAnalyticsSummary(activeSession.token),
          client.pullInbox(activeSession.token),
          client.fetchSyncStatus(activeSession.token),
        ]);

        const unauthorizedHit = [summaryResult, inboxResult, statusResult].some(
          (res) => res.status === 'rejected' && res.reason?.message === 'UNAUTHORIZED'
        );
        if (unauthorizedHit) {
          clearWebSession();
          setSession(null);
          setData(null);
          setPendingTransactions([]);
          setLastSyncedAt(null);
          setSyncHealth(null);
          setSyncHealthError(null);
          setAuthError('Your session expired. Please sign in again.');
          return;
        }

        if (summaryResult.status === 'fulfilled') {
          setData(summaryResult.value);
        } else {
          setMetricsError(summaryResult.reason?.message || 'Failed to load analytics summary.');
        }

        if (inboxResult.status === 'fulfilled') {
          setPendingTransactions(inboxResult.value.pendingTransactions);
          setLastSyncedAt(inboxResult.value.timestamp || null);
        } else if (summaryResult.status === 'fulfilled') {
          setMetricsError(inboxResult.reason?.message || 'Failed to load pending inbox.');
        }

        if (statusResult.status === 'fulfilled') {
          setSyncHealth(statusResult.value);
        } else {
          setSyncHealth(null);
          setSyncHealthError(statusResult.reason?.message || 'Unable to reach sync status endpoint.');
        }
      } finally {
        setLoadingMetrics(false);
      }
    },
    [client]
  );

  useEffect(() => {
    const existing = loadWebSession();
    setSession(existing);
    setSessionReady(true);
    if (existing) {
      void loadSummary(existing);
    }
  }, [loadSummary]);

  const handleRequestOtp = async (event: React.FormEvent) => {
    event.preventDefault();
    setAuthError(null);
    setAuthStatus(null);
    setDevOtpHint(null);
    setAuthBusy(true);
    try {
      const normalized = emailInput.trim();
      const result = await client.requestOtp(normalized);
      setOtpSentTo(normalized);
      setAuthStatus(result.message || 'Verification code sent to your email.');
      if (result.devOtp) {
        setDevOtpHint(result.devOtp);
      }
    } catch (err: any) {
      setAuthError(err?.message || 'Failed to send verification code.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleVerifyOtp = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!otpSentTo) return;
    setAuthError(null);
    setAuthStatus(null);
    setAuthBusy(true);
    try {
      const nextSession = await client.verifyCode(otpSentTo, otpInput);
      saveWebSession(nextSession);
      setSession(nextSession);
      setOtpInput('');
      setOtpSentTo(null);
      setDevOtpHint(null);
      await loadSummary(nextSession);
    } catch (err: any) {
      setAuthError(err?.message || 'Failed to verify code.');
    } finally {
      setAuthBusy(false);
    }
  };

  const runInboxSyncAction = async (
    tx: PendingTransaction,
    executor: () => Promise<{ synced: boolean; queueId: string; syncedIds: string[]; error?: string }>,
    options: { closeEditorOnConfirm?: boolean; archivedOnConfirm?: boolean } = {}
  ) => {
    if (!session) return;
    setBusyTxIds((prev) => ({ ...prev, [tx.id]: true }));
    setArchiveNotice(null);
    setRowErrors((prev) => {
      const next = { ...prev };
      delete next[tx.id];
      return next;
    });

    try {
      const result = await executor();
      if (result.synced && result.syncedIds.includes(result.queueId)) {
        if (options.closeEditorOnConfirm) {
          setEditingTxId(null);
        }
        if (options.archivedOnConfirm) {
          const archivedStatus: TransactionStatus = 'ARCHIVED';
          setArchiveNotice(`Marked "${tx.merchant}" as ${archivedStatus}.`);
        }
        setPendingTransactions((prev) => prev.filter((item) => item.id !== tx.id));
        await loadSummary(session);
      } else {
        setRowErrors((prev) => ({
          ...prev,
          [tx.id]: result.error || 'Transaction update was not confirmed by server.',
        }));
      }
    } catch (err: any) {
      if (err?.message === 'UNAUTHORIZED') {
        clearWebSession();
        setSession(null);
        setData(null);
        setPendingTransactions([]);
        setLastSyncedAt(null);
        setSyncHealth(null);
        setSyncHealthError(null);
        setBusyTxIds({});
        setRowErrors({});
        setArchiveNotice(null);
        setEditingTxId(null);
        setAuthError('Your session expired. Please sign in again.');
      } else {
        setRowErrors((prev) => ({
          ...prev,
          [tx.id]: err?.message || 'Failed to push transaction update.',
        }));
      }
    } finally {
      setBusyTxIds((prev) => {
        const next = { ...prev };
        delete next[tx.id];
        return next;
      });
    }
  };

  const submitInboxUpdate = async (
    tx: PendingTransaction,
    updates: EditableTransactionFields,
    closeEditorOnConfirm = false
  ) => {
    if (!session) return;
    await runInboxSyncAction(
      tx,
      () => client.pushTransactionUpdate(session.token, tx, updates),
      { closeEditorOnConfirm }
    );
  };

  const handleArchiveTransaction = async (tx: PendingTransaction) => {
    if (!session) return;
    await runInboxSyncAction(
      tx,
      () => client.archiveTransaction(session.token, tx),
      { closeEditorOnConfirm: editingTxId === tx.id, archivedOnConfirm: true }
    );
  };

  const handleInboxDecision = async (
    tx: PendingTransaction,
    nextStatus: Extract<TransactionStatus, 'CONFIRMED' | 'IGNORED'>
  ) => {
    await submitInboxUpdate(tx, { status: nextStatus });
  };

  const handleStartEdit = (tx: PendingTransaction) => {
    setEditingTxId(tx.id);
    setEditCategory(tx.category || tx.aiSuggestion?.category || '');
    setEditPurpose(tx.purpose || tx.aiSuggestion?.purpose || '');
    setEditNotes(tx.notes || '');
  };

  const handleSaveEdit = async (event: React.FormEvent, tx: PendingTransaction) => {
    event.preventDefault();
    await submitInboxUpdate(
      tx,
      {
        category: editCategory,
        purpose: editPurpose,
        notes: editNotes,
        status: 'CONFIRMED',
      },
      true
    );
  };

  const handleRegisterDeviceToken = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!session) return;
    setDeviceTokenError(null);
    setIssuedDeviceToken(null);
    setRegisteringDevice(true);
    try {
      const res = await client.registerDeviceToken(session.token, {
        deviceToken: deviceTokenInput,
        ...(deviceNameInput.trim() ? { deviceName: deviceNameInput } : {}),
      });
      setIssuedDeviceToken(res.deviceToken);
      setDeviceTokenInput('');
      setDeviceNameInput('');
    } catch (err: any) {
      if (err?.message === 'UNAUTHORIZED') {
        clearWebSession();
        setSession(null);
        setData(null);
        setPendingTransactions([]);
        setLastSyncedAt(null);
        setSyncHealth(null);
        setSyncHealthError(null);
        setBusyTxIds({});
        setRowErrors({});
        setEditingTxId(null);
        setIssuedDeviceToken(null);
        setDeviceTokenError(null);
        setAuthError('Your session expired. Please sign in again.');
      } else {
        setDeviceTokenError(err?.message || 'Failed to register device token.');
      }
    } finally {
      setRegisteringDevice(false);
    }
  };

  const handleSignOut = () => {
    clearWebSession();
    setSession(null);
    setData(null);
    setPendingTransactions([]);
    setLastSyncedAt(null);
    setSyncHealth(null);
    setSyncHealthError(null);
    setBusyTxIds({});
    setRowErrors({});
    setArchiveNotice(null);
    setEditingTxId(null);
    setDeviceTokenInput('');
    setDeviceNameInput('');
    setDeviceTokenError(null);
    setIssuedDeviceToken(null);
    setOtpInput('');
    setOtpSentTo(null);
    setDevOtpHint(null);
    setAuthError(null);
    setAuthStatus(null);
    setMetricsError(null);
  };

  if (!sessionReady) {
    return (
      <main style={{ padding: 40, maxWidth: 1200, margin: '0 auto' }}>
        <p style={{ color: '#8E8E93' }}>Restoring session...</p>
      </main>
    );
  }

  if (!session) {
    return (
      <main style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        <section
          style={{
            width: '100%',
            maxWidth: 440,
            backgroundColor: '#1C1C1E',
            padding: 32,
            borderRadius: 16,
            border: '1px solid #2C2C2E',
          }}
        >
          <h1 style={{ fontSize: 28, fontWeight: 700, marginTop: 0, marginBottom: 8 }}>ExpenseFlow AI</h1>
          <p style={{ color: '#8E8E93', marginTop: 0, marginBottom: 16 }}>
            Sign in with your email OTP or magic link to view your analytics dashboard.
          </p>
          <div
            aria-label="Sync Health Banner"
            style={{
              color: '#8E8E93',
              backgroundColor: '#121214',
              border: '1px solid #2C2C2E',
              borderRadius: 8,
              padding: '10px 12px',
              fontSize: 13,
              marginBottom: 20,
            }}
          >
            <div>Sync Status: Signed out — sign in to inspect server sync health.</div>
            <div style={{ marginTop: 4 }}>Settings & Device Tokens: Sign in required to register device tokens.</div>
          </div>

          {authError && (
            <p role="alert" style={{ color: '#FF3B30', backgroundColor: '#2C1215', padding: 12, borderRadius: 8, marginBottom: 16 }}>
              {authError}
            </p>
          )}
          {authStatus && (
            <p aria-live="polite" style={{ color: '#34C759', backgroundColor: '#102A19', padding: 12, borderRadius: 8, marginBottom: 16 }}>
              {authStatus}
            </p>
          )}
          {devOtpHint && (
            <p style={{ color: '#FF9500', fontSize: 13, marginBottom: 16 }}>
              Development OTP: <strong>{devOtpHint}</strong>
            </p>
          )}

          {!otpSentTo ? (
            <form onSubmit={handleRequestOtp}>
              <label htmlFor="email-input" style={{ display: 'block', fontSize: 13, color: '#8E8E93', marginBottom: 8 }}>
                Email Address
              </label>
              <input
                id="email-input"
                type="email"
                required
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
                placeholder="you@example.com"
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  padding: '12px 14px',
                  borderRadius: 8,
                  border: '1px solid #3A3A3C',
                  backgroundColor: '#000000',
                  color: '#FFFFFF',
                  marginBottom: 16,
                }}
              />
              <button
                type="submit"
                disabled={authBusy}
                style={{
                  width: '100%',
                  padding: '12px 16px',
                  borderRadius: 8,
                  border: 'none',
                  backgroundColor: '#007AFF',
                  color: '#FFFFFF',
                  fontWeight: 600,
                  cursor: authBusy ? 'wait' : 'pointer',
                }}
              >
                {authBusy ? 'Sending Code...' : 'Send Verification Code'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleVerifyOtp}>
              <p style={{ fontSize: 13, color: '#8E8E93', marginTop: 0, marginBottom: 12 }}>
                Enter the 6-digit code sent to <strong>{otpSentTo}</strong>.
              </p>
              <label htmlFor="otp-input" style={{ display: 'block', fontSize: 13, color: '#8E8E93', marginBottom: 8 }}>
                Verification Code
              </label>
              <input
                id="otp-input"
                type="text"
                inputMode="numeric"
                required
                value={otpInput}
                onChange={(e) => setOtpInput(e.target.value)}
                placeholder="123456"
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  padding: '12px 14px',
                  borderRadius: 8,
                  border: '1px solid #3A3A3C',
                  backgroundColor: '#000000',
                  color: '#FFFFFF',
                  marginBottom: 16,
                }}
              />
              <div style={{ display: 'flex', gap: 10 }}>
                <button
                  type="submit"
                  disabled={authBusy}
                  style={{
                    flex: 1,
                    padding: '12px 16px',
                    borderRadius: 8,
                    border: 'none',
                    backgroundColor: '#007AFF',
                    color: '#FFFFFF',
                    fontWeight: 600,
                    cursor: authBusy ? 'wait' : 'pointer',
                  }}
                >
                  {authBusy ? 'Verifying...' : 'Verify & Sign In'}
                </button>
                <button
                  type="button"
                  disabled={authBusy}
                  onClick={() => {
                    setOtpSentTo(null);
                    setOtpInput('');
                    setDevOtpHint(null);
                    setAuthError(null);
                    setAuthStatus(null);
                  }}
                  style={{
                    padding: '12px 16px',
                    borderRadius: 8,
                    border: '1px solid #3A3A3C',
                    backgroundColor: 'transparent',
                    color: '#FFFFFF',
                    cursor: 'pointer',
                  }}
                >
                  Change Email
                </button>
              </div>
            </form>
          )}
        </section>
      </main>
    );
  }

  return (
    <div style={{ padding: 40, maxWidth: 1200, margin: '0 auto' }}>
      <header
        style={{
          marginBottom: 40,
          borderBottom: '1px solid #2C2C2E',
          paddingBottom: 20,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 16,
          flexWrap: 'wrap',
        }}
      >
        <div>
          <h1 style={{ fontSize: 32, fontWeight: 700, margin: 0 }}>ExpenseFlow AI Dashboard</h1>
          <p style={{ color: '#8E8E93', marginTop: 8, marginBottom: 0 }}>
            Authenticated Session: {session.user.email} (RBAC Scoped)
          </p>
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          <button
            type="button"
            disabled={loadingMetrics}
            onClick={() => void loadSummary(session)}
            style={{
              padding: '10px 16px',
              borderRadius: 8,
              border: '1px solid #3A3A3C',
              backgroundColor: '#1C1C1E',
              color: '#FFFFFF',
              cursor: loadingMetrics ? 'wait' : 'pointer',
            }}
          >
            {loadingMetrics ? 'Refreshing...' : 'Refresh'}
          </button>
          <button
            type="button"
            onClick={handleSignOut}
            style={{
              padding: '10px 16px',
              borderRadius: 8,
              border: 'none',
              backgroundColor: '#2C2C2E',
              color: '#FF3B30',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Sign Out
          </button>
        </div>
      </header>

      <section
        aria-label="Sync Health Banner"
        style={{
          marginBottom: 24,
          padding: '12px 16px',
          borderRadius: 12,
          border: `1px solid ${syncHealthError ? '#FF3B30' : '#2C2C2E'}`,
          backgroundColor: syncHealthError ? '#2C1215' : '#1C1C1E',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ fontSize: 13, fontWeight: 600, color: syncHealthError ? '#FF3B30' : '#34C759' }}>
          {syncHealthError
            ? `Sync Health: Unavailable (${syncHealthError})`
            : syncHealth
              ? `Sync Health: ${syncHealth.lastSyncStatus} • ${syncHealth.totalTransactions} Total Transactions`
              : loadingMetrics
                ? 'Sync Health: Checking status...'
                : 'Sync Health: Pending initial check'}
        </div>
        {syncHealth?.serverTimestamp && !syncHealthError && (
          <div style={{ fontSize: 12, color: '#8E8E93' }}>
            Server clock: {new Date(syncHealth.serverTimestamp).toLocaleString('en-IN')}
          </div>
        )}
      </section>

      {metricsError && (
        <p role="alert" style={{ color: '#FF3B30', backgroundColor: '#2C1215', padding: 12, borderRadius: 8, marginBottom: 24 }}>
          {metricsError}
        </p>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 20, marginBottom: 40 }}>
        <div style={{ backgroundColor: '#1C1C1E', padding: 24, borderRadius: 16 }}>
          <div style={{ color: '#8E8E93', fontSize: 13, textTransform: 'uppercase' }}>Monthly Total Spend</div>
          <div style={{ fontSize: 32, fontWeight: 800, margin: '8px 0' }}>
            {loadingMetrics ? '...' : formatCurrencyAmount(data?.totalSpend || 0, session.user.currency)}
          </div>
          <div style={{ color: '#34C759', fontSize: 13, fontWeight: 600 }}>
            {loadingMetrics ? 'Loading...' : `↑ ${data?.confirmedCount || 0} Confirmed Payments`}
          </div>
        </div>

        <div style={{ backgroundColor: '#1C1C1E', padding: 24, borderRadius: 16 }}>
          <div style={{ color: '#8E8E93', fontSize: 13, textTransform: 'uppercase' }}>Pending Inbox Items</div>
          <div style={{ fontSize: 32, fontWeight: 800, margin: '8px 0', color: '#FF9500' }}>
            {loadingMetrics ? '...' : `${pendingTransactions.length} Transactions`}
          </div>
          <div style={{ color: '#007AFF', fontSize: 13, fontWeight: 600 }}>Synced Pending Approval Queue</div>
        </div>

        <div style={{ backgroundColor: '#1C1C1E', padding: 24, borderRadius: 16 }}>
          <div style={{ color: '#8E8E93', fontSize: 13, textTransform: 'uppercase' }}>AI Confidence Average</div>
          <div style={{ fontSize: 32, fontWeight: 800, margin: '8px 0', color: '#34C759' }}>
            {loadingMetrics ? '...' : `${data?.avgConfidence ?? 0}%`}
          </div>
          <div style={{ color: '#8E8E93', fontSize: 13 }}>Ollama Qwen2.5:14B Local Model</div>
        </div>
      </div>

      <section
        aria-label="Pending Approval Inbox"
        style={{
          backgroundColor: '#1C1C1E',
          borderRadius: 16,
          padding: 24,
          border: '1px solid #2C2C2E',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
            marginBottom: 16,
          }}
        >
          <div>
            <h2 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>
              Pending Approval Inbox ({loadingMetrics ? '...' : pendingTransactions.length})
            </h2>
            <p style={{ color: '#8E8E93', fontSize: 13, margin: '4px 0 0' }}>
              {lastSyncedAt ? `Last synced: ${new Date(lastSyncedAt).toLocaleString('en-IN')}` : 'Loaded via /api/v1/sync/pull'}
            </p>
          </div>
        </div>

        {archiveNotice && (
          <p
            aria-live="polite"
            style={{
              color: '#34C759',
              backgroundColor: '#102A19',
              padding: '10px 12px',
              borderRadius: 8,
              marginBottom: 16,
              fontSize: 13,
            }}
          >
            {archiveNotice}
          </p>
        )}

        {loadingMetrics ? (
          <p style={{ color: '#8E8E93', margin: 0 }}>Loading pending transactions...</p>
        ) : pendingTransactions.length === 0 ? (
          <p style={{ color: '#8E8E93', margin: 0 }}>No pending transactions waiting for approval.</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {pendingTransactions.map((tx) => {
              const suggestedCategory = tx.category || tx.aiSuggestion?.category || 'Uncategorized';
              const confidencePct =
                typeof tx.aiConfidence === 'number'
                  ? `${Math.round(tx.aiConfidence * 100)}%`
                  : typeof tx.aiSuggestion?.confidence === 'number'
                    ? `${Math.round(tx.aiSuggestion.confidence * 100)}%`
                    : null;

              const isRowBusy = Boolean(busyTxIds[tx.id]);
              const isEditing = editingTxId === tx.id;
              const rowError = rowErrors[tx.id];

              return (
                <article
                  key={tx.id}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                    padding: 16,
                    borderRadius: 12,
                    backgroundColor: '#121214',
                    border: '1px solid #2C2C2E',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 16,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 16, fontWeight: 600 }}>{tx.merchant}</div>
                      <div style={{ color: '#8E8E93', fontSize: 13, marginTop: 4 }}>
                        {tx.bank} • {tx.paymentMethod} • {new Date(tx.occurredAt).toLocaleDateString('en-IN')}
                      </div>
                      <div style={{ color: '#007AFF', fontSize: 13, marginTop: 4 }}>
                        Category: {suggestedCategory}
                        {confidencePct ? ` (${confidencePct} AI confidence)` : ''}
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
                      <div style={{ textAlign: 'right' }}>
                        <div style={{ fontSize: 18, fontWeight: 700 }}>
                          {formatCurrencyAmount(tx.amount, session.user.currency, tx.currency)}
                        </div>
                        <span
                          style={{
                            display: 'inline-block',
                            marginTop: 6,
                            fontSize: 11,
                            fontWeight: 600,
                            padding: '3px 8px',
                            borderRadius: 999,
                            backgroundColor: '#2C2208',
                            color: '#FF9500',
                          }}
                        >
                          {tx.status}
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button
                          type="button"
                          disabled={isRowBusy}
                          onClick={() => void handleInboxDecision(tx, 'CONFIRMED')}
                          style={{
                            padding: '8px 14px',
                            borderRadius: 8,
                            border: 'none',
                            backgroundColor: '#34C759',
                            color: '#000000',
                            fontWeight: 600,
                            cursor: isRowBusy ? 'wait' : 'pointer',
                            opacity: isRowBusy ? 0.6 : 1,
                          }}
                        >
                          {isRowBusy ? 'Saving...' : 'Approve'}
                        </button>
                        <button
                          type="button"
                          disabled={isRowBusy}
                          onClick={() => handleStartEdit(tx)}
                          style={{
                            padding: '8px 14px',
                            borderRadius: 8,
                            border: '1px solid #007AFF',
                            backgroundColor: 'transparent',
                            color: '#007AFF',
                            fontWeight: 600,
                            cursor: isRowBusy ? 'wait' : 'pointer',
                            opacity: isRowBusy ? 0.6 : 1,
                          }}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          disabled={isRowBusy}
                          onClick={() => void handleInboxDecision(tx, 'IGNORED')}
                          style={{
                            padding: '8px 14px',
                            borderRadius: 8,
                            border: '1px solid #3A3A3C',
                            backgroundColor: 'transparent',
                            color: '#FFFFFF',
                            fontWeight: 600,
                            cursor: isRowBusy ? 'wait' : 'pointer',
                            opacity: isRowBusy ? 0.6 : 1,
                          }}
                        >
                          Ignore
                        </button>
                        <button
                          type="button"
                          disabled={isRowBusy}
                          onClick={() => void handleArchiveTransaction(tx)}
                          style={{
                            padding: '8px 14px',
                            borderRadius: 8,
                            border: '1px solid #FF3B30',
                            backgroundColor: 'transparent',
                            color: '#FF3B30',
                            fontWeight: 600,
                            cursor: isRowBusy ? 'wait' : 'pointer',
                            opacity: isRowBusy ? 0.6 : 1,
                          }}
                        >
                          Archive
                        </button>
                      </div>
                    </div>
                  </div>
                  {isEditing && (
                    <form
                      onSubmit={(event) => void handleSaveEdit(event, tx)}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                        gap: 12,
                        paddingTop: 12,
                        borderTop: '1px solid #2C2C2E',
                      }}
                    >
                      <div>
                        <label
                          htmlFor={`edit-category-${tx.id}`}
                          style={{ display: 'block', fontSize: 12, color: '#8E8E93', marginBottom: 4 }}
                        >
                          Category
                        </label>
                        <input
                          id={`edit-category-${tx.id}`}
                          type="text"
                          value={editCategory}
                          disabled={isRowBusy}
                          onChange={(e) => setEditCategory(e.target.value)}
                          placeholder="Food & Dining"
                          style={{
                            width: '100%',
                            boxSizing: 'border-box',
                            padding: '8px 10px',
                            borderRadius: 8,
                            border: '1px solid #3A3A3C',
                            backgroundColor: '#000000',
                            color: '#FFFFFF',
                          }}
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={`edit-purpose-${tx.id}`}
                          style={{ display: 'block', fontSize: 12, color: '#8E8E93', marginBottom: 4 }}
                        >
                          Purpose
                        </label>
                        <input
                          id={`edit-purpose-${tx.id}`}
                          type="text"
                          value={editPurpose}
                          disabled={isRowBusy}
                          onChange={(e) => setEditPurpose(e.target.value)}
                          placeholder="Team lunch"
                          style={{
                            width: '100%',
                            boxSizing: 'border-box',
                            padding: '8px 10px',
                            borderRadius: 8,
                            border: '1px solid #3A3A3C',
                            backgroundColor: '#000000',
                            color: '#FFFFFF',
                          }}
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={`edit-notes-${tx.id}`}
                          style={{ display: 'block', fontSize: 12, color: '#8E8E93', marginBottom: 4 }}
                        >
                          Notes
                        </label>
                        <input
                          id={`edit-notes-${tx.id}`}
                          type="text"
                          value={editNotes}
                          disabled={isRowBusy}
                          onChange={(e) => setEditNotes(e.target.value)}
                          placeholder="Optional receipt notes"
                          style={{
                            width: '100%',
                            boxSizing: 'border-box',
                            padding: '8px 10px',
                            borderRadius: 8,
                            border: '1px solid #3A3A3C',
                            backgroundColor: '#000000',
                            color: '#FFFFFF',
                          }}
                        />
                      </div>
                      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8 }}>
                        <button
                          type="submit"
                          disabled={isRowBusy}
                          style={{
                            padding: '8px 14px',
                            borderRadius: 8,
                            border: 'none',
                            backgroundColor: '#007AFF',
                            color: '#FFFFFF',
                            fontWeight: 600,
                            cursor: isRowBusy ? 'wait' : 'pointer',
                            opacity: isRowBusy ? 0.6 : 1,
                          }}
                        >
                          {isRowBusy ? 'Saving...' : 'Save & Approve'}
                        </button>
                        <button
                          type="button"
                          disabled={isRowBusy}
                          onClick={() => setEditingTxId(null)}
                          style={{
                            padding: '8px 14px',
                            borderRadius: 8,
                            border: '1px solid #3A3A3C',
                            backgroundColor: 'transparent',
                            color: '#FFFFFF',
                            cursor: isRowBusy ? 'wait' : 'pointer',
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  )}
                  {rowError && (
                    <p
                      role="alert"
                      style={{
                        color: '#FF3B30',
                        backgroundColor: '#2C1215',
                        padding: '8px 12px',
                        borderRadius: 8,
                        margin: 0,
                        fontSize: 13,
                      }}
                    >
                      {rowError}
                    </p>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section
        aria-label="Device Token Settings"
        style={{
          marginTop: 24,
          backgroundColor: '#1C1C1E',
          borderRadius: 16,
          padding: 24,
          border: '1px solid #2C2C2E',
        }}
      >
        <h2 style={{ fontSize: 20, fontWeight: 700, marginTop: 0, marginBottom: 6 }}>
          Device Token Settings
        </h2>
        <p style={{ color: '#8E8E93', fontSize: 13, marginTop: 0, marginBottom: 16 }}>
          Register an Apple Shortcuts ingestion token via POST /api/v1/auth/device-token. Issued tokens are shown once in memory and never persisted in localStorage.
        </p>

        {deviceTokenError && (
          <p role="alert" style={{ color: '#FF3B30', backgroundColor: '#2C1215', padding: 12, borderRadius: 8, marginBottom: 16 }}>
            {deviceTokenError}
          </p>
        )}

        {issuedDeviceToken && (
          <div
            aria-live="polite"
            style={{
              backgroundColor: '#102A19',
              border: '1px solid #34C759',
              borderRadius: 8,
              padding: 12,
              marginBottom: 16,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
              flexWrap: 'wrap',
            }}
          >
            <div style={{ color: '#34C759', fontSize: 13 }}>
              Registered token (shown once): <code>{issuedDeviceToken}</code>
            </div>
            <button
              type="button"
              onClick={() => setIssuedDeviceToken(null)}
              style={{
                padding: '6px 12px',
                borderRadius: 6,
                border: '1px solid #34C759',
                backgroundColor: 'transparent',
                color: '#34C759',
                cursor: 'pointer',
                fontSize: 12,
                fontWeight: 600,
              }}
            >
              Dismiss
            </button>
          </div>
        )}

        <form
          onSubmit={(event) => void handleRegisterDeviceToken(event)}
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
            gap: 12,
            alignItems: 'end',
          }}
        >
          <div>
            <label htmlFor="device-token-input" style={{ display: 'block', fontSize: 12, color: '#8E8E93', marginBottom: 4 }}>
              Device Token (min 8 chars)
            </label>
            <input
              id="device-token-input"
              type="text"
              required
              minLength={8}
              maxLength={256}
              disabled={registeringDevice}
              value={deviceTokenInput}
              onChange={(e) => setDeviceTokenInput(e.target.value)}
              placeholder="shortcut-device-token-123"
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: '10px 12px',
                borderRadius: 8,
                border: '1px solid #3A3A3C',
                backgroundColor: '#000000',
                color: '#FFFFFF',
              }}
            />
          </div>
          <div>
            <label htmlFor="device-name-input" style={{ display: 'block', fontSize: 12, color: '#8E8E93', marginBottom: 4 }}>
              Device Name (optional, default iPhone)
            </label>
            <input
              id="device-name-input"
              type="text"
              maxLength={100}
              disabled={registeringDevice}
              value={deviceNameInput}
              onChange={(e) => setDeviceNameInput(e.target.value)}
              placeholder="iPhone"
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: '10px 12px',
                borderRadius: 8,
                border: '1px solid #3A3A3C',
                backgroundColor: '#000000',
                color: '#FFFFFF',
              }}
            />
          </div>
          <div>
            <button
              type="submit"
              disabled={registeringDevice}
              style={{
                padding: '10px 18px',
                borderRadius: 8,
                border: 'none',
                backgroundColor: '#007AFF',
                color: '#FFFFFF',
                fontWeight: 600,
                cursor: registeringDevice ? 'wait' : 'pointer',
                opacity: registeringDevice ? 0.6 : 1,
              }}
            >
              {registeringDevice ? 'Registering...' : 'Register Device Token'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
