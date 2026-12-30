import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, ScrollView } from 'react-native';
import { LocalTransaction, getRecentConfirmedTransactions } from '../../src/services/transaction-store';
import { useTransactionStore } from '../../src/stores/transaction-store';

export interface CategoryBreakdownItem {
  category: string;
  total: number;
  percentage: number;
  count: number;
}

export function computeCategoryBreakdown(transactions: LocalTransaction[]): CategoryBreakdownItem[] {
  const confirmed = transactions.filter(
    (tx) => tx.status === 'CONFIRMED' && Number.isFinite(tx.amount) && tx.amount > 0
  );
  if (confirmed.length === 0) return [];

  const totals = new Map<string, { total: number; count: number }>();
  let grandTotal = 0;

  for (const tx of confirmed) {
    const category = tx.category?.trim() || 'Miscellaneous';
    const current = totals.get(category) ?? { total: 0, count: 0 };
    current.total += tx.amount;
    current.count += 1;
    totals.set(category, current);
    grandTotal += tx.amount;
  }

  return Array.from(totals.entries())
    .map(([category, stats]) => ({
      category,
      total: stats.total,
      count: stats.count,
      percentage: grandTotal > 0 ? Math.round((stats.total / grandTotal) * 100) : 0,
    }))
    .sort((a, b) => b.total - a.total);
}

export default function AnalyticsScreen() {
  const { totalSpend, recentTransactions } = useTransactionStore();
  const [transactions, setTransactions] = useState<LocalTransaction[]>(recentTransactions);

  useEffect(() => {
    let active = true;
    getRecentConfirmedTransactions(1000)
      .then((rows) => {
        if (active) setTransactions(rows);
      })
      .catch(() => {
        if (active) setTransactions(recentTransactions);
      });
    return () => {
      active = false;
    };
  }, [totalSpend, recentTransactions]);

  const breakdown = computeCategoryBreakdown(transactions);

  return (
    <ScrollView style={styles.container}>
      <Text style={styles.title}>Category Breakdown</Text>
      {breakdown.length === 0 ? (
        <View style={styles.card}>
          <Text style={styles.category}>No confirmed expenses yet</Text>
          <Text style={styles.empty}>Confirm transactions in your Inbox to see category analytics.</Text>
        </View>
      ) : (
        breakdown.map((item) => (
          <View key={item.category} style={styles.card}>
            <Text style={styles.category}>{item.category}</Text>
            <Text style={styles.amount}>
              ₹{item.total.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ({item.percentage}%)
            </Text>
          </View>
        ))
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000000', padding: 16 },
  title: { color: '#FFFFFF', fontSize: 22, fontWeight: 'bold', marginBottom: 16 },
  card: { backgroundColor: '#1C1C1E', padding: 16, borderRadius: 12, marginBottom: 12 },
  category: { color: '#FFFFFF', fontSize: 16, fontWeight: '600' },
  amount: { color: '#34C759', fontSize: 14, fontWeight: 'bold', marginTop: 4 },
  empty: { color: '#8E8E93', fontSize: 13, marginTop: 4 },
});
