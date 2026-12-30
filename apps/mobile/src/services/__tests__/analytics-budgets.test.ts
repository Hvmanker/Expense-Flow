import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

vi.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: any) => styles },
}));

vi.mock('expo-sqlite', () => ({
  openDatabaseSync: vi.fn(),
}));

import * as analyticsModule from '../../../app/(tabs)/analytics';
import * as budgetsModule from '../../../app/(tabs)/budgets';
import type { LocalTransaction } from '../transaction-store';

function makeTx(overrides: Partial<LocalTransaction>): LocalTransaction {
  return {
    id: 'tx-1',
    fingerprint: 'fp-1',
    amount: 100,
    currency: 'INR',
    merchant: 'Test',
    bank: 'HDFC',
    payment_method: 'UPI',
    occurred_at: '2026-12-10T10:00:00.000Z',
    category: 'Food & Dining',
    status: 'CONFIRMED',
    sync_status: 'SYNCED',
    created_at: '2026-12-10T10:00:00.000Z',
    updated_at: '2026-12-10T10:00:00.000Z',
    ...overrides,
  };
}

describe('G9 Mobile Analytics & Budgets Data Wiring', () => {
  it('removes hardcoded placeholder spend figures from Analytics and Budgets screens', () => {
    const tabsDir = path.resolve(__dirname, '../../../app/(tabs)');
    const analyticsSrc = readFileSync(path.join(tabsDir, 'analytics.tsx'), 'utf8');
    const budgetsSrc = readFileSync(path.join(tabsDir, 'budgets.tsx'), 'utf8');

    expect(analyticsSrc).not.toContain('14,250');
    expect(analyticsSrc).not.toContain('6,400');
    expect(analyticsSrc).not.toContain('4,200');
    expect(budgetsSrc).not.toContain('14,250');
    expect(budgetsSrc).not.toContain('18,000');
  });

  it('computes category breakdown totals and percentages sorted descending from confirmed transactions', () => {
    const computeCategoryBreakdown = (analyticsModule as any).computeCategoryBreakdown;
    expect(typeof computeCategoryBreakdown).toBe('function');

    const result = computeCategoryBreakdown([
      makeTx({ id: '1', category: 'Food & Dining', amount: 600 }),
      makeTx({ id: '2', category: 'Food & Dining', amount: 150 }),
      makeTx({ id: '3', category: 'Shopping', amount: 250 }),
    ]);

    expect(result).toEqual([
      { category: 'Food & Dining', total: 750, percentage: 75, count: 2 },
      { category: 'Shopping', total: 250, percentage: 25, count: 1 },
    ]);
    expect(computeCategoryBreakdown([])).toEqual([]);
  });

  it('excludes non-CONFIRMED transactions and invalid non-positive amounts from analytics and budgets', () => {
    const computeCategoryBreakdown = (analyticsModule as any).computeCategoryBreakdown;
    const computeCategoryBudgets = (budgetsModule as any).computeCategoryBudgets;
    expect(typeof computeCategoryBreakdown).toBe('function');
    expect(typeof computeCategoryBudgets).toBe('function');

    const txs = [
      makeTx({ id: '1', status: 'PENDING_APPROVAL', category: 'Food & Dining', amount: 500 }),
      makeTx({ id: '2', status: 'IGNORED', category: 'Shopping', amount: 300 }),
      makeTx({ id: '3', status: 'ARCHIVED', category: 'Transportation', amount: 200 }),
      makeTx({ id: '4', status: 'CONFIRMED', category: 'Food & Dining', amount: -50 }),
      makeTx({ id: '5', status: 'CONFIRMED', category: 'Food & Dining', amount: Number.NaN }),
    ];

    expect(computeCategoryBreakdown(txs)).toEqual([]);
    const budgets = computeCategoryBudgets(txs);
    for (const item of budgets) {
      expect(item.spent).toBe(0);
      expect(item.overBudget).toBe(false);
    }
  });

  it('computes category budget progress and flags over-budget categories', () => {
    const computeCategoryBudgets = (budgetsModule as any).computeCategoryBudgets;
    expect(typeof computeCategoryBudgets).toBe('function');

    const budgets = computeCategoryBudgets(
      [
        makeTx({ id: '1', category: 'Food & Dining', amount: 1200 }),
        makeTx({ id: '2', category: 'Shopping', amount: 300 }),
      ],
      { 'Food & Dining': 1000, Shopping: 500 }
    );

    expect(budgets).toEqual([
      { category: 'Food & Dining', spent: 1200, limit: 1000, overBudget: true },
      { category: 'Shopping', spent: 300, limit: 500, overBudget: false },
    ]);
  });
});
