import path from 'node:path';
import { verifyPackage } from '../core/package-lock';
import { COMMAND_ERROR_CODES } from '../constants/command-error-codes';
import type { CommandErrorCode } from '../constants/command-error-codes';
import type { CommandResult, ParsedCliOptions } from '../manifest/types';
import { t } from '../i18n';
import { toJsonError, toJsonLine } from '../utils/command-json';

export async function runVerifyCommand(packagePath?: string, options: ParsedCliOptions = {}): Promise<CommandResult> {
  if (!packagePath) {
    if (options.json === true) {
      return {
        exitCode: 1,
        stdout: [toJsonLine('verify', false, { packagePath: null }, [toJsonError(COMMAND_ERROR_CODES.MISSING_ARGUMENT, t('verify.usage'))])],
        stderr: [],
      };
    }
    return { exitCode: 1, stdout: [], stderr: [t('verify.usage')] };
  }

  try {
    const result = await verifyPackage(
      packagePath,
      options.strict === true,
      options.signature ? path.resolve(options.signature) : undefined,
    );

    if (options.json === true) {
      return {
        exitCode: result.ok ? 0 : 1,
        stdout: [toJsonLine('verify', result.ok, result, [])],
        stderr: [],
      };
    }

    if (result.ok) {
      const stdout = [t('verify.pass', { count: result.checked })];
      if (result.signature.present && result.signature.valid) {
        stdout.push(t('verify.signaturePass', { fingerprint: result.signature.fingerprint ?? 'unknown' }));
      }
      if (result.extra.length > 0) {
        stdout.push(t('verify.extra', { count: result.extra.length }));
      }
      return { exitCode: 0, stdout, stderr: [] };
    }

    const stderr: string[] = [
      t('verify.fail', { missing: result.missing.length, modified: result.modified.length }),
    ];
    if (result.lockCorrupt) {
      stderr.push(t('verify.lockCorrupt'));
    }
    if (result.signature.present && !result.signature.valid) {
      stderr.push(t('verify.signatureFail', { reason: result.signature.error ?? 'invalid signature' }));
    }
    for (const file of result.missing) {
      stderr.push(`  missing: ${file}`);
    }
    for (const file of result.modified) {
      stderr.push(`  modified: ${file}`);
    }
    if (result.extra.length > 0) {
      stderr.push(t('verify.extra', { count: result.extra.length }));
    }
    return { exitCode: 1, stdout: [], stderr };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.json === true) {
      let code: CommandErrorCode = COMMAND_ERROR_CODES.VERIFY_FAILED;
      if (message.includes('VERIFY_LOCK_MISSING')) {
        code = COMMAND_ERROR_CODES.VERIFY_LOCK_MISSING;
      } else if (message.includes('SIGNATURE_INVALID')) {
        code = COMMAND_ERROR_CODES.SIGNATURE_INVALID;
      }
      return {
        exitCode: 1,
        stdout: [toJsonLine('verify', false, { packagePath }, [toJsonError(code, message)])],
        stderr: [],
      };
    }
    return { exitCode: 1, stdout: [], stderr: [message] };
  }
}
