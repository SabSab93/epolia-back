import { AppError } from '@/errors/app-error';
import { uuidRegex } from '@/validation/input-formats';
import { maxLength } from '@/validation/input-limits';

export function messageId(value: unknown) {
  if (typeof value !== 'string' || !uuidRegex.test(value))
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Refresh the conversation and try again.',
    );
  return value.toLowerCase();
}

export function sendingKey(value: string | undefined) {
  if (!value || !uuidRegex.test(value) || value[14] !== '4')
    throw new AppError(
      400,
      'INVALID_MESSAGE_KEY',
      'Keep your draft and retry sending the message.',
    );
  return value.toLowerCase();
}

// A blank braille cell (U+2800) is not Unicode whitespace. Check for content
// without stripping cells in braille text or joiners in words and emoji.
const hasVisibleText =
  /[^\p{White_Space}\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/u;

export function messageContent(body: unknown) {
  if (
    !body ||
    typeof body !== 'object' ||
    Object.keys(body).length !== 1 ||
    !('content' in body) ||
    typeof body.content !== 'string' ||
    !hasVisibleText.test(body.content)
  ) {
    throw new AppError(
      400,
      'INVALID_MESSAGE',
      'Enter a text message before sending.',
    );
  }
  if (body.content.includes('\0') || /[\uD800-\uDFFF]/u.test(body.content)) {
    throw new AppError(
      400,
      'INVALID_MESSAGE',
      'Check the text and try sending it again.',
    );
  }
  if (Array.from(body.content).length > maxLength.message) {
    throw new AppError(
      400,
      'MESSAGE_TOO_LONG',
      'Shorten the message to ' + maxLength.message + ' characters or fewer.',
    );
  }
  return body.content.trim();
}
