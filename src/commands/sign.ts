import path from 'node:path';
import { signPackage } from '../core/package-sign';
import { COMMAND_ERROR_CODES } from '../constants/command-error-codes';
import type { CommandErrorCode } from '../constants/command-error-codes';
import type { CommandResult, ParsedCliOptions } from '../manifest/types';
import { t } from '../i18n';
import { toJsonError, toJsonLine } from '../utils/command-json';

export async function runSignCommand(packagePath?: string, options: ParsedCliOptions = {}): Promise<CommandResult> {
  if (!packagePath) {
    if (options.json === true) {
      return {
        exitCode: 1,
        stdout: [toJsonLine('sign', false, { packagePath: null }, [toJsonError(COMMAND_ERROR_CODES.MISSING_ARGUMENT, t('sign.usage'))])],
        stderr: [],
      };
    }
    return { exitCode: 1, stdout: [], stderr: [t('sign.usage')] };
  }

  try {
    const result = await signPackage(packagePath, {
      keyPath: options.key ? path.resolve(options.key) : undefined,
      signaturePath: options.out ? path.resolve(options.out) : undefined,
    });

    if (options.json === true) {
      return {
        exitCode: 0,
        stdout: [toJsonLine('sign', true, { packagePath, ...result }, [])],
        stderr: [],
      };
    }

    return {
      exitCode: 0,
      stdout: [
        t('sign.complete', { path: result.signaturePath }),
        t('sign.fingerprint', { fingerprint: result.fingerprint }),
      ],
      stderr: [],
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.json === true) {
      let code: CommandErrorCode = COMMAND_ERROR_CODES.SIGN_FAILED;
      if (message.includes('SIGN_KEY_MISSING')) {
        code = COMMAND_ERROR_CODES.SIGN_KEY_MISSING;
      } else if (message.includes('VERIFY_LOCK_MISSING')) {
        code = COMMAND_ERROR_CODES.VERIFY_LOCK_MISSING;
      }
      return {
        exitCode: 1,
        stdout: [toJsonLine('sign', false, { packagePath }, [toJsonError(code, message)])],
        stderr: [],
      };
    }
    return { exitCode: 1, stdout: [], stderr: [message] };
  }
}
