import path from 'node:path';
import { loadConfig } from '../core/config';
import { packFromScan } from '../core/pack';
import { COMMAND_ERROR_CODES } from '../constants/command-error-codes';
import type { CommandErrorCode } from '../constants/command-error-codes';
import type { CommandResult, ParsedCliOptions } from '../manifest/types';
import { t } from '../i18n';
import { toJsonError, toJsonLine } from '../utils/command-json';

export async function runPackCommand(options: ParsedCliOptions = {}): Promise<CommandResult> {
  if (!options.fromScan) {
    if (options.json === true) {
      return {
        exitCode: 1,
        stdout: [toJsonLine('pack', false, { fromScan: null }, [toJsonError(COMMAND_ERROR_CODES.MISSING_ARGUMENT, t('pack.usage'))])],
        stderr: [],
      };
    }
    return { exitCode: 1, stdout: [], stderr: [t('pack.usage')] };
  }

  const scanPath = path.resolve(options.fromScan);
  const out = options.out
    ? path.resolve(options.out)
    : path.resolve(path.join(path.dirname(scanPath), 'package'));
  const config = await loadConfig();

  try {
    const result = await packFromScan({
      scanManifestPath: scanPath,
      out,
      env: options.env ? path.resolve(options.env) : (config.env ? path.resolve(config.env) : undefined),
      overwrite: options.overwrite,
      zip: options.zip === true,
    });

    if (options.json === true) {
      return {
        exitCode: 0,
        stdout: [toJsonLine(
          'pack',
          true,
          {
            manifestPath: scanPath,
            outputPath: result.outputPath,
            lockPath: result.lockPath,
            zipPath: result.zipPath ?? null,
            fileCount: result.fileCount,
            zipEntryCount: result.zipEntryCount ?? null,
          },
          [],
        )],
        stderr: [],
      };
    }

    const stdout = [
      t('pack.complete', { path: result.outputPath }),
      t('pack.lock', { path: result.lockPath, count: result.fileCount }),
    ];
    if (result.zipPath) {
      stdout.push(t('pack.zip', { path: result.zipPath }));
    }
    return { exitCode: 0, stdout, stderr: [] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.json === true) {
      let code: CommandErrorCode = COMMAND_ERROR_CODES.PACK_FAILED;
      if (message.includes('LOCK_TIMEOUT')) {
        code = COMMAND_ERROR_CODES.LOCK_TIMEOUT;
      } else if (message.includes('SCAN_EXPORT_UNSUPPORTED')) {
        code = COMMAND_ERROR_CODES.MANIFEST_INVALID;
      }
      return {
        exitCode: 1,
        stdout: [toJsonLine('pack', false, { manifestPath: scanPath, outputPath: out }, [toJsonError(code, message)])],
        stderr: [],
      };
    }
    return { exitCode: 1, stdout: [], stderr: [message] };
  }
}
