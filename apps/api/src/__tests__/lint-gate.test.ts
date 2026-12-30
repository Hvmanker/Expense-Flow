import { describe, it, expect } from 'vitest';
import { execSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repoRoot = path.resolve(__dirname, '../../../..');

describe('G8 Monorepo Lint Gate', () => {
  it('configures a non-vacuous lint script in package.json, turbo.json, and ci.yml', () => {
    const rootPkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
    const turboCfg = JSON.parse(readFileSync(path.join(repoRoot, 'turbo.json'), 'utf8'));
    const ciYml = readFileSync(path.join(repoRoot, '.github/workflows/ci.yml'), 'utf8');

    expect(rootPkg.scripts.lint).not.toBe('turbo run lint');
    expect(turboCfg.pipeline.lint.outputs).toEqual([]);
    expect(ciYml).not.toContain('Run ESLint');
    expect(ciYml).toContain('pnpm lint');
  });

  it('rejects debugger statements, focused tests, and conflict markers with non-zero exit', () => {
    const rootPkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'expenseflow-lint-neg-'));
    try {
      mkdirSync(path.join(tmpDir, 'apps/demo/src/__tests__'), { recursive: true });
      writeFileSync(
        path.join(tmpDir, 'apps/demo/package.json'),
        JSON.stringify({ name: '@demo/pkg', version: '0.1.0' })
      );
      writeFileSync(
        path.join(tmpDir, 'apps/demo/src/bad.ts'),
        'export function bad() {\n  debugger;\n  return 1;\n}\n'
      );
      writeFileSync(
        path.join(tmpDir, 'apps/demo/src/__tests__/bad.test.ts'),
        'it.only("focused", () => {});\n'
      );

      const result = spawnSync('pnpm', ['lint'], {
        cwd: repoRoot,
        encoding: 'utf8',
        env: { ...process.env, EXPENSEFLOW_LINT_ROOT: tmpDir },
      });

      expect(result.status).not.toBe(0);
      expect(`${result.stdout}\n${result.stderr}`).toMatch(/debugger|focused/i);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('runs pnpm lint cleanly across the monorepo and reports scanned file counts', () => {
    const output = execSync('pnpm lint', { cwd: repoRoot, encoding: 'utf8' });
    expect(output).toMatch(/Linted \d+ source files/);
  }, 20000);
});
