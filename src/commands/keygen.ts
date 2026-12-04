import path from 'node:path';
import { DEFAULT_KEY_PATH, generateSigningKey } from '../core/signature';
import { COMMAND_ERROR_CODES } from '../constants/command-error-codes';
import type { CommandResult, ParsedCliOptions } from '../manifest/types';
import { t } from '../i18n';
import { toJsonError, toJsonLine } from '../utils/command-json';

export async function runKeygenCommand(options: ParsedCliOptions = {}): Promise<CommandResult> {
  const keyPath = options.out ? path.resolve(options.out) : DEFAULT_KEY_PATH;

  try {
    const result = await generateSigningKey(keyPath, options.force === true);

    if (options.json === true) {
      return {
        exitCode: 0,
        stdout: [toJsonLine('keygen', true, result, [])],
        stderr: [],
      };
    }

    return {
      exitCode: 0,
      stdout: [
        t('keygen.complete', { path: result.keyPath }),
        t('keygen.fingerprint', { fingerprint: result.fingerprint }),
        t('keygen.publicKey', { key: result.publicKey }),
        t('keygen.hint'),
      ],
      stderr: [],
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.json === true) {
      const code = message.includes('SIGN_KEY_EXISTS')
        ? COMMAND_ERROR_CODES.SIGN_KEY_EXISTS
        : COMMAND_ERROR_CODES.SIGN_FAILED;
      return {
        exitCode: 1,
        stdout: [toJsonLine('keygen', false, { keyPath }, [toJsonError(code, message)])],
        stderr: [],
      };
    }
    return { exitCode: 1, stdout: [], stderr: [message] };
  }
}
