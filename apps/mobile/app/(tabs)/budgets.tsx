import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, ScrollView } from 'react-native';
import { LocalTransaction, getRecentConfirmedTransactions } from '../../src/services/transaction-store';
import { useTransactionStore } from '../../src/stores/transaction-store';

export const DEFAULT_CATEGORY_BUDGETS: Record<string, number> = {
  'Food & Dining': 15000,
  Shopping: 10000,
  Transportation: 6000,
};

export interface CategoryBudgetProgress {
  category: string;
  spent: number;
  limit: number;
  overBudget: boolean;
}

export function computeCategoryBudgets(
  transactions: LocalTransaction[],
  limits: Record<string, number> = DEFAULT_CATEGORY_BUDGETS
): CategoryBudgetProgress[] {
  const spentByCategory = new Map<string, number>();

  for (const tx of transactions) {
    if (tx.status !== 'CONFIRMED' || !Number.isFinite(tx.amount) || tx.amount <= 0) {
      continue;
    }
    const category = tx.category?.trim() || 'Miscellaneous';
    spentByCategory.set(category, (spentByCategory.get(category) ?? 0) + tx.amount);
  }

  return Object.entries(limits).map(([category, limit]) => {
    const spent = spentByCategory.get(category) ?? 0;
    return {
      category,
      spent,
      limit,
      overBudget: spent > limit,
    };
  });
}

export default function BudgetsScreen() {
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

  const budgets = computeCategoryBudgets(transactions);

  return (
    <ScrollView style={styles.container}>
      <Text style={styles.title}>Monthly Budgets</Text>
      {budgets.map((item) => (
        <View key={item.category} style={styles.card}>
          <Text style={styles.budgetName}>{item.category}</Text>
          <Text style={[styles.progress, item.overBudget && styles.overBudget]}>
            ₹{item.spent.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} / ₹
            {item.limit.toLocaleString('en-IN')} Spent
          </Text>
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000000', padding: 16 },
  title: { color: '#FFFFFF', fontSize: 22, fontWeight: 'bold', marginBottom: 16 },
  card: { backgroundColor: '#1C1C1E', padding: 16, borderRadius: 12, marginBottom: 12 },
  budgetName: { color: '#FFFFFF', fontSize: 16, fontWeight: '600' },
  progress: { color: '#FF9500', fontSize: 14, fontWeight: 'bold', marginTop: 4 },
  overBudget: { color: '#FF3B30' },
});
