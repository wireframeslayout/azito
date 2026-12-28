import type { TFunction } from 'i18next';
import { WindowAttachmentError } from '../../lib/windowAttachment';
import { formatSize } from '../../utils/formatSize';

/** Codes the server answers that have their own text; any other `error` (a host that is not supported, ...) is already the reason in words. */
const KNOWN_CODES = ['too_large', 'empty', 'no_file', 'window_not_found', 'agent_unreachable', 'agent_outdated', 'unsafe_folder', 'bad_path'];

const UNSAFE_FOLDER_PROBLEMS = ['link', 'not_directory', 'missing', 'open_permissions', 'outside', 'permission_denied', 'cannot_create'];

/** A folder the server refused, with what to do about it where that is known: `open_permissions` is what a drive mounted into WSL (`/mnt/c`) always looks like. */
function unsafeFolderReason(error: WindowAttachmentError, t: TFunction<'transcript'>): string {
  return error.problem !== undefined && UNSAFE_FOLDER_PROBLEMS.includes(error.problem)
    ? t(`promptBar.attach.error.unsafe_folder_${error.problem}`)
    : t('promptBar.attach.error.unsafe_folder');
}

/** Why an upload failed, in words. */
export function attachmentFailureReason(error: Error, t: TFunction<'transcript'>): string {
  if (!(error instanceof WindowAttachmentError)) return t('promptBar.attach.error.network', { message: error.message });
  if (error.code === 'too_large' && error.maxBytes !== undefined) return t('promptBar.attach.error.too_large', { size: formatSize(error.maxBytes) });
  if (error.code === 'unsafe_folder') return unsafeFolderReason(error, t);
  return KNOWN_CODES.includes(error.code) ? t(`promptBar.attach.error.${error.code}`) : error.code;
}
