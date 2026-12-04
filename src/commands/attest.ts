import path from 'node:path';
import { attestPackage, renderAttestMarkdown } from '../core/attest';
import { COMMAND_ERROR_CODES } from '../constants/command-error-codes';
import type { CommandResult, ParsedCliOptions } from '../manifest/types';
import { t } from '../i18n';
import { toJsonError, toJsonLine } from '../utils/command-json';
import { writeTextFile } from '../utils/fs';

export async function runAttestCommand(packagePath?: string, options: ParsedCliOptions = {}): Promise<CommandResult> {
  if (!packagePath) {
    if (options.json === true) {
      return {
        exitCode: 1,
        stdout: [toJsonLine('attest', false, { packagePath: null }, [toJsonError(COMMAND_ERROR_CODES.MISSING_ARGUMENT, t('attest.usage'))])],
        stderr: [],
      };
    }
    return { exitCode: 1, stdout: [], stderr: [t('attest.usage')] };
  }

  try {
    const result = await attestPackage(packagePath);
    // 默认非阻塞；--strict 时高风险退出码 2（与 doctor 的“发现严重问题”约定一致）。
    const exitCode = options.strict === true && result.summary.high > 0 ? 2 : 0;

    if (options.json === true) {
      const line = toJsonLine('attest', true, result, []);
      if (options.out) {
        const outPath = path.resolve(options.out);
        await writeTextFile(outPath, `${line}\n`);
        return { exitCode, stdout: [t('attest.written', { path: outPath })], stderr: [] };
      }
      return { exitCode, stdout: [line], stderr: [] };
    }

    const markdown = renderAttestMarkdown(result);
    if (options.out) {
      const outPath = path.resolve(options.out);
      await writeTextFile(outPath, markdown);
      return { exitCode, stdout: [t('attest.written', { path: outPath })], stderr: [] };
    }

    return {
      exitCode,
      stdout: markdown.replace(/\n$/, '').split('\n'),
      stderr: [],
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.json === true) {
      return {
        exitCode: 1,
        stdout: [toJsonLine('attest', false, { packagePath }, [toJsonError(COMMAND_ERROR_CODES.ATTEST_FAILED, message)])],
        stderr: [],
      };
    }
    return { exitCode: 1, stdout: [], stderr: [message] };
  }
}
