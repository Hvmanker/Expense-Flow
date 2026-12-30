'use client';

import React, { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { createWebAuthClient, saveWebSession } from '../../../lib/auth';

function VerifyMagicLinkContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const attemptedKeyRef = useRef<string | null>(null);
  const [status, setStatus] = useState<'verifying' | 'success' | 'error'>('verifying');
  const [message, setMessage] = useState('Verifying your sign-in link...');

  useEffect(() => {
    const email = searchParams.get('email') || '';
    const token = searchParams.get('token') || searchParams.get('code') || '';

    if (!email || !token) {
      setStatus('error');
      setMessage('Missing email or verification token in magic link.');
      return;
    }

    const attemptKey = `${email}:${token}`;
    if (attemptedKeyRef.current === attemptKey) {
      return;
    }
    attemptedKeyRef.current = attemptKey;

    const client = createWebAuthClient();
    client
      .verifyCode(email, token)
      .then((session) => {
        saveWebSession(session);
        setStatus('success');
        setMessage('Signed in successfully. Redirecting to dashboard...');
        router.replace('/');
      })
      .catch((err: any) => {
        setStatus('error');
        setMessage(err?.message || 'Verification link is invalid or has expired.');
      });
  }, [router, searchParams]);

  return (
    <main style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
      <section
        aria-live="polite"
        style={{
          width: '100%',
          maxWidth: 440,
          backgroundColor: '#1C1C1E',
          borderRadius: 16,
          padding: 32,
          border: '1px solid #2C2C2E',
        }}
      >
        <h1 style={{ fontSize: 24, fontWeight: 700, marginTop: 0, marginBottom: 12 }}>ExpenseFlow Verification</h1>
        <p
          style={{
            color: status === 'error' ? '#FF3B30' : status === 'success' ? '#34C759' : '#8E8E93',
            marginBottom: 24,
            lineHeight: 1.5,
          }}
        >
          {message}
        </p>
        <Link
          href="/"
          style={{
            display: 'inline-block',
            backgroundColor: '#007AFF',
            color: '#FFFFFF',
            textDecoration: 'none',
            padding: '10px 18px',
            borderRadius: 8,
            fontWeight: 600,
          }}
        >
          Back to Dashboard
        </Link>
      </section>
    </main>
  );
}

export default function VerifyMagicLinkPage() {
  return (
    <Suspense
      fallback={
        <main style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
          <p style={{ color: '#8E8E93' }}>Loading verification...</p>
        </main>
      }
    >
      <VerifyMagicLinkContent />
    </Suspense>
  );
}
